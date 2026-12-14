import {
  type DocumentContent,
  NotificationLimit,
  NotificationType,
} from "@shared/index";
import { eq, like, sql } from "drizzle-orm";
import { Hono } from "hono";
import { ApiPath } from "~/libs/enums/enums";
import { database } from "~/libs/packages/database/database";
import { ServerApplication } from "~/libs/packages/server-application/server-application.package";
import { sessionPlugin } from "~/packages/auth/auth";
import { documentCommentThreadModel } from "~/packages/document-comments/document-comment-thread.model";
import { documentCommentModel } from "~/packages/document-comments/document-comment.model";
import { documentMemberModel } from "~/packages/document-sharing/document-member.model";
import { documentModel } from "~/packages/documents/document.model";
import { NotificationController } from "~/packages/notifications/notification.controller";
import { notificationModel } from "~/packages/notifications/notification.model";
import { NotificationRepository } from "~/packages/notifications/notification.repository";
import { NotificationService } from "~/packages/notifications/notification.service";
import { sessionService } from "~/packages/sessions/sessions";
import { spaceMemberModel } from "~/packages/spaces/space-member.model";
import { spaceModel } from "~/packages/spaces/space.model";
import { userModel } from "~/packages/users/user.model";

// Cost of the notification poll (ADR-0021, decision 1, "Бюджет опроса";
// ticket notifications/07). Not part of `bun test`:
// `pnpm --filter @driftless/backend bench:notifications`, on the TEST
// database (the package script sets DATABASE_URL to it). The reader has
// NotificationLimit.PER_USER_MAX = 500 notifications of all five kinds (450
// unread, 50 read) over 300 documents they are a member of and 50 spaces
// they joined, in a database holding 100 000 more documents and 100 000 more
// notifications (200 other users at the cap too). Timed, as the
// reader through the real routes (session check, query and JSON included):
//  1. GET /notifications/unread-count, one request at a time;
//  2. the same with 8 requests in flight (the throughput the ADR's 33 reads
//     a second for 1000 visible tabs asks for);
//  3. GET /notifications, a page of 20 and of 50 rows with the unread count;
//  4. the repository's count alone (no HTTP, no session);
//  5. the write of one notification for a user at the cap (the insert and the
//     eviction of the oldest row), which every producer pays.
// The target of the ADR is p95 of the unread count under 10 ms.
// The service's limiter (60 reads a minute per user) is fed a clock that
// moves five seconds at every reading, so the script measures the query and
// not the limiter. Rows carry the run label in the users' emails and are
// the only ones deleted (documents, spaces, comments and notifications go by
// cascade).

if (!process.env["DATABASE_URL"]?.endsWith("_test"))
  throw new Error("DATABASE_URL must name a database ending in _test");

const RUN = crypto.randomUUID().slice(0, 8);
const PREFIX = `bench-notifications-${RUN}-`;
const FILLER_DOCUMENTS = 100_000;
const NOTIFIED_DOCUMENTS = 300;
const SPACES = 50;
const THREADS = 200;
const CROWD_USERS = 200;
const SAMPLES = 1000;
const TARGET_P95_MS = 10;

const percentile = (values: number[], fraction: number): number => {
  const sorted = values.toSorted((a, b) => a - b);

  return (
    sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))] ??
    0
  );
};

const summary = (samples: number[]): string =>
  `median ${percentile(samples, 0.5).toFixed(2)} ms, p95 ${percentile(samples, 0.95).toFixed(2)} ms, max ${Math.max(...samples).toFixed(2)} ms (n=${samples.length})`;

const timed = async (action: () => Promise<unknown>): Promise<number> => {
  const started = performance.now();

  await action();

  return performance.now() - started;
};

const insertUsers = async (labels: string[]): Promise<string[]> => {
  const rows = await database.client
    .insert(userModel)
    .values(
      labels.map((label) => ({
        email: `${PREFIX}${label}@example.com`,
        fullName: `Bench ${label}`,
        passwordHash: "not-a-hash",
      })),
    )
    .returning({ id: userModel.id });

  return rows.map(({ id }) => id);
};

const emptyContent: DocumentContent = { type: "doc", content: [] };

const seed = async (): Promise<{
  evictedUserId: string;
  readerId: string;
  token: string;
}> => {
  const [fillerId, ownerId, actorId, readerId, evictedUserId] =
    (await insertUsers(["filler", "owner", "actor", "reader", "writer"])) as [
      string,
      string,
      string,
      string,
      string,
    ];

  // The documents nobody here is told about: the table the reader's joins
  // run against is large.
  await database.client.execute(
    sql`insert into documents (owner_id, title, content)
        select ${fillerId}::uuid, 'Filler ' || g, ${JSON.stringify(emptyContent)}::jsonb
        from generate_series(1, ${FILLER_DOCUMENTS}) as g`,
  );

  const notified = await database.client
    .insert(documentModel)
    .values(
      Array.from({ length: NOTIFIED_DOCUMENTS }, (_, index) => ({
        ownerId,
        title: `Notified ${index}`,
        content: emptyContent,
      })),
    )
    .returning({
      generation: documentModel.generation,
      id: documentModel.id,
    });
  const spaces = await database.client
    .insert(spaceModel)
    .values(
      Array.from({ length: SPACES }, (_, index) => ({
        name: `Bench space ${index}`,
        ownerId,
      })),
    )
    .returning({ id: spaceModel.id });

  await database.client.insert(documentMemberModel).values(
    notified.map(({ id }) => ({
      directRole: "viewer" as const,
      documentId: id,
      role: "viewer" as const,
      userId: readerId,
    })),
  );
  await database.client.insert(spaceMemberModel).values(
    spaces.map(({ id }) => ({
      role: "viewer" as const,
      spaceId: id,
      userId: readerId,
    })),
  );

  // 200 threads with one comment each, on the last 50 documents.
  const anchor = new Uint8Array([0, 0, 0]);
  const threadRows = Array.from({ length: THREADS }, (_, index) => {
    const document = notified[250 + (index % 50)];

    if (document === undefined) throw new Error("No document.");

    return {
      anchorEnd: anchor,
      anchorStart: anchor,
      authorId: actorId,
      documentId: document.id,
      generation: document.generation,
      id: crypto.randomUUID(),
      quote: "seed",
      requestId: crypto.randomUUID(),
    };
  });

  await database.client.insert(documentCommentThreadModel).values(threadRows);

  const comments = await database.client
    .insert(documentCommentModel)
    .values(
      threadRows.map(({ id, requestId }) => ({
        authorId: actorId,
        body: "seed",
        requestId,
        threadId: id,
      })),
    )
    .returning({
      id: documentCommentModel.id,
      threadId: documentCommentModel.threadId,
    });
  const commentOf = new Map(comments.map(({ id, threadId }) => [threadId, id]));
  const at = (index: number): Date => new Date(Date.now() - index * 60_000);
  let order = 0;
  const base = (): { createdAt: Date; lastAt: Date } => {
    const date = at((order += 1));

    return { createdAt: date, lastAt: date };
  };
  const rows: (typeof notificationModel.$inferInsert)[] = [];

  // 150 document-access (the last 50 read), 100 document-restored, 100
  // mentions, 100 replies and 50 space-access: 500 rows, 50 of them read.
  for (const [index, { id }] of notified.slice(0, 150).entries()) {
    rows.push({
      ...base(),
      actorId: ownerId,
      documentId: id,
      readAt: index >= 100 ? new Date() : null,
      role: "viewer",
      type: NotificationType.DOCUMENT_ACCESS,
      userId: readerId,
    });
  }

  for (const { id } of notified.slice(150, 250)) {
    rows.push({
      ...base(),
      actorId: ownerId,
      documentId: id,
      type: NotificationType.DOCUMENT_RESTORED,
      userId: readerId,
    });
  }

  for (const [index, thread] of threadRows.entries()) {
    rows.push(
      index < 100
        ? {
            ...base(),
            actorId: actorId,
            commentId: commentOf.get(thread.id) ?? null,
            documentId: thread.documentId,
            threadId: thread.id,
            type: NotificationType.MENTION,
            userId: readerId,
          }
        : {
            ...base(),
            actorId: actorId,
            count: 1 + (index % 3),
            documentId: thread.documentId,
            threadId: thread.id,
            type: NotificationType.COMMENT_REPLY,
            userId: readerId,
          },
    );
  }

  for (const { id } of spaces) {
    rows.push({
      ...base(),
      actorId: ownerId,
      role: "viewer",
      spaceId: id,
      type: NotificationType.SPACE_ACCESS,
      userId: readerId,
    });
  }

  await database.client.insert(notificationModel).values(rows);

  // The writer has the same 500 rows (a user at the cap) to measure the
  // eviction with; their documents are the reader's.
  await database.client.insert(documentMemberModel).values(
    notified.map(({ id }) => ({
      directRole: "viewer" as const,
      documentId: id,
      role: "viewer" as const,
      userId: evictedUserId,
    })),
  );
  await database.client.execute(
    sql`insert into notifications (user_id, type, document_id, space_id, actor_id, thread_id, comment_id, role, count, created_at, last_at, read_at)
        select ${evictedUserId}::uuid, type, document_id, space_id, actor_id, thread_id, comment_id, role, count, created_at, last_at, read_at
        from notifications where user_id = ${readerId}::uuid`,
  );
  // The table of a real system: every other user has their own 500 rows too
  // (their documents are not the reader's, so nothing of it is visible to
  // the reader, but the table and its indexes are CROWD_USERS * 500 rows).
  await database.client.execute(
    sql`insert into users (email, full_name, password_hash)
        select ${`${PREFIX}crowd-`} || g || '@example.com', 'Crowd', 'not-a-hash'
        from generate_series(1, ${CROWD_USERS}) as g`,
  );
  await database.client.execute(
    sql`insert into notifications (user_id, type, document_id, space_id, actor_id, thread_id, comment_id, role, count, created_at, last_at, read_at)
        select u.id, n.type, n.document_id, n.space_id, n.actor_id, n.thread_id, n.comment_id, n.role, n.count, n.created_at, n.last_at, n.read_at
        from users u cross join notifications n
        where u.email like ${`${PREFIX}crowd-%`} and n.user_id = ${readerId}::uuid`,
  );
  // Fresh bulk inserts have no statistics yet; the planner would choose its
  // plans blind for a while, which no steady-state poll sees.
  await database.client.execute(
    sql`analyze documents, document_members, notifications, space_members, spaces`,
  );

  const session = await sessionService.create(readerId);

  return { evictedUserId, readerId, token: session.token };
};

const buildApp = (): { app: Hono; service: NotificationService } => {
  // Five seconds at every reading keeps the read limiter full.
  let clock = Date.now();
  const service = new NotificationService({
    database,
    now: () => {
      clock += 5000;

      return clock;
    },
    repository: new NotificationRepository(database.client),
  });
  const app = new ServerApplication({
    controllers: {
      [ApiPath.ACCOUNT]: { routes: new Hono() },
      [ApiPath.AUTH]: { routes: new Hono() },
      [ApiPath.COLLABORATION]: { routes: new Hono() },
      [ApiPath.DOCUMENTS]: { routes: new Hono() },
      [ApiPath.LABELS]: { routes: new Hono() },
      [ApiPath.NOTIFICATIONS]: new NotificationController({
        notificationService: service,
        sessionPlugin,
      }),
      [ApiPath.SHARE_LINKS]: { routes: new Hono() },
      [ApiPath.PUBLISHED]: { routes: new Hono() },
      [ApiPath.SPACE_LINKS]: { routes: new Hono() },
      [ApiPath.SPACES]: { routes: new Hono() },
      [ApiPath.USERS]: { routes: new Hono() },
    },
    port: 0,
  }).app;

  return { app, service };
};

const run = async (): Promise<void> => {
  const { evictedUserId, readerId, token } = await seed();
  const { app, service } = buildApp();
  const repository = new NotificationRepository(database.client);
  const get = async (path: string): Promise<void> => {
    const response = await app.request(path, {
      headers: { authorization: `Bearer ${token}` },
    });

    if (response.status !== 200) {
      throw new Error(`${path} answered ${response.status}`);
    }

    await response.json();
  };
  const [{ total = 0, unread = 0 } = {}] = await database.client.execute<{
    total: number;
    unread: number;
  }>(
    sql`select count(*)::int as total, count(*) filter (where read_at is null)::int as unread from notifications where user_id = ${readerId}::uuid`,
  );
  const [{ documents = 0, rows = 0 } = {}] = await database.client.execute<{
    documents: number;
    rows: number;
  }>(
    sql`select (select count(*) from documents)::int as documents, (select count(*) from notifications)::int as rows`,
  );

  console.log(
    `\nreader: ${total} notifications (${unread} unread, at the cap of ${NotificationLimit.PER_USER_MAX}); in the database: ${documents} documents (this run's ${FILLER_DOCUMENTS + NOTIFIED_DOCUMENTS}) and ${rows} notifications (this run's ${(CROWD_USERS + 2) * NotificationLimit.PER_USER_MAX}), plus every other worktree's rows`,
  );

  // Warm the connection, the plans and the session lookup.
  for (let index = 0; index < 50; index += 1) {
    await get("/notifications/unread-count");
    await get("/notifications?pageSize=20");
  }

  const count = await get("/notifications/unread-count").then(
    async () => await service.unreadCount(readerId),
  );

  if (count.unreadCount !== unread)
    throw new Error(`The count is ${count.unreadCount}, rows say ${unread}`);

  // 1. One at a time.
  const sequential: number[] = [];

  for (let index = 0; index < SAMPLES; index += 1) {
    sequential.push(
      await timed(async () => {
        await get("/notifications/unread-count");
      }),
    );
  }

  console.log(
    `GET /notifications/unread-count, one at a time: ${summary(sequential)}`,
  );

  // 2. Eight in flight: the same requests, concurrently.
  const concurrent: number[] = [];
  const started = performance.now();

  await Promise.all(
    Array.from({ length: 8 }, async () => {
      for (let index = 0; index < SAMPLES / 8; index += 1) {
        concurrent.push(
          await timed(async () => {
            await get("/notifications/unread-count");
          }),
        );
      }
    }),
  );

  const elapsed = (performance.now() - started) / 1000;

  console.log(
    `GET /notifications/unread-count, 8 in flight: ${summary(concurrent)}; ${(concurrent.length / elapsed).toFixed(0)} requests a second (the ADR's 1000 visible tabs ask for about 33)`,
  );

  // 3. The list.
  for (const pageSize of [20, 50]) {
    const samples: number[] = [];

    for (let index = 0; index < SAMPLES / 2; index += 1) {
      samples.push(
        await timed(async () => {
          await get(`/notifications?pageSize=${pageSize}`);
        }),
      );
    }

    console.log(
      `GET /notifications?pageSize=${pageSize} (page, nextCursor, unreadCount): ${summary(samples)}`,
    );
  }

  // 4. The count's query alone.
  const query: number[] = [];

  for (let index = 0; index < SAMPLES * 2; index += 1) {
    query.push(await timed(async () => await repository.countUnread(readerId)));
  }

  console.log(`repository.countUnread, no HTTP: ${summary(query)}`);

  // 5. A write at the cap: the insert and the eviction of the oldest row.
  const [{ id: documentId = "" } = {}] = await database.client
    .select({ id: documentModel.id })
    .from(documentModel)
    .where(eq(documentModel.title, "Notified 0"))
    .limit(1);
  const writes: number[] = [];

  for (let index = 0; index < 100; index += 1) {
    writes.push(
      await timed(
        async () =>
          await service.record({
            draft: {
              actorId: null,
              documentId,
              type: NotificationType.DOCUMENT_RESTORED,
            },
            userId: evictedUserId,
          }),
      ),
    );
  }

  const [{ kept = 0 } = {}] = await database.client.execute<{ kept: number }>(
    sql`select count(*)::int as kept from notifications where user_id = ${evictedUserId}::uuid`,
  );

  console.log(
    `record one notification at the cap (insert + evict): ${summary(writes)}; rows kept: ${kept}`,
  );

  // The plan of the count's query, written out as the repository builds it.
  const plan = await database.client.execute<Record<string, string>>(sql`
    explain (analyze, buffers)
    select count(*) from notifications n
    left join documents d on d.id = n.document_id
    left join spaces s on s.id = n.space_id
    where n.user_id = ${readerId}::uuid
      and n.read_at is null
      and ((n.document_id is not null and d.trashed_at is null
            and (d.owner_id = ${readerId}::uuid
              or exists (select 1 from document_members m
                         where m.document_id = n.document_id and m.user_id = ${readerId}::uuid)))
        or (n.space_id is not null
            and (s.owner_id = ${readerId}::uuid
              or exists (select 1 from space_members sm
                         where sm.space_id = n.space_id and sm.user_id = ${readerId}::uuid))))`);

  console.log(
    "plan of the count (equivalent SQL, EXPLAIN ANALYZE):\n  " +
      plan.map((row) => Object.values(row)[0] ?? "").join("\n  "),
  );

  const p95 = percentile(sequential, 0.95);

  console.log(
    `\ntarget: p95 of the unread count under ${TARGET_P95_MS} ms; measured ${p95.toFixed(2)} ms (${p95 < TARGET_P95_MS ? "within" : "OVER"} the target)`,
  );

  if (p95 >= TARGET_P95_MS) process.exitCode = 1;
};

try {
  await run();
} finally {
  await database.client
    .delete(userModel)
    .where(like(userModel.email, `${PREFIX}%`));
  await database.close();
}
