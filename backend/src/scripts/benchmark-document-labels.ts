import {
  DocumentLabelMatch,
  type DocumentLabelMatchValue,
  DocumentListSort,
  DocumentValidationRule,
  LABEL_COLORS,
  LabelRule,
} from "@shared/index";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { database } from "~/libs/packages/database/database";
import { deleteTestUsers } from "~/libs/test-helpers/test-helpers";
import { documentService } from "~/packages/documents/documents";
import { DocumentRepository } from "~/packages/documents/documents";
import { LabelRepository } from "~/packages/labels/label.repository";
import { userModel } from "~/packages/users/user.model";

// Labels at volume (ticket document-labels/02, ADR-0031 budgets). Not part
// of `bun test`: `pnpm --filter @driftless/backend bench:document-labels`,
// on the TEST database (the package script sets DATABASE_URL to it).
//
// Seeds DOCUMENTS rows with a short text and its search columns. One user
// ("the reader") owns 2 000 of them and is a member of 500 others; 50 other
// users own the rest. The reader has 100 labels, and each of their 2 000
// documents carries 20 of them (40 000 links): document g carries labels
// (g + k) mod 100 for k = 0 … 19, so every label sits on 400 documents.
// Then it times, through DocumentService.findAll (the count, the page, the
// page's labels and the count without filters, in one transaction), pages
// of 24 (the table) and 240 (the card view after nine "Show more") with
// `labels` of 5 ids under `any` (every own document matches: the worst case)
// and of 3 under `all` (200 match), each with and without `q`; GET /labels
// with its counts (LabelRepository.findAllOwned); and the page's labels
// (DocumentRepository.findOwnLabels) for 24 and 240 ids. Since ticket
// shared-with-column/01 the reader's own document g is shared with g mod 6
// of the other users (0 to 5 members, 5 000 rows), so the list also reads
// the members of its own rows (DocumentRepository.findOwnMembers, timed
// alone for 24 and 240 ids too). It prints the
// EXPLAIN ANALYZE of each query as the repositories send them (captured by
// a drizzle logger).
//
// Every row belongs to users made for this run; they are deleted at the end,
// on failure too, with deleteTestUsers (the database is shared by every
// worktree: never a truncate).

if (!process.env["DATABASE_URL"]?.endsWith("_test"))
  throw new Error("DATABASE_URL must name a database ending in _test");

const DOCUMENTS = Number(process.env["LABELS_BENCH_DOCUMENTS"] ?? 100_000);
const OWN = 2000;
const SHARED = 500;
const OTHER_USERS = 50;
const MEMBERS_MAX = 5;
const LABELS = LabelRule.LABELS_MAX;
const LABELS_PER_DOCUMENT = LabelRule.DOCUMENT_LABELS_MAX;
const BATCH = 10_000;
const RUNS = 30;
const run = crypto.randomUUID().slice(0, 8);

const percentile = (values: number[], fraction: number): number => {
  const sorted = values.toSorted((a, b) => a - b);

  return (
    sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))] ??
    0
  );
};

const time = async (runs: number, action: () => Promise<unknown>) => {
  for (let warm = 0; warm < 3; warm += 1) {
    await action();
  }

  const samples: number[] = [];

  for (let index = 0; index < runs; index += 1) {
    const started = performance.now();

    await action();
    samples.push(performance.now() - started);
  }

  return `median ${percentile(samples, 0.5).toFixed(1)} ms, p95 ${percentile(samples, 0.95).toFixed(1)} ms, max ${Math.max(...samples).toFixed(1)} ms (n=${runs})`;
};

const uuidArray = (ids: string[]) => {
  return sql.raw(`array[${ids.map((id) => `'${id}'`).join(",")}]::uuid[]`);
};

const seed = async (reader: string, others: string[]): Promise<string[]> => {
  const started = performance.now();

  for (let from = 1; from <= DOCUMENTS; from += BATCH) {
    const to = Math.min(from + BATCH - 1, DOCUMENTS);

    await database.client.execute(sql`
      insert into documents (id, owner_id, title, excerpt, search_text, search_text_hash, search_vector, content, created_at, updated_at)
      select gen_random_uuid(), s.owner_id, s.title, left(s.body, 160), s.body, md5(s.body),
        setweight(to_tsvector('simple', s.title), 'A') || setweight(to_tsvector('simple', s.body), 'C'),
        jsonb_build_object('type', 'doc', 'content', jsonb_build_array(jsonb_build_object('type', 'paragraph', 'content', jsonb_build_array(jsonb_build_object('type', 'text', 'text', s.body))))),
        now() - make_interval(secs => s.g), now() - make_interval(secs => s.g)
      from (
        select g,
          case when g <= ${OWN} then ${reader}::uuid else (${uuidArray(others)})[1 + g % ${OTHER_USERS}] end as owner_id,
          'Report ' || g || ' ${sql.raw(run)}' as title,
          'Report ' || g || ' notes'
            || case when g % 2 = 1 then ' document' else '' end
            || case when g % 10 = 0 then ' midfreqterm' else '' end
            || repeat(' plan review budget meeting', 20) as body
        from generate_series(${from}::int, ${to}::int) g
      ) s
    `);
  }

  // The reader is a member of the documents numbered OWN+1 … OWN+SHARED.
  await database.client.execute(sql`
    insert into document_members (document_id, user_id, role, direct_role)
    select id, ${reader}::uuid, 'viewer', 'viewer' from documents
    where owner_id = any(${uuidArray(others)})
      and split_part(title, ' ', 2)::int between ${OWN + 1} and ${OWN + SHARED}
  `);

  // Who the reader's own documents are shared with (ticket
  // shared-with-column/01): document g has g mod 6 members, joined a second
  // apart.
  await database.client.execute(sql`
    insert into document_members (document_id, user_id, role, direct_role, created_at)
    select d.id, (${uuidArray(others)})[1 + (split_part(d.title, ' ', 2)::int + k) % ${OTHER_USERS}],
      'viewer', 'viewer', now() - make_interval(secs => k)
    from documents d
    cross join generate_series(0, ${MEMBERS_MAX - 1}) k
    where d.owner_id = ${reader}::uuid
      and k < split_part(d.title, ' ', 2)::int % ${MEMBERS_MAX + 1}
  `);

  const labels = await database.client.execute<{ id: string }>(sql`
    insert into labels (user_id, name, name_key, color)
    select ${reader}::uuid, 'Label ' || lpad(i::text, 3, '0'), 'label ' || lpad(i::text, 3, '0'),
      (${sql.raw(`array[${LABEL_COLORS.map((color) => `'${color}'`).join(",")}]`)})[1 + i % ${LABEL_COLORS.length}]
    from generate_series(0, ${LABELS - 1}) i
    order by i
    returning id
  `);
  const labelIds = labels.map(({ id }) => id);

  await database.client.execute(sql`
    insert into document_labels (label_id, user_id, document_id)
    select (${uuidArray(labelIds)})[1 + (split_part(d.title, ' ', 2)::int + k) % ${LABELS}], ${reader}::uuid, d.id
    from documents d
    cross join generate_series(0, ${LABELS_PER_DOCUMENT - 1}) k
    where d.owner_id = ${reader}::uuid
  `);

  for (const table of [
    "documents",
    "document_members",
    "labels",
    "document_labels",
  ]) {
    await database.client.execute(sql.raw(`analyze ${table}`));
  }

  const [stats] = await database.client.execute<{
    documents: string;
    links: string;
  }>(sql`
    select
      (select count(*) from documents where owner_id = any(${uuidArray([reader, ...others])}))::text as documents,
      (select count(*) from document_labels where user_id = ${reader}::uuid)::text as links
  `);

  console.log(
    `seeded ${stats?.documents ?? "?"} documents, ${labelIds.length} labels, ${stats?.links ?? "?"} links in ${((performance.now() - started) / 1000).toFixed(0)} s`,
  );

  return labelIds;
};

const logged: { query: string; params: unknown[] }[] = [];
const sqlClient = postgres(process.env["DATABASE_URL"] ?? "", {
  onnotice: () => {},
});
const loggedClient = drizzle({
  client: sqlClient,
  logger: {
    logQuery: (query, params) => {
      logged.push({ query, params });
    },
  },
});
const loggedDocuments = new DocumentRepository(loggedClient);
const loggedLabels = new LabelRepository(loggedClient);

const explainLast = async (title: string, action: () => Promise<unknown>) => {
  logged.length = 0;
  await action();

  const last = logged.at(-1);

  if (last === undefined) throw new Error("no query was logged");

  const rows = await sqlClient.unsafe<{ "QUERY PLAN": string }[]>(
    `explain (analyze, buffers) ${last.query}`,
    last.params as Parameters<typeof sqlClient.unsafe>[1],
  );

  console.log(
    `\nEXPLAIN ANALYZE, ${title}:\n${rows.map((row) => row["QUERY PLAN"]).join("\n")}`,
  );
};

type Filter = {
  labelMatch: DocumentLabelMatchValue;
  labels: string[];
  what: string;
};

const measure = async (reader: string, labelIds: string[]) => {
  const pick = (indexes: number[]) =>
    indexes.map((index) => labelIds[index] ?? "");
  const filters: Filter[] = [
    {
      what: "any of 5 labels (every own document)",
      labels: pick([0, 20, 40, 60, 80]),
      labelMatch: DocumentLabelMatch.ANY,
    },
    {
      what: "all of 3 labels (200 documents)",
      labels: pick([0, 5, 10]),
      labelMatch: DocumentLabelMatch.ALL,
    },
  ];

  console.log(
    `\nList (DocumentService.findAll: count, page, page labels, count without filters), ${DOCUMENTS} rows, the reader owns ${OWN} and is a member of ${SHARED} [budget ≤ 50 ms]:`,
  );

  for (const pageSize of [24, 240]) {
    console.log(
      `page ${pageSize}, no filter (reference): ${await time(RUNS, () => documentService.findAll({ page: 1, pageSize, userId: reader }))}`,
    );
    // The search alone: its snippets (ts_headline per row) are the search's
    // cost, ADR-0018, whatever the labels.
    console.log(
      `page ${pageSize}, q="document" only (reference): ${await time(RUNS, () => documentService.findAll({ page: 1, pageSize, q: "document", userId: reader }))}`,
    );

    for (const { labelMatch, labels, what } of filters) {
      for (const q of [undefined, "document"]) {
        const query = {
          page: 1,
          pageSize,
          labels,
          labelMatch,
          userId: reader,
          ...(q === undefined ? {} : { q }),
        };
        const answer = await documentService.findAll(query);

        console.log(
          `page ${pageSize}, ${what}${q === undefined ? "" : `, q="${q}"`}: total ${answer.total}, rows ${answer.items.length}, ${await time(RUNS, () => documentService.findAll(query))}`,
        );
      }
    }
  }

  console.log(
    `GET /labels with counts (LabelRepository.findAllOwned, ${LABELS} labels) [budget ≤ 30 ms]: ${await time(RUNS, () => loggedLabels.findAllOwned(reader))}`,
  );

  for (const pageSize of [24, 240]) {
    const page = await documentService.findAll({
      page: 1,
      pageSize,
      userId: reader,
    });
    const ids = page.items.map(({ id }) => id);

    console.log(
      `page labels (DocumentRepository.findOwnLabels, ${ids.length} ids, ${LABELS_PER_DOCUMENT} labels each on the own ones) [budget ≤ 5 ms]: ${await time(RUNS, () => loggedDocuments.findOwnLabels({ ids, userId: reader }))}`,
    );
    console.log(
      `page members (DocumentRepository.findOwnMembers, ${ids.length} ids, 0 to ${MEMBERS_MAX} members each, first ${DocumentValidationRule.LIST_MEMBERS_MAX}): ${await time(RUNS, () => loggedDocuments.findOwnMembers({ ids, limit: DocumentValidationRule.LIST_MEMBERS_MAX, userId: reader }))}`,
    );
  }

  for (const { labelMatch, labels, what } of filters) {
    for (const pageSize of [24, 240]) {
      await explainLast(`page ${pageSize}, ${what}`, () =>
        loggedDocuments.findOwnedPage({
          filters: { labelMatch, labels },
          limit: pageSize,
          offset: 0,
          scope: "all",
          sort: DocumentListSort.EDITED_DESC,
          userId: reader,
        }),
      );
    }

    await explainLast(`count, ${what}`, () =>
      loggedDocuments.countOwned({
        filters: { labelMatch, labels },
        scope: "all",
        userId: reader,
      }),
    );
    await explainLast(`page 24, ${what}, q="document"`, () =>
      loggedDocuments.findOwnedPage({
        filters: { labelMatch, labels, q: "document" },
        limit: 24,
        offset: 0,
        scope: "all",
        sort: DocumentListSort.RELEVANCE_DESC,
        userId: reader,
      }),
    );
  }

  await explainLast("GET /labels with counts", () =>
    loggedLabels.findAllOwned(reader),
  );

  const page = await documentService.findAll({
    page: 1,
    pageSize: 240,
    userId: reader,
  });

  await explainLast("page labels, 240 ids", () =>
    loggedDocuments.findOwnLabels({
      ids: page.items.map(({ id }) => id),
      userId: reader,
    }),
  );
  await explainLast("page members, 240 ids", () =>
    loggedDocuments.findOwnMembers({
      ids: page.items.map(({ id }) => id),
      limit: DocumentValidationRule.LIST_MEMBERS_MAX,
      userId: reader,
    }),
  );
};

const created: string[] = [];

try {
  const inserted = await database.client
    .insert(userModel)
    .values(
      Array.from({ length: OTHER_USERS + 1 }, (_, index) => ({
        email: `bench-labels-${run}-${index}@example.com`,
        fullName: `Bench ${index}`,
        passwordHash: "not-a-hash",
      })),
    )
    .returning({ email: userModel.email, id: userModel.id });

  created.push(...inserted.map((row) => row.id));

  const [reader, ...others] = created;

  if (reader === undefined) throw new Error("no reader");

  console.log(`run ${run}`);

  const labelIds = await seed(reader, others);

  await measure(reader, labelIds);
} finally {
  const started = performance.now();

  await deleteTestUsers(created);
  console.log(
    `\ncleanup: ${created.length} throwaway users, their documents and labels deleted in ${((performance.now() - started) / 1000).toFixed(0)} s`,
  );
  await sqlClient.end();
  await database.close();
}
