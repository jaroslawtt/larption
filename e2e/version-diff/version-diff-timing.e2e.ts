import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { type DocumentContent } from "@shared/index";
import type * as Y from "yjs";
import { buildDiffBundle } from "./diff-bundle";
import { connectToRoom } from "./room-client";
import {
  api,
  closeHistory,
  createDocument,
  editorOf,
  FRONTEND,
  openContext,
  openHistory,
  signUp,
  versionsOf,
} from "./support";

// Ticket version-diff/05, item 2: the browser's time from choosing the
// comparison to the drawn markup on a document of 955 KB (7300 paragraphs, the
// generator of `bench:document-history`), against the budget of ADR-0027,
// decision 4 (the diff itself, in the main thread: an ordinary edit median
// <= 50 ms, at the work limit median <= 200 ms and p95 <= 300 ms). What is
// timed here is more than `diffDocumentContent`: the click, the "Comparing…"
// frame, the diff, building the Tiptap JSON and the static render of the
// whole document, up to the second animation frame after the markup is in the
// DOM. The numbers are written to results/timing.json and printed. Since
// ticket version-history-view/02 the view stands in the full-window history
// mode (a 1280x900 window: the 960 px middle, the 640 px column); ticket
// version-history-view/05 compares its medians with those of version-diff/05
// (no more than 10 % slower).

const PARAGRAPH =
  "The quick brown fox jumps over the lazy dog while the editor keeps ";
const PARAGRAPHS = 7300;
const RUNS = 10;
const RESULTS = join(import.meta.dirname, "results");

const buildContent = (): DocumentContent => ({
  type: "doc",
  content: Array.from({ length: PARAGRAPHS }, (_, index) => ({
    type: "paragraph" as const,
    content: [
      { type: "text" as const, text: `${PARAGRAPH}w0-${String(index)}` },
    ],
  })),
});

const textOf = (fragment: Y.XmlFragment, index: number): Y.XmlText => {
  const paragraph = fragment.get(index) as Y.XmlElement;

  return paragraph.get(0) as Y.XmlText;
};

const replaceWord = (
  fragment: Y.XmlFragment,
  index: number,
  from: string,
  to: string,
): void => {
  const target = textOf(fragment, index);
  const at = target.toString().indexOf(from);

  if (at < 0) throw new Error("word not found");
  target.delete(at, from.length);
  target.insert(at, to);
};

const rewrite = (fragment: Y.XmlFragment, index: number, tag: string): void => {
  const target = textOf(fragment, index);

  target.delete(0, target.length);
  target.insert(0, `Rewritten ${tag} paragraph number ${String(index)} ${tag}`);
};

const percentile = (values: number[], fraction: number): number => {
  const sorted = values.toSorted((a, b) => a - b);

  return (
    sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))] ??
    0
  );
};

type Arm = { __t: null | number; __done: Promise<number> };

// Arms a timer that starts at the next pointer release and stops two
// animation frames after the changes view holds its summary and its markup.
const arm = async (page: Page): Promise<void> => {
  await page.evaluate(() => {
    const w = window as unknown as Arm;

    w.__t = null;
    w.__done = new Promise<number>((resolve) => {
      const observer = new MutationObserver(() => {
        if (w.__t === null) return;
        const section = document.querySelector("section[aria-label^=Changes]");
        const summary = section?.querySelector("[role=status]");
        const body = section?.querySelector(".document-diff");

        if (
          summary !== null &&
          summary !== undefined &&
          /formatting change/.test(summary.textContent ?? "") &&
          (body?.childElementCount ?? 0) > 0
        ) {
          observer.disconnect();
          requestAnimationFrame(() => {
            requestAnimationFrame(() => {
              resolve(performance.now() - (w.__t ?? 0));
            });
          });
        }
      });

      observer.observe(document.body, {
        subtree: true,
        childList: true,
        characterData: true,
      });
      document.addEventListener(
        "pointerup",
        () => {
          w.__t = performance.now();
        },
        { capture: true, once: true },
      );
    });
  });
};

const read = async (page: Page): Promise<number> =>
  await page.evaluate(async () => await (window as unknown as Arm).__done);

type Scenario = {
  label: string;
  apply: (client: Awaited<ReturnType<typeof connectToRoom>>) => Promise<void>;
};

const SCENARIOS: Scenario[] = [
  {
    label: "one-word edit",
    apply: async (client) => {
      await client.edit((fragment) => {
        replaceWord(fragment, 3650, "quick", "slow");
      });
    },
  },
  {
    label: "10 % of the blocks (730 word edits)",
    apply: async (client) => {
      await client.edit((fragment) => {
        for (let index = 0; index < PARAGRAPHS; index += 10) {
          replaceWord(fragment, index, "fox", "cat");
        }
      });
    },
  },
  {
    label: "nearly everything rewritten (7300 blocks)",
    apply: async (client) => {
      for (let start = 0; start < PARAGRAPHS; start += 700) {
        await client.edit((fragment) => {
          for (
            let index = start;
            index < Math.min(PARAGRAPHS, start + 700);
            index += 1
          ) {
            rewrite(fragment, index, "all");
          }
        });
      }
    },
  },
];

test("browser time of the Changes view on a 955 KB document", async ({
  browser,
}) => {
  test.setTimeout(900_000);
  const owner = await signUp("Ada Owner");
  const content = buildContent();
  const size = JSON.stringify(content).length;
  const documentId = await createDocument(owner, content);
  const client = await connectToRoom(documentId, owner.token);
  const side = await openContext(browser, owner);
  const page = side.page;

  await page.goto(`${FRONTEND}/documents/${documentId}`);
  await expect(editorOf(page)).toBeVisible({ timeout: 120_000 });
  await expect(page.getByText("Saved", { exact: true }).first()).toBeVisible({
    timeout: 120_000,
  });

  const name = async (label: string): Promise<void> => {
    const response = await api(
      "POST",
      `/documents/${documentId}/versions`,
      owner.token,
      { name: label },
    );

    expect(response.status).toBe(201);
  };

  await name("big-0");
  const report: {
    label: string;
    firstMs: number;
    medianMs: number;
    p95Ms: number;
    maxMs: number;
    samples: number[];
    diffOnly: {
      medianMs: number;
      p95Ms: number;
      maxMs: number;
      limited: boolean;
    };
  }[] = [];
  const diffPage = await side.context.newPage();

  await diffPage.goto("about:blank");
  await diffPage.addScriptTag({ content: await buildDiffBundle() });

  for (const [position, scenario] of SCENARIOS.entries()) {
    await scenario.apply(client);
    await name(`big-${String(position + 1)}`);
    await openHistory(page);
    await expect(versionsOf(page)).toContainText(`big-${String(position + 1)}`);
    await versionsOf(page)
      .getByRole("button", { name: new RegExp(`^big-${String(position + 1)}`) })
      .first()
      .click();
    await expect(page.getByRole("article").first()).toBeVisible({
      timeout: 60_000,
    });

    // First selection: both versions are read from the server as well.
    await page.getByRole("combobox", { name: "Compare with" }).click();
    await arm(page);
    await page
      .getByRole("option", { name: new RegExp(`^big-${String(position)}`) })
      .click();
    const firstMs = await read(page);

    // Then the view is left and entered again with both versions in memory.
    const samples: number[] = [];

    for (let run = 0; run < RUNS; run += 1) {
      await page.getByRole("button", { name: "Side by side" }).click();
      await expect(page.getByRole("article")).toHaveCount(2, {
        timeout: 60_000,
      });
      await page.waitForTimeout(300);
      await arm(page);
      await page.getByRole("button", { name: "Changes", exact: true }).click();
      samples.push(await read(page));
      await page.waitForTimeout(300);
    }

    // The same pair, `diffDocumentContent` alone in Chromium (ADR-0027's
    // method: the function, fresh data, no rendering).
    const listed = (await (
      await api(
        "GET",
        `/documents/${documentId}/versions?pageSize=50`,
        owner.token,
      )
    ).json()) as { items: { id: string; name: null | string }[] };
    const readVersion = async (label: string): Promise<unknown> => {
      const found = listed.items.find((item) => item.name === label);

      if (found === undefined) throw new Error(`No version ${label}`);

      return (
        (await (
          await api(
            "GET",
            `/documents/${documentId}/versions/${found.id}`,
            owner.token,
          )
        ).json()) as { content: unknown }
      ).content;
    };
    const before = await readVersion(`big-${String(position)}`);
    const after = await readVersion(`big-${String(position + 1)}`);
    const diffOnly = await diffPage.evaluate(
      ({ a, b, runs }) => {
        const diff = (
          window as unknown as {
            diffDocumentContent: (
              x: unknown,
              y: unknown,
            ) => { limited: boolean };
          }
        ).diffDocumentContent;
        const times: number[] = [];
        let limited = false;

        for (let run = 0; run < runs; run += 1) {
          // Fresh copies, as the page's own contents are.
          const first: unknown = JSON.parse(JSON.stringify(a));
          const second: unknown = JSON.parse(JSON.stringify(b));
          const started = performance.now();

          limited = diff(first, second).limited;
          times.push(performance.now() - started);
        }

        return { times, limited };
      },
      { a: before, b: after, runs: 15 },
    );

    report.push({
      diffOnly: {
        medianMs: percentile(diffOnly.times, 0.5),
        p95Ms: percentile(diffOnly.times, 0.95),
        maxMs: Math.max(...diffOnly.times),
        limited: diffOnly.limited,
      },
      label: scenario.label,
      firstMs,
      medianMs: percentile(samples, 0.5),
      p95Ms: percentile(samples, 0.95),
      maxMs: Math.max(...samples),
      samples,
    });
    await closeHistory(page);
  }

  mkdirSync(RESULTS, { recursive: true });
  writeFileSync(
    join(RESULTS, "timing.json"),
    JSON.stringify({ jsonBytes: size, runs: RUNS, report }, null, 2),
  );
  process.stdout.write(
    `\nTiming on ${String(size)} bytes of JSON (ms; first = with the two reads)\n${report
      .map(
        (item) =>
          `  ${item.label}: choice to markup: first ${item.firstMs.toFixed(0)}, median ${item.medianMs.toFixed(0)}, p95 ${item.p95Ms.toFixed(0)}, max ${item.maxMs.toFixed(0)}; diff alone: median ${item.diffOnly.medianMs.toFixed(1)}, p95 ${item.diffOnly.p95Ms.toFixed(1)}, max ${item.diffOnly.maxMs.toFixed(1)}${item.diffOnly.limited ? " (limit reached)" : ""}`,
      )
      .join("\n")}\n`,
  );

  client.close();
  await side.context.close();
});
