import { DocumentListSort } from "@shared/index";
import { like, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { database } from "~/libs/packages/database/database";
import { documentMemberModel } from "~/packages/document-sharing/document-member.model";
import { documentService } from "~/packages/documents/documents";
import { DocumentRepository } from "~/packages/documents/documents";
import { userModel } from "~/packages/users/user.model";

// Full-text search at volume (ticket full-text-search/05, ADR-0018 budgets).
// Not part of `bun test`: `pnpm --filter @driftless/backend bench:full-text-search`,
// on the TEST database (the package script sets DATABASE_URL to it).
//
// Seeds DOCUMENTS rows of English, Ukrainian and Russian text (about 2 KB of
// text for most, 30 KB for 2 000, 200 000 characters, the stored limit of
// `search_text`, for 100), with the same columns the room writes: title,
// excerpt, `search_text`, its hash and `search_vector`. One user ("the
// reader") owns 2 000 of them and is a member of 500 others, as the ADR's
// budget row says; 50 other users own the rest. Then it times the list page
// (`DocumentService.findAll`, pages of 24, as the card view asks) for a word,
// a prefix, several words, a rare word and a frequent one, prints the EXPLAIN
// ANALYZE of the page and count queries as the repository really sends them
// (captured by a drizzle logger), times `ts_headline` for a page of 24 small,
// medium and large documents, and runs the existing room-write, history and
// restore benchmarks with the table at this size (their before/after rows).
//
// Every row belongs to users whose email carries this run's label; they are
// deleted at the end, on failure too (never a truncate: the database is shared
// by every worktree).

if (!process.env["DATABASE_URL"]?.endsWith("_test"))
  throw new Error("DATABASE_URL must name a database ending in _test");

const DOCUMENTS = Number(process.env["FTS_BENCH_DOCUMENTS"] ?? 100_000);
const OWN = 2000;
const SHARED = 500;
const OTHER_USERS = 50;
const BATCH = 5000;
// The card view's first page; FTS_BENCH_PAGE_SIZE=240 times its largest,
// after ten "Show more" (ADR-0015, «Уточнение 2026-12-13»). The budgets below
// are written for 24.
const PAGE_SIZE = Number(process.env["FTS_BENCH_PAGE_SIZE"] ?? 24);
const RUNS = 30;
const label = crypto.randomUUID().slice(0, 8);
const emailPattern = `bench-fts-${label}-%@example.com`;

const VOCABULARY = {
  english:
    "array['the','editor','document','quick','brown','fox','jumps','over','lazy','dog','while','keeps','history','version','restore','search','result','relevance','collaboration','schedule','review','planning','project','meeting','notes','draft','summary','budget','report','design','release','feature']",
  ukrainian:
    "array['редактор','документ','швидка','коричнева','лисиця','стрибає','через','ледачого','пса','історія','версія','відновлення','пошук','результат','співпраця','розклад','перегляд','планування','проєкт','зустріч','нотатки','чернетка','підсумок','бюджет','звіт','дизайн','випуск','функція']",
  russian:
    "array['редактор','документ','быстрая','коричневая','лиса','прыгает','через','ленивую','собаку','история','версия','восстановление','поиск','результат','совместная','расписание','обзор','планирование','проект','встреча','заметки','черновик','итог','бюджет','отчёт','дизайн','выпуск','функция']",
} as const;
const FILLER = { english: "wd", ukrainian: "слово", russian: "слово" } as const;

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

const seedBatch = async ({
  from,
  others,
  reader,
  to,
}: {
  from: number;
  others: string[];
  reader: string;
  to: number;
}) => {
  await database.client.execute(sql`
    insert into documents (id, owner_id, title, excerpt, search_text, search_text_hash, search_vector, content, created_at, updated_at)
    select gen_random_uuid(), d.owner_id, d.title, left(d.body, 160), d.body, md5(d.body),
      setweight(to_tsvector('simple', d.title), 'A') || setweight(to_tsvector('simple', d.body), 'C'),
      jsonb_build_object('type', 'doc', 'content', jsonb_build_array(jsonb_build_object('type', 'paragraph', 'content', jsonb_build_array(jsonb_build_object('type', 'text', 'text', d.body))))),
      now() - make_interval(secs => d.g), now() - make_interval(secs => d.g)
    from (
      select s.g, s.owner_id, s.title,
        s.title || ' ' || w.words
          || case when (s.g <= ${OWN + SHARED} and s.g % 10 = 0) or (s.g > ${OWN + SHARED} and s.g % 25 = 0) then ' midfreqterm' else '' end
          || case when s.g % 2 = 0 then ' qzx' || (s.g % 100) else '' end
          || case when s.g % 6000 in (7, 2407) then ' zephyrquartz' else '' end
          || case when s.g % 2 = 1 then ' document' else '' end as body
      from (
        select g,
          case when g <= ${OWN} then ${reader}::uuid else (${uuidArray(others)})[1 + g % ${OTHER_USERS}] end as owner_id,
          'Report ' || g || ' ${sql.raw(label)}' as title,
          case when g % 1000 = 3 then 25000 when g % 50 = 7 then 4000 else 250 end as words,
          case g % 3 when 0 then ${sql.raw(VOCABULARY.english)} when 1 then ${sql.raw(VOCABULARY.ukrainian)} else ${sql.raw(VOCABULARY.russian)} end as vocabulary,
          case g % 3 when 0 then '${sql.raw(FILLER.english)}' when 1 then '${sql.raw(FILLER.ukrainian)}' else '${sql.raw(FILLER.russian)}' end as filler
        from generate_series(${from}::int, ${to}::int) g
      ) s
      cross join lateral (
        select left(string_agg(case when x.h % 4 = 0 then s.filler || (x.h / 4 % 4000) else s.vocabulary[1 + (x.h % cardinality(s.vocabulary))::int] end, ' '), 200000 - 40) as words
        from (select abs(hashint8(s.g::bigint * 100000 + i)::bigint) as h from generate_series(1, s.words) i) x
      ) w
    ) d
  `);
};

const seed = async (reader: string, others: string[]) => {
  const started = performance.now();

  for (let from = 1; from <= DOCUMENTS; from += BATCH) {
    await seedBatch({
      from,
      others,
      reader,
      to: Math.min(from + BATCH - 1, DOCUMENTS),
    });
  }

  // The reader is a member of the documents numbered OWN+1 … OWN+SHARED.
  await database.client.execute(sql`
    insert into ${documentMemberModel} (document_id, user_id, role, direct_role)
    select id, ${reader}::uuid, 'viewer', 'viewer' from documents
    where owner_id = any(${uuidArray(others)})
      and split_part(title, ' ', 2)::int between ${OWN + 1} and ${OWN + SHARED}
  `);
  await database.client.execute(sql`analyze documents`);
  await database.client.execute(sql`analyze document_members`);

  const [stats] = await database.client.execute<{
    rows: string;
    megabytes: string;
    text_megabytes: string;
  }>(sql`
    select count(*)::text as rows,
      (pg_total_relation_size('documents') / 1048576)::text as megabytes,
      (sum(length(search_text)) / 1048576)::text as text_megabytes
    from documents where owner_id = any(${uuidArray([reader, ...others])})
  `);

  console.log(
    `seeded ${stats?.rows ?? "?"} rows in ${((performance.now() - started) / 1000).toFixed(0)} s; text ${stats?.text_megabytes ?? "?"} MB; documents table with indexes ${stats?.megabytes ?? "?"} MB (whole table, other worktrees' rows included)`,
  );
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
const loggedRepository = new DocumentRepository(loggedClient);

const explain = async (
  title: string,
  query: string,
  params: unknown[],
): Promise<string> => {
  const rows = await sqlClient.unsafe<{ "QUERY PLAN": string }[]>(
    `explain (analyze, buffers) ${query}`,
    params as Parameters<typeof sqlClient.unsafe>[1],
  );
  const plan = rows.map((row) => row["QUERY PLAN"]).join("\n");

  console.log(`\nEXPLAIN ANALYZE, ${title}:\n${plan}`);

  return plan;
};

const explainPage = async (reader: string, q: string) => {
  logged.length = 0;
  await loggedRepository.findOwnedPage({
    filters: { q },
    limit: PAGE_SIZE,
    offset: 0,
    scope: "all",
    sort: DocumentListSort.RELEVANCE_DESC,
    userId: reader,
  });
  await loggedRepository.countOwned({
    filters: { q },
    scope: "all",
    userId: reader,
  });

  const [page, count] = logged.slice(-2);

  if (page === undefined || count === undefined)
    throw new Error("no query was logged");

  const pagePlan = await explain(`page of q=${q}`, page.query, page.params);
  const countPlan = await explain(`count of q=${q}`, count.query, count.params);

  return {
    pageUsesGin: pagePlan.includes("documents_search_vector_index"),
    countUsesGin: countPlan.includes("documents_search_vector_index"),
  };
};

const idsOf = async (users: string[], condition: ReturnType<typeof sql>) => {
  const rows = await database.client.execute<{ id: string }>(sql`
    select id from documents
    where owner_id = any(${uuidArray(users)}) and ${condition}
    limit ${PAGE_SIZE}
  `);

  return rows.map((row) => row.id);
};

const measure = async (reader: string, users: string[]) => {
  const queries = [
    ["a word matched by 250 accessible documents", "midfreqterm", "≤ 30 ms"],
    ["a 3-letter prefix (1 250 accessible matches)", "qzx", "≤ 150 ms"],
    ["several words", "midfreqterm document", "informational"],
    ["a rare word", "zephyrquartz", "informational"],
    ["a frequent word (half of the rows)", "document", "informational"],
    ["a frequent Ukrainian word", "версія", "informational"],
    ["a frequent Russian word", "версия", "informational"],
  ] as const;

  console.log(
    `\nList page (DocumentService.findAll: count, page of ${PAGE_SIZE}, snippets), ${DOCUMENTS} rows, the reader owns ${OWN} and is a member of ${SHARED}:`,
  );
  console.log(
    "no q (reference):",
    await time(RUNS, () =>
      documentService.findAll({ page: 1, pageSize: PAGE_SIZE, userId: reader }),
    ),
  );

  for (const [what, q, budget] of queries) {
    const answer = await documentService.findAll({
      page: 1,
      pageSize: PAGE_SIZE,
      q,
      userId: reader,
    });

    console.log(
      `q="${q}" ${what} [budget ${budget}]: total ${answer.total}, ${await time(RUNS, () => documentService.findAll({ page: 1, pageSize: PAGE_SIZE, q, userId: reader }))}`,
    );
  }

  for (const q of ["midfreqterm", "qzx"]) {
    const plans = await explainPage(reader, q);

    console.log(
      `GIN index documents_search_vector_index in the plan for q=${q}: page ${plans.pageUsesGin}, count ${plans.countUsesGin}`,
    );
  }

  const groups = [
    [
      `${PAGE_SIZE} small documents (~2 KB of text, budget for 24 ≤ 100 ms)`,
      sql`search_text <> '' and split_part(title, ' ', 2)::int % 100 = 1`,
    ],
    [
      `${PAGE_SIZE} medium documents (~30 KB of text, budget for 24 ≤ 100 ms)`,
      sql`split_part(title, ' ', 2)::int % 50 = 7 and split_part(title, ' ', 2)::int % 1000 <> 3`,
    ],
    [
      `${PAGE_SIZE} large documents (~200 000 characters, budget for 24 ≤ 350 ms)`,
      sql`split_part(title, ' ', 2)::int % 1000 = 3`,
    ],
  ] as const;

  console.log(
    `\nts_headline for a page of ${PAGE_SIZE} (findSnippetHeadlines):`,
  );

  for (const [what, condition] of groups) {
    const ids = await idsOf(users, condition);

    console.log(
      `${what}, ${ids.length} rows: ${await time(10, () => loggedRepository.findSnippetHeadlines({ ids, q: "document" }))}`,
    );
  }
};

const runOthers = async () => {
  for (const script of [
    "benchmark-document-search-write",
    "benchmark-document-history",
    "benchmark-document-restore",
  ]) {
    console.log(`\n=== ${script} with the table at this size ===`);

    const process_ = Bun.spawn(["bun", "run", `src/scripts/${script}.ts`], {
      env: process.env,
      stdout: "inherit",
      stderr: "inherit",
    });
    const code = await process_.exited;

    console.log(`${script} exit code ${code}`);
  }
};

const readerEmail = `bench-fts-${label}-0@example.com`;
const created: string[] = [];

try {
  const inserted = await database.client
    .insert(userModel)
    .values(
      Array.from({ length: OTHER_USERS + 1 }, (_, index) => ({
        email: `bench-fts-${label}-${index}@example.com`,
        fullName: `Bench ${index}`,
        passwordHash: "not-a-hash",
      })),
    )
    .returning({ email: userModel.email, id: userModel.id });

  created.push(...inserted.map((row) => row.id));

  const reader = inserted.find((row) => row.email === readerEmail)?.id;

  if (reader === undefined) throw new Error("no reader");

  const others = inserted.filter((row) => row.id !== reader).map((r) => r.id);

  console.log(`run label ${label}`);
  await seed(reader, others);
  await measure(reader, [reader, ...others]);

  if (process.env["FTS_BENCH_SKIP_OTHERS"] !== "1") {
    await runOthers();
  }
} finally {
  const started = performance.now();
  const removed = await database.client
    .delete(userModel)
    .where(like(userModel.email, emailPattern))
    .returning({ id: userModel.id });

  console.log(
    `\ncleanup: ${removed.length} throwaway users and their documents deleted in ${((performance.now() - started) / 1000).toFixed(0)} s`,
  );
  await sqlClient.end();
  await database.close();
}
