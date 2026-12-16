import {
  COLLABORATION_FRAGMENT_NAME,
  type CodeBlockLanguage,
  type DocumentBlockNode,
  type DocumentContent,
  type DocumentInlineNode,
  type HighlightColor,
  type LabelColor,
  documentContentToYXmlFragment,
  documentContentValidationSchema,
} from "@shared/index";
import * as Y from "yjs";

// The text of `db:seed-demo` (seed-demo-data.ts): the documents of a small
// product team building "Plover", an appointment and reminder service for
// clinics and studios. About forty documents are written by hand; the rest
// come from templates of the kinds a team writes every week (meeting notes,
// reports, retros, release notes, postmortems, customer calls). Pure: no
// database, so the test checks it without one.

// ------------------------------------------------------------------- random

// mulberry32: a seeded generator, so two seeds of different users look alike.
const createRandom = (seed: number): (() => number) => {
  let state = seed >>> 0;

  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);

    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
};

type Random = () => number;

const randomTools = (random: Random) => {
  const pick = <T>(values: readonly T[]): T => {
    const value = values[Math.floor(random() * values.length)];

    if (value === undefined) throw new Error("pick from an empty list");

    return value;
  };
  const between = (min: number, max: number): number =>
    min + Math.floor(random() * (max - min + 1));
  const shuffle = <T>(values: readonly T[]): T[] => {
    const result = [...values];

    for (let index = result.length - 1; index > 0; index -= 1) {
      const other = Math.floor(random() * (index + 1));
      const current = result[index] as T;
      result[index] = result[other] as T;
      result[other] = current;
    }

    return result;
  };
  const sample = <T>(values: readonly T[], count: number): T[] =>
    shuffle(values).slice(0, count);
  const chance = (probability: number): boolean => random() < probability;

  return { between, chance, pick, sample, shuffle };
};

type Tools = ReturnType<typeof randomTools>;

// ------------------------------------------------------------------- blocks

type ParagraphNode = Extract<DocumentBlockNode, { type: "paragraph" }>;
type ListItemNode = Extract<
  DocumentBlockNode,
  { type: "bulletList" }
>["content"][number];
type InlinePart = DocumentInlineNode | string;

const t = (value: string, marks?: DocumentInlineNode["marks"]) =>
  ({
    type: "text",
    text: value,
    ...(marks === undefined ? {} : { marks }),
  }) satisfies DocumentInlineNode;

const b = (value: string) => t(value, [{ type: "bold" }]);
const em = (value: string) => t(value, [{ type: "italic" }]);
const c = (value: string) => t(value, [{ type: "code" }]);
const del = (value: string) => t(value, [{ type: "strike" }]);
const mark = (value: string, color: HighlightColor = "yellow") =>
  t(value, [{ type: "highlight", attrs: { color } }]);
const a = (value: string, href: string) =>
  t(value, [{ type: "link", attrs: { href } }]);

const inline = (parts: readonly InlinePart[]): DocumentInlineNode[] =>
  parts
    .filter((part) => part !== "")
    .map((part) => (typeof part === "string" ? t(part) : part));

const p = (...parts: InlinePart[]): ParagraphNode => {
  const content = inline(parts);

  return content.length === 0
    ? { type: "paragraph" }
    : { type: "paragraph", content };
};

const heading = (level: 1 | 2 | 3, value: string): DocumentBlockNode => ({
  type: "heading",
  attrs: { level },
  content: [t(value)],
});
const h2 = (value: string) => heading(2, value);
const h3 = (value: string) => heading(3, value);

type ListEntry = InlinePart[] | ListItemNode | string;

const li = (
  parts: InlinePart | InlinePart[],
  ...children: DocumentBlockNode[]
): ListItemNode => ({
  type: "listItem",
  content: [p(...(Array.isArray(parts) ? parts : [parts])), ...children],
});

const toItem = (entry: ListEntry): ListItemNode =>
  typeof entry === "string"
    ? li(entry)
    : Array.isArray(entry)
      ? li(entry)
      : entry;

const ul = (...entries: ListEntry[]): DocumentBlockNode => ({
  type: "bulletList",
  content: entries.map(toItem),
});

const ol = (...entries: ListEntry[]): DocumentBlockNode => ({
  type: "orderedList",
  attrs: { start: 1, type: null },
  content: entries.map(toItem),
});

const tasks = (
  ...items: (readonly [boolean, InlinePart[] | string])[]
): DocumentBlockNode => ({
  type: "taskList",
  content: items.map(([checked, value]) => ({
    type: "taskItem" as const,
    attrs: { checked },
    content: [p(...(typeof value === "string" ? [value] : value))],
  })),
});

const cell = (type: "tableCell" | "tableHeader", value: string) => ({
  type,
  attrs: { colspan: 1, rowspan: 1, colwidth: null },
  content: [p(value)],
});

const table = (
  header: readonly string[],
  ...rows: (readonly string[])[]
): DocumentBlockNode => ({
  type: "table",
  content: [header, ...rows].map((row, index) => ({
    type: "tableRow" as const,
    content: row.map((value) =>
      cell(index === 0 ? "tableHeader" : "tableCell", value),
    ),
  })),
});

const code = (language: CodeBlockLanguage, value: string) =>
  ({
    type: "codeBlock",
    attrs: { language },
    content: [{ type: "text", text: value }],
  }) satisfies DocumentBlockNode;

const callout = (
  variant: "info" | "warning",
  first: InlinePart[] | string,
  ...rest: DocumentBlockNode[]
): DocumentBlockNode => ({
  type: "callout",
  attrs: { variant },
  content: [p(...(typeof first === "string" ? [first] : first)), ...rest],
});

const quote = (...paragraphs: string[]): DocumentBlockNode => ({
  type: "blockquote",
  content: paragraphs.map((value) => p(value)),
});

const hr = (): DocumentBlockNode => ({ type: "horizontalRule" });

// ------------------------------------------------------------------- people

const FAKE_PEOPLE = [
  { fullName: "Maya Chen", firstName: "Maya", role: "Product manager" },
  {
    fullName: "Oleksandra Shevchenko-Kovalenko",
    firstName: "Oleksandra",
    role: "QA engineer",
  },
  { fullName: "Daniel Okafor", firstName: "Daniel", role: "Engineering lead" },
  { fullName: "Kenji Watanabe", firstName: "Kenji", role: "Head of support" },
] as const;

// Colleagues named in the text only; they have no account.
const COLLEAGUES = [
  "Priya",
  "Tom",
  "Lena",
  "Arjun",
  "Chloe",
  "Marek",
  "Sam",
  "Ines",
  "Sofia",
] as const;

const TEAM = [
  ...FAKE_PEOPLE.map(({ firstName }) => firstName),
  ...COLLEAGUES,
] as const;

// ------------------------------------------------------------ labels, spaces

const SEED_LABELS = [
  { name: "Spec", color: "blue" },
  { name: "Meeting notes", color: "gray" },
  { name: "Incident", color: "red" },
  { name: "Research", color: "purple" },
  { name: "Release", color: "green" },
  { name: "Planning", color: "orange" },
  { name: "How-to", color: "teal" },
  { name: "Needs review", color: "yellow" },
] as const satisfies readonly { color: LabelColor; name: string }[];

type SeedLabelName = (typeof SEED_LABELS)[number]["name"];

const OWNER_SPACES = [
  {
    key: "product",
    name: "Product",
    folders: ["Specs", "Research", "Roadmap"],
  },
  {
    key: "engineering",
    name: "Engineering",
    folders: ["RFCs", "Runbooks", "Postmortems"],
  },
  { key: "design", name: "Design", folders: ["Reviews", "Guidelines"] },
  {
    key: "success",
    name: "Customer Success",
    folders: ["Playbooks"],
  },
  { key: "marketing", name: "Marketing", folders: ["Launches"] },
  { key: "people", name: "People & Operations", folders: [] },
] as const;

type OwnerSpaceKey = (typeof OWNER_SPACES)[number]["key"];

type SeedPlace = { folder?: string; space: OwnerSpaceKey };

// Maya's space the user joins by link.
const TEAM_SPACE = {
  name: "Mobile app squad",
  folders: ["Specs", "Meeting notes"],
} as const;

// ---------------------------------------------------------------- documents

// "owner" is the seeded user; a number is the index of a fake user.
type SeedAuthor = "owner" | 0 | 1 | 2 | 3;

type SeedComment = { author: SeedAuthor; body: string; mention?: SeedAuthor };

type SeedThread = {
  comments: [SeedComment, ...SeedComment[]];
  // Exact text of one paragraph of the document: the comment's anchor.
  quote: string;
  resolved?: true;
};

type SeedDocument = {
  blocks: DocumentBlockNode[];
  labels: SeedLabelName[];
  published?: true;
  // Named versions: the document is made with the first `blocks` of its
  // body, each version is taken, then the body grows to the next count and
  // at last to the whole.
  revisions?: { blocks: number; name: string }[];
  threads?: SeedThread[];
  // The first heading; null: no heading at all, listed as "Untitled".
  title: null | string;
};

const contentOf = (
  document: Pick<SeedDocument, "blocks" | "title">,
  blocks?: number,
): DocumentContent => {
  const body =
    blocks === undefined ? document.blocks : document.blocks.slice(0, blocks);
  const content: DocumentContent = {
    type: "doc",
    content:
      document.title === null ? body : [heading(1, document.title), ...body],
  };
  const checked = documentContentValidationSchema.safeParse(content);

  if (!checked.success) {
    throw new Error(
      `Seed content "${document.title ?? "Untitled"}" is invalid`,
      {
        cause: checked.error,
      },
    );
  }

  return content;
};

const toYDoc = (content: DocumentContent): Y.Doc => {
  const doc = new Y.Doc();

  documentContentToYXmlFragment(
    content,
    doc.getXmlFragment(COLLABORATION_FRAGMENT_NAME),
  );

  return doc;
};

// The text run of a paragraph (in a list, callout or table too) holding
// `quote`, and where it starts; null when no paragraph has it.
const findQuote = (
  doc: Y.Doc,
  quote: string,
): null | { index: number; text: Y.XmlText } => {
  const stack: (Y.XmlElement | Y.XmlText)[] = doc
    .getXmlFragment(COLLABORATION_FRAGMENT_NAME)
    .toArray()
    .filter(
      (node): node is Y.XmlElement | Y.XmlText =>
        node instanceof Y.XmlElement || node instanceof Y.XmlText,
    );

  for (let node = stack.shift(); node !== undefined; node = stack.shift()) {
    if (node instanceof Y.XmlElement) {
      stack.unshift(
        ...node
          .toArray()
          .filter(
            (child): child is Y.XmlElement | Y.XmlText =>
              child instanceof Y.XmlElement || child instanceof Y.XmlText,
          ),
      );
      continue;
    }

    const parent = node.parent;

    if (!(parent instanceof Y.XmlElement) || parent.nodeName !== "paragraph") {
      continue;
    }

    const plain = (node.toDelta() as { insert: unknown }[])
      .map(({ insert }) => (typeof insert === "string" ? insert : ""))
      .join("");
    const index = plain.indexOf(quote);

    if (index !== -1) return { index, text: node };
  }

  return null;
};

// ---------------------------------------------------- handwritten documents

const LINKS = {
  figma: "https://www.figma.com/file/plover-booking-flow",
  status: "https://status.plover.example.com",
  help: "https://help.plover.example.com",
  api: "https://developers.plover.example.com/webhooks",
  linear: "https://linear.app/plover/project/online-payments",
  dashboard: "https://metabase.plover.example.com/dashboard/12",
  stripe: "https://stripe.com/docs/payments/payment-intents",
  rfc: "https://datatracker.ietf.org/doc/html/rfc5545",
  wcag: "https://www.w3.org/WAI/WCAG22/quickref/",
} as const;

// Ranks 0–15 of the active list, in this order: ten discussed, four with
// named versions, two published.
const FEATURED: SeedDocument[] = [
  {
    title: "Spec: Waitlist for fully booked days",
    labels: ["Spec", "Needs review"],
    blocks: [
      p(
        "When a day is fully booked, clients leave the booking page and call the front desk instead. A waitlist lets them ask for a slot and get a text the moment one opens, without anyone at the clinic chasing cancellations by hand.",
      ),
      h2("Problem"),
      p(
        "Front-desk staff told us they spend 30 to 45 minutes a day calling people back after cancellations. Most clinics keep the list on paper, so the first person who happens to call gets the slot, not the person who asked first.",
      ),
      h2("Proposal"),
      ul(
        "A client on a full day sees “Join the waitlist” instead of an empty calendar.",
        "When a slot opens, the first person on the list gets an SMS and has 20 minutes to claim it.",
        "If they do not answer, the offer moves to the next person automatically.",
        "Staff see the waitlist in the day view and can offer a slot to anyone on it manually.",
      ),
      callout(
        "info",
        "The 20-minute hold is a guess. We will make it a clinic setting if the pilot shows it is too short for evening slots.",
      ),
      h2("Out of scope"),
      ul(
        "Waitlists for group classes (they have their own capacity rules).",
        "Priority ordering by client type or membership.",
      ),
      h2("Open questions"),
      ol(
        "Do we notify everyone at once for same-day slots, or still one at a time?",
        "Should a client be able to sit on more than one waitlist at the same clinic?",
        "What happens to the waitlist when the clinic closes the day for a holiday?",
      ),
      h2("Success metrics"),
      table(
        ["Metric", "Today", "Target after 60 days"],
        ["Cancelled slots rebooked", "38%", "65%"],
        ["Calls about availability per day", "14", "8"],
        ["Time from cancellation to rebooking", "3.5 h", "under 1 h"],
      ),
    ],
    threads: [
      {
        quote:
          "Staff see the waitlist in the day view and can offer a slot to anyone on it manually.",
        comments: [
          {
            author: 1,
            body: "What happens when two people at the desk offer the same slot at once?",
          },
          {
            author: 0,
            body: "The first offer wins and the second person sees that the slot is gone. I'll add it to the spec.",
          },
          { author: 1, body: "Thanks, I'll write a test case for it." },
        ],
      },
      {
        quote: "has 20 minutes to claim it",
        comments: [
          {
            author: 3,
            body: "Twenty minutes is short for older clients. Support hears this a lot with confirmation texts already.",
            mention: "owner",
          },
          {
            author: "owner",
            body: "Fair point. Let's start at 30 for the pilot and log how long people actually take.",
          },
          {
            author: 0,
            body: "Agreed. I'll add the claim time to the pilot dashboard.",
          },
        ],
      },
      {
        quote: "Front-desk staff told us they spend 30 to 45 minutes a day",
        comments: [
          {
            author: 0,
            body: "Source for this is the five interviews in Research → front-desk staff. Worth linking.",
          },
        ],
        resolved: true,
      },
    ],
  },
  {
    title: "Roadmap: the next two quarters",
    labels: ["Planning"],
    blocks: [
      p(
        "This is the plan we agreed on at the planning offsite. It is a direction, not a promise: we review it every month in the product sync and move things when we learn something new.",
      ),
      h2("Themes"),
      ol(
        [
          b("Get paid at booking."),
          " Deposits and online payments, so no-shows cost the client, not the clinic.",
        ],
        [
          b("Fill the empty slots."),
          " Waitlist, smarter reminders and rebooking from the reminder itself.",
        ],
        [
          b("Run more than one location."),
          " Shared staff, per-location hours and one report across them.",
        ],
      ),
      h2("What ships when"),
      table(
        ["Item", "Owner", "Target", "Status"],
        ["Online payments at booking", "Maya", "Month 1", "In progress"],
        ["Waitlist", "Maya", "Month 2", "Spec in review"],
        ["Calendar sync (Google, Outlook)", "Daniel", "Month 2", "RFC"],
        ["Multi-location reports", "Priya", "Month 4", "Not started"],
        ["Mobile app for staff", "Tom", "Month 5", "Discovery"],
      ),
      callout(
        "warning",
        "We have one backend engineer short until the hire lands. If the hire slips, calendar sync moves after the waitlist.",
      ),
      h2("Not on this roadmap"),
      ul(
        "Insurance billing. Every clinic asks, but the rules differ by country and it would take the whole team for a year.",
        "A marketplace where clients find clinics. We sell to clinics, not to their clients.",
      ),
    ],
    threads: [
      {
        quote: "A marketplace where clients find clinics.",
        comments: [
          {
            author: 3,
            body: "Clinics ask whether we send them new clients. Worth a line in the sales FAQ?",
          },
          { author: 0, body: "Yes, I'll add it with this wording." },
        ],
      },
      {
        quote: "We have one backend engineer short until the hire lands.",
        comments: [
          {
            author: 2,
            body: "If the hire lands by month 2 they will still need four weeks to ramp up. I would plan calendar sync for month 3 regardless.",
          },
          {
            author: "owner",
            body: "OK, moving it to month 3 and keeping month 2 as the stretch goal.",
            mention: 2,
          },
        ],
      },
      {
        quote: "Insurance billing.",
        comments: [
          {
            author: 0,
            body: "Sales will push back on this one. Can we at least say when we will look at it again?",
          },
          {
            author: "owner",
            body: "Let's say: we revisit at the end of the year with the numbers from the payments launch.",
          },
        ],
      },
    ],
  },
  {
    title: "Postmortem: SMS reminders sent twice",
    labels: ["Incident"],
    blocks: [
      callout("warning", [
        b("Impact: "),
        "for 2 hours and 10 minutes, 4,212 clients of 61 clinics received the same appointment reminder twice. No reminder was lost and no data leaked.",
      ]),
      h2("What happened"),
      p(
        "A deploy at 08:55 restarted the reminder worker while it was halfway through the 09:00 batch. The new worker picked up the batch from the start because the old one had not yet marked any message as sent.",
      ),
      h2("Timeline"),
      table(
        ["Time", "Event"],
        ["08:55", "Deploy of the API starts; the reminder worker restarts"],
        ["09:02", "First support ticket: “I got the same text twice”"],
        ["09:20", "Kenji escalates to the on-call engineer"],
        ["09:48", "Cause found: no idempotency key on outgoing messages"],
        ["11:05", "Fix deployed; duplicates stop"],
      ),
      h2("Root cause"),
      p(
        "Messages were marked as sent only after the whole batch finished. The SMS provider accepts the same message twice, so nothing stopped the second worker from sending it again.",
      ),
      h2("What went well"),
      ul(
        "Support noticed within seven minutes and the template for affected clinics was ready in twenty.",
        "The fix was small and safe to deploy in the middle of the day.",
      ),
      h2("Action items"),
      tasks(
        [
          true,
          "Send each message with an idempotency key built from the appointment and the reminder type.",
        ],
        [
          true,
          "Mark every message as sent the moment the provider accepts it, not at the end of the batch.",
        ],
        [
          false,
          "Drain the reminder worker before a deploy instead of killing it.",
        ],
        [
          false,
          "Alert when more than 1% of reminders in an hour go to the same phone number twice.",
        ],
      ),
    ],
    threads: [
      {
        quote: "Support noticed within seven minutes",
        comments: [
          {
            author: 3,
            body: "Credit to Sam, who spotted the pattern in the first three tickets.",
          },
          { author: 2, body: "Noted, adding it to what went well." },
        ],
      },
      {
        quote: "The SMS provider accepts the same message twice",
        comments: [
          {
            author: 2,
            body: "Small correction: it supports idempotency keys, we just never sent one. Worth saying so the action item makes sense.",
          },
        ],
        resolved: true,
      },
      {
        quote:
          "Drain the reminder worker before a deploy instead of killing it.",
        comments: [
          {
            author: 3,
            body: "Can we get a date on this one? Clinics asked whether it can happen again.",
            mention: 2,
          },
          {
            author: 2,
            body: "Next sprint. I'll pair with Tom on it on Tuesday.",
          },
        ],
      },
    ],
  },
  {
    title: "RFC: Move reminders to a job queue",
    labels: ["Spec", "Needs review"],
    blocks: [
      p(
        "Reminders are sent by a cron job that wakes up every minute and scans the appointments table. It worked at 50 clinics; at 400 it takes 40 seconds per run and holds a lock the booking page also needs.",
      ),
      h2("Proposal"),
      p(
        "When an appointment is booked or moved, we enqueue one job per reminder with the time it is due. A pool of workers takes due jobs from the queue. Moving or cancelling the appointment cancels its jobs.",
      ),
      code(
        "typescript",
        "await queue.enqueue('send-reminder', {\n  appointmentId: appointment.id,\n  kind: 'day-before',\n  runAt: subtractHours(appointment.startsAt, 24),\n  idempotencyKey: `${appointment.id}:day-before`,\n});",
      ),
      h2("Alternatives considered"),
      ul(
        [
          b("Keep the cron job, add an index."),
          " Buys us a few months; the lock stays.",
        ],
        [
          b("A managed queue (SQS)."),
          " One more service to run locally and in CI, for volume Postgres handles fine.",
        ],
        [
          b("pg-boss on our own Postgres."),
          " Chosen: no new infrastructure, jobs commit with the booking.",
        ],
      ),
      h2("Rollout"),
      ol(
        "Write jobs for new bookings while the cron job keeps sending.",
        "Backfill jobs for every future appointment.",
        "Switch sending to the queue for 10% of clinics, then all.",
        "Delete the cron job.",
      ),
      callout(
        "info",
        "Reminders sent during the switch carry the same idempotency key in both paths, so a clinic never gets one twice.",
      ),
    ],
    threads: [
      {
        quote:
          "Reminders sent during the switch carry the same idempotency key in both paths",
        comments: [
          {
            author: 1,
            body: "Can we check this on staging with a clinic that has both paths on?",
          },
          {
            author: 2,
            body: "Yes, I'll set up two test clinics, one on each path.",
          },
          {
            author: 1,
            body: "Great, I'll run the reminder suite against both.",
          },
        ],
      },
      {
        quote: "pg-boss on our own Postgres.",
        comments: [
          {
            author: 1,
            body: "How do we test this locally? Do the e2e tests need a running worker now?",
          },
          {
            author: 2,
            body: "The worker runs in the same process in tests, with a fake clock. I'll add a section on it.",
          },
        ],
      },
      {
        quote: "Backfill jobs for every future appointment.",
        comments: [
          {
            author: 1,
            body: "Some clinics have appointments booked two years ahead. That is a lot of jobs sitting in the table.",
          },
          {
            author: "owner",
            body: "We could only enqueue jobs for the next 30 days and let a nightly job top them up.",
            mention: 2,
          },
        ],
      },
    ],
  },
  {
    title: "Onboarding: your first week at Plover",
    labels: ["How-to"],
    blocks: [
      p(
        "Welcome! This page is what we wish someone had given us on day one. Read it once, then keep it open: most questions in the first week are answered here.",
      ),
      h2("Day one"),
      tasks(
        [
          false,
          "Get your laptop and accounts from Ines (Google, Slack, GitHub, Linear).",
        ],
        [false, "Lunch with your buddy. They will find you."],
        [
          false,
          "Run the app locally by following the README in the main repository.",
        ],
        [
          false,
          "Book a 30-minute call with a customer from the list in Customer Success.",
        ],
      ),
      h2("How we work"),
      ul(
        [
          b("Writing first."),
          " Decisions live in documents, not in Slack threads. If it matters, it gets a page.",
        ],
        [
          b("Small changes."),
          " Most pull requests are under 300 lines and merge the same day.",
        ],
        [
          b("Customers weekly."),
          " Everyone, engineers included, talks to a customer at least once a week.",
        ],
      ),
      h2("Who to ask"),
      table(
        ["Question", "Ask"],
        ["Product and priorities", "Maya"],
        ["Code, deploys, on-call", "Daniel"],
        ["What customers say", "Kenji"],
        ["Testing and releases", "Oleksandra"],
        ["Payroll, equipment, time off", "Ines"],
      ),
      callout(
        "info",
        "Your first on-call shift is in week six, always paired with someone who has done it before.",
      ),
    ],
    threads: [
      {
        quote: "Book a 30-minute call with a customer",
        comments: [
          {
            author: 3,
            body: "Happy to set these up. New people can shadow one of my calls first if they prefer.",
          },
          {
            author: "owner",
            body: "Love it. Adding that as an option.",
          },
        ],
        resolved: true,
      },
      {
        quote: "Your first on-call shift is in week six",
        comments: [
          {
            author: 2,
            body: "We moved it to week eight last month. Can you update?",
            mention: "owner",
          },
        ],
      },
    ],
  },
  {
    title: "User interviews: front-desk staff",
    labels: ["Research"],
    blocks: [
      p(
        "We talked to five receptionists and practice managers at clinics of different sizes. The question was simple: what does your morning look like, and where does Plover get in the way?",
      ),
      h2("What we heard"),
      ul(
        "Mornings are about the phone. People call to move appointments, and every call means opening two screens.",
        "Cancellations are the biggest source of lost revenue, and nobody has time to fill them.",
        "The week view is used far more than the day view, but it hides the client’s phone number.",
        "Reminders work. Three of five said no-shows dropped by about a third after switching to Plover.",
      ),
      quote(
        "If someone cancels at eight, I know I should call the people who wanted that day. By nine the phone has rung twenty times and I have forgotten.",
      ),
      h2("Participants"),
      table(
        ["Clinic", "Role", "Staff", "Plover since"],
        ["Physio studio, Kraków", "Receptionist", "6", "2 years"],
        ["Dental practice, Leeds", "Practice manager", "14", "8 months"],
        ["Massage studio, Porto", "Owner", "3", "1 year"],
        ["Pediatric clinic, Lviv", "Receptionist", "22", "3 months"],
        ["Yoga studio, Berlin", "Front desk", "4", "1.5 years"],
      ),
      h2("What we will do"),
      ol(
        "Show the phone number on hover in the week view.",
        "Spec the waitlist (see Spec: Waitlist for fully booked days).",
        "Look at moving an appointment from the reminder reply, so the call never happens.",
      ),
    ],
    threads: [
      {
        quote: "Look at moving an appointment from the reminder reply",
        comments: [
          {
            author: 3,
            body: "Clients already try this. They reply “can we do Thursday?” and nobody reads it.",
          },
          {
            author: 0,
            body: "That's a strong signal. Let's put it in the ideas backlog with this example.",
          },
        ],
      },
      {
        quote: "but it hides the client’s phone number",
        comments: [
          {
            author: 0,
            body: "This came up in support tickets too. Quick win, I think.",
          },
          {
            author: 3,
            body: "Yes, about ten tickets a month ask for it.",
            mention: 0,
          },
          {
            author: "owner",
            body: "Added it to the next sprint as a small item.",
          },
        ],
      },
      {
        quote: "Reminders work.",
        comments: [
          {
            author: 0,
            body: "Do we have the no-show numbers from the dashboard to back this up?",
            mention: "owner",
          },
          {
            author: "owner",
            body: "Yes: 11.2% before, 7.4% after, across clinics that joined last year.",
          },
        ],
      },
    ],
  },
  {
    title: "Design review: calendar week view",
    labels: ["Meeting notes"],
    blocks: [
      p(
        "Sofia walked us through the new week view. The goal is to make a busy week readable at a glance and to make moving an appointment a drag instead of a form.",
      ),
      h2("Feedback"),
      ul(
        "The colour per staff member works well up to six people; after that the colours get hard to tell apart.",
        "Dragging needs a clear way to cancel. Escape should put the appointment back.",
        [
          "Empty slots should look clickable. Right now they read as ",
          em("closed"),
          ".",
        ],
        "On a laptop screen the 15-minute rows are too short to read the client’s name.",
      ),
      h2("Decisions"),
      ul(
        "Show initials instead of full names when a row is shorter than 24 px.",
        "Use pattern as well as colour for staff when there are more than six.",
        "Ship behind a flag for ten clinics first.",
      ),
      p(
        "Prototype: ",
        a("booking flow in Figma", LINKS.figma),
        ". Next review in two weeks with the drag interactions built.",
      ),
    ],
    threads: [
      {
        quote:
          "On a laptop screen the 15-minute rows are too short to read the client’s name.",
        comments: [
          {
            author: 1,
            body: "Same on the small screens at the front desk of the clinic in Lviv.",
          },
          {
            author: 0,
            body: "Initials should fix it. Let's check with them after the change.",
          },
        ],
      },
      {
        quote: "Escape should put the appointment back.",
        comments: [
          {
            author: 1,
            body: "Also on touch screens: what cancels a drag there? Some clinics use tablets at the desk.",
          },
          {
            author: "owner",
            body: "Dropping it outside the calendar. I'll add it to the notes.",
          },
        ],
      },
      {
        quote: "Ship behind a flag for ten clinics first.",
        comments: [
          {
            author: 0,
            body: "I have a list of clinics that asked for this. I'll share it.",
            mention: "owner",
          },
        ],
        resolved: true,
      },
    ],
  },
  {
    title: "Pricing page copy — draft",
    labels: ["Needs review"],
    blocks: [
      p(
        "Draft copy for the new pricing page that goes live with online payments. The tone is plain and friendly: clinics should know what they will pay before they talk to anyone.",
      ),
      h2("Headline"),
      p(b("Fewer no-shows. Fuller days. One simple price.")),
      h2("Plans"),
      table(
        ["Plan", "Price", "For"],
        ["Solo", "€19 a month", "One practitioner, one calendar"],
        ["Studio", "€49 a month", "Up to 10 staff, SMS reminders included"],
        [
          "Clinic",
          "€99 a month",
          "Unlimited staff, several locations, reports",
        ],
      ),
      h2("FAQ"),
      h3("Do I pay for SMS?"),
      p(
        "Studio and Clinic plans include 500 and 2,000 messages a month. After that, each message costs 4 cents.",
      ),
      h3("Is there a contract?"),
      p(
        "No. You pay monthly and can cancel at any time from the settings page.",
      ),
      h3("What does online payment cost?"),
      p(
        "Card payments cost 1.5% plus 25 cents per booking, paid by the clinic. We do not add a fee for your clients.",
      ),
    ],
    threads: [
      {
        quote: "After that, each message costs 4 cents.",
        comments: [
          {
            author: 0,
            body: "Finance confirmed 5 cents last week because of the provider's new rates.",
            mention: "owner",
          },
          { author: "owner", body: "Updating, thanks." },
          {
            author: 3,
            body: "Can we also say where to see how many messages are left this month? That is a common ticket.",
          },
        ],
      },
      {
        quote: "We do not add a fee for your clients.",
        comments: [
          {
            author: 3,
            body: "Love this line. Clinics complain about competitors adding booking fees all the time.",
          },
          { author: 0, body: "Let's keep it prominent." },
        ],
      },
    ],
  },
  {
    title: "Support playbook: refunds and billing disputes",
    labels: ["How-to"],
    blocks: [
      p(
        "How we handle a clinic that asks for a refund or disputes a charge. The goal is to answer within one business day and to keep the decision consistent, whoever is on support.",
      ),
      h2("Refunds of the subscription"),
      ul(
        "First month: refund in full, no questions asked.",
        "Later months: refund the current month if the clinic cancels within 7 days of the charge.",
        "Annual plans: refund the unused months, minus the discount they received.",
      ),
      h2("SMS overage disputes"),
      p(
        "Check the message log first. Most disputes are clinics that sent reminders for a whole year of recurring appointments at once. Explain what happened, refund half of the overage once, and show them the monthly limit setting.",
      ),
      callout(
        "warning",
        "Never refund a card dispute (chargeback) ourselves. Answer it through the payment provider, or the clinic is refunded twice.",
      ),
      h2("Escalation"),
      ol(
        "Over €200: ask Kenji before you reply.",
        "A clinic threatens to leave: loop in Maya the same day.",
        "Anything that looks like fraud: stop and write in #support-escalations.",
      ),
    ],
    threads: [
      {
        quote: "refund half of the overage once",
        comments: [
          {
            author: 3,
            body: "This is how we did it last quarter. Do we want to make it a full refund for clinics under 6 months?",
          },
          {
            author: "owner",
            body: "Let's try it for a month and see what it costs.",
            mention: 3,
          },
          { author: 1, body: "I can add the tag so we can count them." },
        ],
      },
      {
        quote: "Over €200: ask Kenji before you reply.",
        comments: [
          { author: 3, body: "Make it €300, €200 comes up daily now." },
        ],
        resolved: true,
      },
    ],
  },
  {
    title: "Launch plan: online payments",
    labels: ["Planning", "Release"],
    blocks: [
      p(
        "Online payments go live for every clinic on the Studio and Clinic plans. This plan covers who does what in the two weeks around the launch.",
      ),
      h2("Before launch"),
      tasks(
        [true, "Payments enabled for the 20 pilot clinics."],
        [true, "Help article: setting up payments and deposits."],
        [false, "Pricing page copy final (see Pricing page copy — draft)."],
        [false, "Email to all clinics, scheduled for launch morning."],
        [false, "Support briefed, macros ready for the top five questions."],
      ),
      h2("Launch day"),
      ul(
        "09:00 the flag goes on for everyone; Daniel watches errors and payment failures.",
        "10:00 the email goes out.",
        "All day: support answers in under an hour; questions go into a shared doc.",
      ),
      h2("After launch"),
      ul(
        "Daily check of failed payments for a week.",
        "Retro on day 10.",
        "A short customer story with one of the pilot clinics.",
      ),
      callout(
        "info",
        "If more than 2% of payments fail in the first hour, we switch the flag off and nobody needs to ask permission.",
      ),
    ],
    threads: [
      {
        quote: "Support briefed, macros ready for the top five questions.",
        comments: [
          {
            author: 3,
            body: "Which five? I have a guess but want to check with the pilot data.",
            mention: 0,
          },
          {
            author: 0,
            body: "Deposits, refunds, payout timing, fees, and how to turn it off. Pilot tickets agree.",
          },
        ],
      },
      {
        quote: "A short customer story with one of the pilot clinics.",
        comments: [
          {
            author: 0,
            body: "The physio studio in Kraków said yes. Can marketing take it from here?",
            mention: "owner",
          },
          { author: "owner", body: "Yes, I'll set up the call." },
        ],
      },
    ],
  },
  {
    title: "Spec: Online payments at booking",
    labels: ["Spec"],
    revisions: [
      { name: "First draft", blocks: 4 },
      { name: "Ready for review", blocks: 9 },
    ],
    blocks: [
      p(
        "Clients pay for an appointment, or a deposit, when they book it. Clinics choose per service whether payment is required, optional or off.",
      ),
      h2("Why"),
      p(
        "No-shows cost a small clinic about a day of revenue a month. A deposit makes clients cancel instead of not showing up, and cancellations can be refilled.",
      ),
      h2("Flow"),
      ol(
        "The client picks a slot and enters their details, as today.",
        "If the service needs payment, a card form appears below the details.",
        "The booking is confirmed only after the payment succeeds.",
        "The confirmation email and the reminder both show what was paid.",
      ),
      h2("Refunds"),
      p(
        "A client who cancels before the clinic's cancellation window gets the deposit back automatically. After the window, the clinic decides from the appointment page.",
      ),
      h2("Technical notes"),
      p(
        "We use Stripe Connect with one connected account per clinic, and ",
        a("payment intents", LINKS.stripe),
        " so a card that needs 3-D Secure works on the booking page.",
      ),
      code(
        "json",
        JSON.stringify(
          {
            serviceId: "svc_7f3a",
            payment: { mode: "deposit", amount: 2000, currency: "eur" },
            cancellationWindowHours: 24,
          },
          null,
          2,
        ),
      ),
      callout(
        "warning",
        "Clinics in countries Stripe Connect does not support cannot turn payments on. The setting explains why instead of hiding.",
      ),
      h2("Metrics"),
      table(
        ["Metric", "Target"],
        ["Clinics with payments on after 60 days", "30%"],
        ["No-show rate at those clinics", "down by half"],
        ["Payment failures", "under 2%"],
      ),
    ],
  },
  {
    title: "RFC: Calendar sync with Google and Outlook",
    labels: ["Spec"],
    revisions: [
      { name: "First draft", blocks: 3 },
      { name: "Ready for review", blocks: 7 },
    ],
    blocks: [
      p(
        "Practitioners keep a personal calendar next to Plover and double-book themselves. This RFC proposes a two-way sync with Google Calendar and Outlook.",
      ),
      h2("Scope"),
      ul(
        "Plover appointments appear in the practitioner's calendar as busy events.",
        "Busy events from their calendar block those times in Plover.",
        "Details of personal events never come into Plover, only the busy time.",
      ),
      h2("Design"),
      p(
        "We subscribe to change notifications from both providers and keep a sync token per calendar. A change from the provider becomes a block in Plover within a minute; a change in Plover is pushed right away.",
      ),
      code(
        "sql",
        "create table calendar_connections (\n  id uuid primary key,\n  staff_id uuid not null references staff(id) on delete cascade,\n  provider text not null check (provider in ('google', 'outlook')),\n  sync_token text,\n  connected_at timestamptz not null default now()\n);",
      ),
      h2("Risks"),
      ul(
        "Recurring events with exceptions are the classic source of bugs. We follow the iCalendar rules in RFC 5545 and test against real exports.",
        "Tokens expire when a practitioner changes their password; the UI must ask them to reconnect.",
      ),
      p("Reference: ", a("RFC 5545, iCalendar", LINKS.rfc), "."),
      h2("Milestones"),
      tasks(
        [false, "Google, read only: busy times block Plover."],
        [false, "Google, two way."],
        [false, "Outlook, both directions."],
      ),
    ],
  },
  {
    title: "Hiring plan: second backend engineer",
    labels: ["Planning"],
    revisions: [
      { name: "First draft", blocks: 3 },
      { name: "Ready for review", blocks: 6 },
    ],
    blocks: [
      p(
        "We are hiring a second backend engineer so that payments, reminders and calendar sync are not all waiting on one person.",
      ),
      h2("What they will own"),
      ul(
        "Reminders and the job queue, from the first week.",
        "Calendar sync together with Daniel.",
        "A share of on-call after two months.",
      ),
      h2("What we look for"),
      ul(
        "Has run a Postgres-backed service in production and debugged it at 2 a.m.",
        "Writes clearly: our decisions happen in documents.",
        "TypeScript is a plus, not a requirement.",
      ),
      h2("Interview loop"),
      table(
        ["Step", "Who", "Length"],
        ["Intro call", "Ines", "30 min"],
        [
          "Take-home review (their code, not a puzzle)",
          "Daniel and Tom",
          "60 min",
        ],
        ["System design: reminders at 10× scale", "Daniel", "60 min"],
        ["Values and working together", "Maya", "45 min"],
      ),
      callout(
        "info",
        "Every candidate hears back within three working days of each step, yes or no.",
      ),
      h2("Budget and timing"),
      p(
        "Salary band agreed with finance. Offer out by the end of next month; start within two months after that.",
      ),
    ],
  },
  {
    title: "Accessibility audit of the booking flow",
    labels: ["Research", "Needs review"],
    revisions: [
      { name: "First draft", blocks: 4 },
      { name: "Ready for review", blocks: 7 },
    ],
    blocks: [
      p(
        "We tested the public booking page with a screen reader, keyboard only and 200% zoom, against ",
        a("WCAG 2.2 AA", LINKS.wcag),
        ". Clients book on their phones, often in a hurry, so the page has to work for everyone.",
      ),
      h2("Blocking issues"),
      ol(
        "The time slots are buttons without labels; a screen reader reads “button, button, button”.",
        "Focus is lost after choosing a day and jumps to the top of the page.",
        "Error messages in the form are shown in red only, with no text next to the field.",
      ),
      h2("Smaller issues"),
      ul(
        "Contrast of the grey helper text is 3.9:1; it needs 4.5:1.",
        "The close button of the service details dialog is 24 px; touch targets should be at least 44 px.",
      ),
      h2("Fix plan"),
      tasks(
        [true, "Label every slot with its time and staff member."],
        [false, "Move focus to the first free slot after a day is chosen."],
        [false, "Error text under each field, linked with aria-describedby."],
        [false, "New grey for helper text in the design tokens."],
      ),
      callout(
        "info",
        "We will re-test with the same three methods after the fixes and add the keyboard path to the end-to-end tests.",
      ),
      p(
        "Tested by Lena and Chloe. Full recording and notes are in the Design space.",
      ),
    ],
  },
  {
    title: "Plover changelog",
    labels: ["Release"],
    published: true,
    blocks: [
      p(
        "What is new in Plover, newest first. We ship small improvements every week; bigger features get their own announcement.",
      ),
      h2("Online payments"),
      p(
        "Clinics on Studio and Clinic plans can now ask for a deposit or full payment when a client books. Turn it on per service in ",
        b("Settings → Payments"),
        ".",
      ),
      h2("Phone numbers in the week view"),
      p(
        "Hover over an appointment in the week view to see the client's phone number, without opening it.",
      ),
      h2("Faster booking page"),
      p(
        "The public booking page now loads in under a second on a phone on 4G, about twice as fast as before.",
      ),
      h2("Fixes"),
      ul(
        "Reminders for appointments moved across midnight now go out on the right day.",
        "The monthly report no longer counts cancelled group classes as attended.",
        "Clinic logos with transparent backgrounds look right in dark mode emails.",
      ),
      hr(),
      p(
        "Questions? Read the ",
        a("help centre", LINKS.help),
        " or check the ",
        a("status page", LINKS.status),
        ".",
      ),
    ],
  },
  {
    title: "Help: setting up appointment reminders",
    labels: ["How-to"],
    published: true,
    blocks: [
      p(
        "Reminders cut no-shows by about a third. This guide shows how to turn them on, choose when they are sent and write a message your clients will read.",
      ),
      h2("Turn reminders on"),
      ol(
        ["Open ", b("Settings → Reminders"), "."],
        "Choose SMS, email or both.",
        "Pick when to send: a day before, two hours before, or both.",
        [
          "Press ",
          b("Save"),
          ". Reminders start with the next appointment that is due.",
        ],
      ),
      h2("Write a good message"),
      p(
        "Keep it short and say what to do if plans change. You can use placeholders that are filled in for each client:",
      ),
      code(
        "plaintext",
        "Hi {client_first_name}, see you {appointment_day} at {appointment_time} at {clinic_name}.\nNeed to change it? Reply C to cancel or open {reschedule_link}.",
      ),
      callout(
        "info",
        "Clients can reply C to an SMS reminder to cancel. The slot opens again right away, and anyone on the waitlist is told.",
      ),
      h2("Common questions"),
      h3("Why did a client not get a reminder?"),
      p(
        "Usually the phone number is missing its country code. Open the client and check that it starts with + and the country code.",
      ),
      h3("Can I send reminders in another language?"),
      p(
        "Yes. Each client has a language; write one message per language and Plover picks the right one.",
      ),
    ],
  },
];

// Written by hand, at random ranks among the first 150.
const HANDWRITTEN: SeedDocument[] = [
  {
    title: "Runbook: database failover",
    labels: ["How-to", "Incident"],
    blocks: [
      p(
        "Use this when the primary Postgres instance is down or unreachable for more than two minutes. Failover takes about five minutes and loses at most the last few seconds of writes.",
      ),
      callout(
        "warning",
        "Do not fail over because the database is slow. Slow is a query problem; failing over makes it worse for ten minutes.",
      ),
      h2("Check first"),
      code(
        "bash",
        "psql \"$DATABASE_URL\" -c 'select 1'\ncurl -s https://status.aws.amazon.com | grep -i rds",
      ),
      h2("Fail over"),
      ol(
        "Announce in #incidents that you are failing over.",
        "Promote the replica from the cloud console (Actions → Promote).",
        "Update DATABASE_URL in the secrets store and restart the API and the workers.",
        "Check the booking page and that reminders are being sent.",
      ),
      h2("Afterwards"),
      tasks(
        [false, "Create a new replica from the promoted instance."],
        [false, "Write the postmortem within two working days."],
      ),
    ],
  },
  {
    title: "Runbook: rotating API keys",
    labels: ["How-to"],
    blocks: [
      p(
        "We rotate the keys for the SMS provider, the email service and Stripe every six months, or at once if one may have leaked. Rotation needs no downtime.",
      ),
      h2("Steps"),
      ol(
        "Create a new key in the provider's dashboard. Keep the old one active.",
        "Add the new key to the secrets store under the same name with the suffix _NEXT.",
        "Deploy. The app tries the new key first and falls back to the old one.",
        "After an hour without fallbacks in the logs, revoke the old key and remove the suffix.",
      ),
      code(
        "bash",
        "fly secrets set SMS_API_KEY_NEXT=sk_live_new_key --app plover-api\nfly logs --app plover-api | grep 'api key fallback'",
      ),
      callout(
        "info",
        "If a key leaked, skip the hour of waiting: revoke the old key as soon as the deploy is done.",
      ),
    ],
  },
  {
    title: "Postmortem: booking page outage",
    labels: ["Incident"],
    blocks: [
      callout("warning", [
        b("Impact: "),
        "the public booking page returned errors for 34 minutes on a Monday morning. About 900 bookings failed; most clients retried later.",
      ]),
      h2("What happened"),
      p(
        "A new index on the appointments table was created without the concurrent option. It locked the table for writes while it was being built, and every booking timed out.",
      ),
      h2("Timeline"),
      table(
        ["Time", "Event"],
        ["08:31", "Migration with the new index starts"],
        ["08:33", "Error rate alert fires"],
        ["08:41", "On-call finds the lock in pg_stat_activity"],
        ["08:52", "Decision to wait rather than cancel the migration"],
        ["09:05", "Index finished; bookings recover"],
      ),
      h2("Action items"),
      tasks(
        [
          true,
          "Lint migrations: an index on a large table must be created concurrently.",
        ],
        [true, "Run migrations that touch large tables outside clinic hours."],
        [
          false,
          "Show a friendly retry message on the booking page instead of a generic error.",
        ],
      ),
    ],
  },
  {
    title: "🎉 Team offsite agenda",
    labels: ["Planning"],
    blocks: [
      p(
        "Two days in Kraków, everyone together for the first time since spring. The aim is to agree on the next two quarters and to spend time together that is not a video call.",
      ),
      h2("Day one"),
      table(
        ["Time", "Session"],
        ["10:00", "What we learned this half (Maya)"],
        [
          "11:30",
          "Customer stories: three clinics, three days in their life (Kenji)",
        ],
        ["14:00", "Roadmap workshop in small groups"],
        ["17:00", "Free time; dinner at 19:30"],
      ),
      h2("Day two"),
      table(
        ["Time", "Session"],
        ["10:00", "Roadmap: groups present, we decide"],
        ["12:00", "How we work: what to keep, what to drop"],
        ["15:00", "Walk and goodbye"],
      ),
      h2("Practical"),
      ul(
        "Hotel is booked for everyone; Ines has the list.",
        "Travel costs go through the usual expense form.",
        "Dietary needs to Ines by Friday.",
      ),
    ],
  },
  {
    title: "North-star metric and dashboards",
    labels: ["Planning", "Research"],
    blocks: [
      p(
        "Our north-star metric is the number of appointments kept: booked through Plover and attended. It grows when clinics get more bookings and when fewer clients fail to show up.",
      ),
      h2("Why not revenue or bookings"),
      ul(
        "Revenue follows clinics, not the value we create for them.",
        "Bookings count no-shows as success; kept appointments do not.",
      ),
      h2("Supporting metrics"),
      table(
        ["Metric", "Owner", "Where"],
        ["Kept appointments per week", "Maya", "Main dashboard"],
        ["No-show rate", "Maya", "Main dashboard"],
        ["Cancelled slots rebooked", "Priya", "Waitlist dashboard"],
        [
          "Active clinics (a booking in the last 7 days)",
          "Kenji",
          "Customer health",
        ],
      ),
      p(
        "All of them live on ",
        a("the main dashboard", LINKS.dashboard),
        " and are reviewed every Monday in the product sync.",
      ),
    ],
  },
  {
    title: "Competitive landscape",
    labels: ["Research"],
    blocks: [
      p(
        "A short map of who else sells booking software to small clinics, and where we win and lose. Updated every quarter by the product team.",
      ),
      table(
        ["Competitor", "Strength", "Weakness", "We win when"],
        [
          "Bookwell",
          "Big marketplace of clients",
          "Takes a fee per booking",
          "The clinic has its own clients",
        ],
        [
          "Clinicly",
          "Medical records built in",
          "Expensive, slow to set up",
          "The clinic wants to start this week",
        ],
        [
          "Calendo",
          "Very cheap",
          "No SMS, weak reminders",
          "No-shows hurt the clinic",
        ],
        [
          "Spreadsheets and paper",
          "Free and familiar",
          "Nothing is automatic",
          "The front desk is overwhelmed",
        ],
      ),
      h2("What we hear in lost deals"),
      ul(
        "No insurance billing (by far the most common).",
        "No mobile app for staff.",
        "“Our software already does reminders.”",
      ),
      callout(
        "info",
        "Paper is still our biggest competitor: about half of new clinics come from paper diaries.",
      ),
    ],
  },
  {
    title: "UI guidelines: buttons and forms",
    labels: ["How-to"],
    blocks: [
      p(
        "How buttons and forms look and behave across Plover. When in doubt, look at the booking page: it is the most used screen and follows these rules.",
      ),
      h2("Buttons"),
      ul(
        [
          b("One primary button per screen."),
          " It is the thing most people should do next.",
        ],
        [b("Verbs, not nouns."), " “Save changes”, not “Changes”."],
        [
          b("Destructive actions are red and ask once."),
          " “Delete client” opens a confirmation that names the client.",
        ],
      ),
      h2("Forms"),
      ul(
        "Labels above the field, never placeholder text instead of a label.",
        "Errors under the field, in words, after the person leaves the field.",
        "Phone fields accept spaces and dashes; we clean them up.",
      ),
      code(
        "css",
        ".button-primary {\n  background: var(--color-accent);\n  color: var(--color-on-accent);\n  min-height: 44px;\n  border-radius: 8px;\n}",
      ),
    ],
  },
  {
    title: "Brand voice and tone",
    labels: ["How-to"],
    blocks: [
      p(
        "Plover talks like a calm, friendly receptionist: clear, warm and never in a hurry. This page helps anyone writing for clinics or their clients sound the same.",
      ),
      h2("Principles"),
      ul(
        "Plain words. “Cancel” beats “terminate”, “book” beats “schedule an engagement”.",
        "Short sentences. A reminder is read in two seconds at a bus stop.",
        "We, not the system. “We sent a reminder”, not “A reminder was dispatched”.",
      ),
      h2("Examples"),
      table(
        ["Instead of", "Write"],
        [
          "Your appointment has been successfully booked.",
          "You're booked! See you Tuesday at 10:00.",
        ],
        [
          "An error occurred.",
          "That didn't work. Try again, or call the clinic.",
        ],
        [
          "Payment failed due to issuer decline.",
          "Your bank declined the card. Try another one.",
        ],
      ),
    ],
  },
  {
    title: "Customer health score",
    labels: ["Research"],
    blocks: [
      p(
        "The health score tells support which clinics may leave soon, so we can call them before they do. It is a number from 0 to 100, recalculated every night.",
      ),
      h2("Inputs"),
      table(
        ["Signal", "Weight"],
        ["Bookings this month compared with the last three", "40%"],
        ["Staff who logged in this week", "20%"],
        ["Reminders turned on", "15%"],
        ["Open support tickets older than 3 days", "15%"],
        ["Card payment failed this month", "10%"],
      ),
      h2("What we do"),
      ul(
        "Under 40: Kenji's team calls within a week.",
        "40 to 60: a check-in email with one tip that fits how they use Plover.",
        "Over 60: nothing; we leave happy clinics alone.",
      ),
      callout(
        "info",
        "The score predicted 7 of the 9 clinics that left last quarter. The two it missed had closed their business.",
      ),
    ],
  },
  {
    title: "Mobile app: offline mode spike",
    labels: ["Research", "Spec"],
    blocks: [
      p(
        "Tom spent a week on what offline mode in the staff app would take. Physiotherapists who visit clients at home often have no signal and still need today's list.",
      ),
      h2("Findings"),
      ul(
        "Reading today's and tomorrow's appointments offline is easy: we cache them on open.",
        "Editing offline is hard. Two people moving the same appointment needs conflict rules we do not have.",
        "The app size grows by about 2 MB with the local database.",
      ),
      h2("Recommendation"),
      p(
        "Ship read-only offline first. Show clearly that the list may be out of date and when it was last synced. Revisit editing when we have real usage data.",
      ),
      code(
        "typescript",
        "const lastSynced = await storage.get('appointments:syncedAt');\nbanner.show(`Offline — showing appointments from ${formatTime(lastSynced)}`);",
      ),
    ],
  },
  {
    title: "Data retention policy",
    labels: [],
    blocks: [
      p(
        "How long Plover keeps each kind of data, and what happens when a clinic leaves. Clinics ask for this in almost every security questionnaire.",
      ),
      table(
        ["Data", "Kept for", "Then"],
        [
          "Appointments and clients",
          "As long as the clinic is a customer",
          "Deleted 90 days after the account closes",
        ],
        ["Reminder message log", "13 months", "Deleted"],
        ["Payment records", "10 years", "Required by tax law"],
        ["Backups", "35 days", "Overwritten"],
        ["Application logs", "30 days", "Deleted; no client names in logs"],
      ),
      p(
        "A clinic can export all its data at any time from ",
        b("Settings → Export"),
        ", and ask for deletion earlier by writing to support.",
      ),
    ],
  },
  {
    title: "Code review guidelines",
    labels: ["How-to"],
    blocks: [
      p(
        "Code review is how we share knowledge, not a gate to get through. These are the habits that keep reviews fast and kind.",
      ),
      h2("For the author"),
      ul(
        "Keep pull requests small; split anything over 400 lines.",
        "Write in the description why the change is needed and how you tested it.",
        "Point the reviewer to the tricky part.",
      ),
      h2("For the reviewer"),
      ul(
        "Review within one working day.",
        [
          "Prefix optional comments with ",
          c("nit:"),
          " so the author knows they can skip them.",
        ],
        "Approve when it is good enough, not when it is how you would have written it.",
      ),
      code(
        "markdown",
        "## Why\nClinics in Brazil see reminders an hour late.\n\n## What\nUse the clinic's time zone, not the server's.\n\n## Tested\nUnit test for DST change in São Paulo; checked on staging.",
      ),
    ],
  },
  {
    title: "On-call handbook",
    labels: ["How-to"],
    blocks: [
      p(
        "On-call is one week at a time, Monday to Monday, with a second person as backup. You are paid for the week whether or not anything happens.",
      ),
      h2("When you are paged"),
      ol(
        "Acknowledge within 15 minutes.",
        "Open an incident channel if clinics are affected.",
        "Fix, or stop the bleeding and fix in the morning.",
        "Write a short note in the channel when it is over.",
      ),
      h2("What pages you"),
      table(
        ["Alert", "Why it matters"],
        ["Booking page error rate over 2%", "Clients cannot book"],
        ["Reminders queue older than 10 minutes", "Reminders arrive late"],
        ["Payment failures over 5% in an hour", "Clinics lose money"],
      ),
      callout(
        "info",
        "If you are not sure whether something is an incident, treat it as one. Nobody has ever been told off for a false alarm.",
      ),
    ],
  },
  {
    title: "Survey results: reminder preferences",
    labels: ["Research"],
    blocks: [
      p(
        "We asked clients of 40 clinics how they want to be reminded. 1,284 people answered the two-question survey sent after their appointment.",
      ),
      table(
        ["Preference", "Share"],
        ["SMS a day before", "46%"],
        ["SMS two hours before", "21%"],
        ["Email a day before", "18%"],
        ["Both SMS and email", "11%"],
        ["No reminders", "4%"],
      ),
      h2("What it means"),
      ul(
        "The default of one SMS a day before is right for most people.",
        "Two hours before matters for clients under 30; we can offer it as a second reminder.",
        "Hardly anyone wants no reminders, so the opt-out can stay in the settings.",
      ),
    ],
  },
  {
    title: "🚀 Launch checklist: online payments",
    labels: ["Release"],
    blocks: [
      p(
        "The checklist we go through on launch morning. Tick items off as they are done; anything unticked at 09:00 delays the launch.",
      ),
      tasks(
        [
          true,
          "Feature flag ready for all clinics on Studio and Clinic plans.",
        ],
        [true, "Stripe live keys in production, test payment of €1 refunded."],
        [true, "Error and payment-failure alerts pointed at the on-call."],
        [false, "Help article published and linked from the settings page."],
        [false, "Launch email scheduled for 10:00."],
        [false, "Status page note prepared, in case we need it."],
      ),
      callout(
        "warning",
        "Rollback is the feature flag, not a deploy. Turning it off keeps payments already taken.",
      ),
    ],
  },
  {
    title: "Retro: online payments launch",
    labels: ["Meeting notes"],
    blocks: [
      p(
        "Ten days after launch. 112 clinics have payments on, 1.1% of payments failed, and two clinics asked us to turn it off again.",
      ),
      h2("What went well"),
      ul(
        "The pilot caught the 3-D Secure bug before anyone else saw it.",
        "Support had answers ready; the median first reply on launch day was 18 minutes.",
      ),
      h2("What we would change"),
      ul(
        "The email went out before the help article was live. Ten clinics found a broken link.",
        "We had no dashboard for payouts; clinics asked when their money arrives and we had to check by hand.",
      ),
      h2("Actions"),
      tasks(
        [
          false,
          "Payouts view for clinics, with the expected date of each payout.",
        ],
        [
          true,
          "Launch checklist: the help article goes live before any email.",
        ],
      ),
    ],
  },
  {
    title: null,
    labels: [],
    blocks: [
      p(
        "Things to sort out before the holidays: renew the office lease with the landlord, collect laptops from the two people leaving, and order the new monitors.",
      ),
      ul(
        "Lease: the landlord wants an answer by the 20th.",
        "Monitors: three 27-inch, the same model as last time.",
        "Ask Ines about the end-of-year dinner budget.",
      ),
    ],
  },
  {
    title: "Reading list",
    labels: [],
    blocks: [
      p(
        "Books and articles people on the team found useful. Add yours with one line on why it is worth the time.",
      ),
      ul(
        [
          b("Shape Up"),
          " — how Basecamp plans work in six-week cycles. Where our appetite idea came from.",
        ],
        [
          b("The Mom Test"),
          " — how to talk to customers without fishing for compliments.",
        ],
        [
          b("Designing Data-Intensive Applications"),
          " — the chapter on transactions explains our reminder bug.",
        ],
        [b("Don't Make Me Think"), " — short and still right about forms."],
      ),
    ],
  },
  {
    title: "Ideas backlog",
    labels: ["Planning"],
    blocks: [
      p(
        "Ideas we like but have not planned. Anyone can add one; we look at the list once a month and move the best into discovery.",
      ),
      table(
        ["Idea", "Who asked", "Votes"],
        ["Rebook from the reminder SMS", "Clinics, many", "14"],
        ["Gift cards", "Massage studios", "9"],
        ["Apple Wallet pass for appointments", "Clients", "6"],
        ["Two-way chat with clients", "Dental practices", "5"],
        ["Staff rota planning", "Larger clinics", "4"],
      ),
      p(
        "Rejected ideas move to the bottom with the reason, so we do not discuss them again every month.",
      ),
      ul([
        del("Insurance billing"),
        " — too big for the team we have; see the roadmap.",
      ]),
    ],
  },
  {
    title: "Interview loop: what we assess",
    labels: ["How-to"],
    blocks: [
      p(
        "Every interview has one owner and assesses one thing. Interviewers write their notes before they talk to each other, so nobody is swayed by the first opinion.",
      ),
      table(
        ["Interview", "We assess", "We do not assess"],
        ["Intro call", "Motivation, logistics", "Technical skill"],
        ["Code review", "Reading code, kindness in feedback", "Speed"],
        ["System design", "Trade-offs, clarity", "Knowing our stack"],
        ["Working together", "Writing, ownership", "Culture fit as sameness"],
      ),
      callout(
        "info",
        "Decision within two working days after the last interview, by the hiring manager, with the notes of everyone.",
      ),
    ],
  },
  {
    title: "Webhooks API: developer guide",
    labels: ["How-to"],
    blocks: [
      p(
        "Plover sends a webhook when an appointment is booked, moved or cancelled, so clinics can update their own systems. The full reference is in ",
        a("the developer docs", LINKS.api),
        ".",
      ),
      h2("Payload"),
      code(
        "json",
        JSON.stringify(
          {
            event: "appointment.booked",
            id: "evt_01HZX3",
            createdAt: "2026-03-09T09:12:44Z",
            data: {
              appointmentId: "apt_8812",
              startsAt: "2026-03-12T14:00:00+01:00",
              service: "Physiotherapy, 45 min",
            },
          },
          null,
          2,
        ),
      ),
      h2("Verifying the signature"),
      p(
        "Every request carries ",
        c("Plover-Signature"),
        ", an HMAC-SHA256 of the body with your webhook secret.",
      ),
      code(
        "javascript",
        "const expected = crypto\n  .createHmac('sha256', process.env.PLOVER_WEBHOOK_SECRET)\n  .update(rawBody)\n  .digest('hex');\n\nif (!crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(signature))) {\n  return res.status(401).end();\n}",
      ),
      h2("Retries"),
      p(
        "We retry a failed delivery six times over 24 hours. Answer with 2xx quickly and do the work later; a slow answer counts as a failure.",
      ),
    ],
  },
  {
    title:
      "Security review: what patient data may appear in SMS and email reminders, and what must never leave the clinic",
    labels: ["Needs review"],
    blocks: [
      p(
        "Reminders travel over channels we do not control: SMS can be read on a locked phone screen, and emails get forwarded. This review sets what a reminder may contain.",
      ),
      h2("Allowed"),
      ul(
        "The clinic's name, the date and time, and the practitioner's first name.",
        "A link to manage the appointment, valid for that appointment only.",
      ),
      h2("Never"),
      ul(
        "The reason for the visit or the service name when the clinic marks it as sensitive.",
        "Notes, diagnoses or anything typed in the intake form.",
      ),
      callout(
        "warning",
        "Clinics can write their own reminder text. We check templates for intake-form placeholders and refuse to save them.",
      ),
      p(
        "Reviewed with ",
        mark("our data protection adviser"),
        "; follow-ups are in the Engineering space.",
      ),
    ],
  },
  {
    title: "Personal goals for this half",
    labels: [],
    blocks: [
      p(
        "Three things I want to get better at by the end of the half, with how I will know.",
      ),
      ol(
        "Write fewer, better specs: every spec reviewed in one round.",
        "Talk to two customers a week, every week, and share one quote in the product sync.",
        "Hand over the release process so it does not depend on me.",
      ),
      p(em("Check in with Maya at the end of every month.")),
    ],
  },
  {
    title: "Notes from the clinic visit in Lviv",
    labels: ["Research"],
    blocks: [
      p(
        "Half a day at a pediatric clinic with 22 staff, watching the front desk and two doctors use Plover. Written up the same evening.",
      ),
      h2("Observations"),
      ul(
        "Parents book for several children at once; they create one appointment per child and type the same phone number each time.",
        "The front desk keeps a paper list of families who want the first free slot, the waitlist idea in its raw form.",
        "Doctors never open Plover themselves; they read a printed list each morning.",
      ),
      quote("We love the reminders. Mothers forget, the reminder does not."),
      h2("Ideas"),
      ul(
        "Family accounts: one contact, several patients.",
        "A printable day list that looks good on paper.",
      ),
    ],
  },
];

// ---------------------------------------------------------------- templates

const FEATURES = [
  "recurring appointments",
  "group classes",
  "two-way SMS confirmations",
  "no-show fees",
  "gift cards",
  "staff schedules",
  "room booking",
  "intake forms",
  "client notes",
  "multi-location support",
  "the booking widget",
  "the reporting dashboard",
  "packages and memberships",
  "deposits for new clients",
  "Apple Wallet passes",
  "time-zone handling",
  "holiday closures",
  "availability rules",
  "family accounts",
  "client self-rescheduling",
  "the staff mobile app",
  "email reminder templates",
  "the clinic onboarding wizard",
  "data export",
] as const;

const CLINICS = [
  ["Riverside Physio", "Manchester"],
  ["Studio Kalm", "Amsterdam"],
  ["Bright Smile Dental", "Dublin"],
  ["Zdrowie Plus", "Wrocław"],
  ["Northside Massage", "Glasgow"],
  ["Little Steps Pediatrics", "Lviv"],
  ["Ocean Yoga", "Lisbon"],
  ["Mindful Therapy Rooms", "Bristol"],
  ["Klinika Sonce", "Ljubljana"],
  ["Core Pilates", "Vienna"],
  ["Harbour Osteopathy", "Cork"],
  ["Sunrise Dermatology", "Valencia"],
  ["Forma Sports Clinic", "Milan"],
  ["The Foot Practice", "Leeds"],
  ["Bloom Fertility", "Copenhagen"],
  ["Tatra Physio", "Zakopane"],
  ["Green Leaf Acupuncture", "Brighton"],
  ["Nordic Hearing", "Oslo"],
  ["Vita Nutrition", "Prague"],
  ["City Eye Care", "Edinburgh"],
  ["Balance Chiropractic", "Hamburg"],
  ["Kids Speech Studio", "Kraków"],
  ["Pure Skin Studio", "Barcelona"],
  ["Hill Street Vets", "Bath"],
  ["Calma Psychology", "Madrid"],
  ["Motion Rehab", "Rotterdam"],
  ["Lumen Dental", "Tallinn"],
  ["Stretch Lab Kyiv", "Kyiv"],
] as const;

type Incident = {
  cause: string;
  impact: string;
  title: string;
};

const INCIDENTS: readonly Incident[] = [
  {
    title: "delayed email reminders",
    impact:
      "Email reminders arrived up to three hours late for about 1,800 clients.",
    cause:
      "The email provider throttled us after a burst of newsletter sends from one clinic used up our hourly quota.",
  },
  {
    title: "wrong time zone after the DST change",
    impact:
      "Reminders for clinics in Brazil showed times one hour off for a day.",
    cause:
      "We cached the time-zone rules at deploy time and missed the change published a week earlier.",
  },
  {
    title: "payouts delayed by a day",
    impact: "Clinics received their card payments one day later than promised.",
    cause:
      "A bank holiday in Ireland was not in the payout calendar we use to plan transfers.",
  },
  {
    title: "login emails not arriving",
    impact:
      "Staff at 23 clinics could not sign in with a magic link for 50 minutes.",
    cause:
      "A DNS change removed the DKIM record, and mail providers started rejecting our emails.",
  },
  {
    title: "reports showing empty months",
    impact:
      "The monthly report showed zero bookings for some clinics for most of a day.",
    cause:
      "A query timeout on the report was caught and returned as an empty result instead of an error.",
  },
  {
    title: "slow booking page in Spain",
    impact:
      "The booking page took over eight seconds to load for clients in Spain.",
    cause:
      "A CDN edge location served pages without cache after a configuration change.",
  },
  {
    title: "double bookings for group classes",
    impact: "Eleven classes were booked over their capacity.",
    cause:
      "Two bookings for the last place committed at the same time; the capacity check ran outside the transaction.",
  },
  {
    title: "search index out of date",
    impact: "New clients did not appear in search for up to six hours.",
    cause:
      "The indexing job crashed on a client name with an emoji and stopped processing the queue.",
  },
  {
    title: "calendar sync stopped for Outlook users",
    impact:
      "Changes in Outlook calendars were not reflected in Plover for a day.",
    cause:
      "Microsoft rotated the signing certificate for change notifications and we pinned the old one.",
  },
  {
    title: "SMS sent to old phone numbers",
    impact:
      "About 300 reminders went to phone numbers clients had already changed.",
    cause:
      "The import from the old system kept a second phone field that reminders still read.",
  },
  {
    title: "staff app crash on Android 15",
    impact:
      "The staff app crashed on start for about a fifth of Android users.",
    cause:
      "A permission prompt for notifications was requested before the activity was ready.",
  },
  {
    title: "invoice PDFs with the wrong VAT rate",
    impact:
      "Invoices for clinics in Poland showed 21% instead of 23% VAT for two days.",
    cause:
      "A fallback rate for unknown countries was used when the country field was in lower case.",
  },
];

const RESEARCH_TOPICS = [
  "why clinics churn in the first month",
  "how practitioners plan their week",
  "booking from Instagram",
  "what clients expect after a cancellation",
  "paper diaries and why they last",
  "clinics with more than one location",
  "how people read SMS reminders",
  "deposits and how clients feel about them",
  "front desks during flu season",
  "home-visit practitioners",
  "the first five minutes of a trial",
  "what makes a clinic recommend us",
  "group classes and waitlists",
  "older clients and online booking",
] as const;

type RunbookTask = { command: string; steps: string[]; title: string };

const RUNBOOK_TASKS: readonly RunbookTask[] = [
  {
    title: "restoring a deleted clinic",
    steps: [
      "Find the clinic's id in the audit log.",
      "Restore it from the soft-delete table within 30 days.",
      "Tell the clinic owner and support that it is back.",
    ],
    command: "pnpm script restore-clinic --id <clinic-id> --dry-run",
  },
  {
    title: "re-sending failed reminders",
    steps: [
      "List the failed reminders of the last 24 hours.",
      "Check that the appointments have not started yet.",
      "Re-send only those; the idempotency key prevents duplicates.",
    ],
    command: "pnpm script resend-reminders --since 24h --only-failed",
  },
  {
    title: "moving a clinic to another region",
    steps: [
      "Agree a quiet hour with the clinic.",
      "Export, import into the new region, verify the counts.",
      "Switch the clinic's routing and keep the old copy for a week.",
    ],
    command: "pnpm script move-clinic --id <clinic-id> --to eu-west",
  },
  {
    title: "scaling the reminder workers",
    steps: [
      "Check the age of the oldest job in the queue.",
      "Add workers two at a time; watch database connections.",
      "Scale back down after the queue is empty for an hour.",
    ],
    command: "fly scale count worker=6 --app plover-api",
  },
  {
    title: "clearing a stuck payout",
    steps: [
      "Find the payout in the payments dashboard.",
      "Check the clinic's bank details are verified.",
      "Retry once; if it fails again, contact the payment provider.",
    ],
    command: "pnpm script retry-payout --payout <payout-id>",
  },
  {
    title: "rebuilding the search index",
    steps: [
      "Start the rebuild into a new index; the old one keeps serving.",
      "Compare document counts.",
      "Switch the alias and delete the old index.",
    ],
    command: "pnpm script search-reindex --target clients_v2",
  },
  {
    title: "rolling back a deploy",
    steps: [
      "Find the last good release in the deploy history.",
      "Roll back with one command; migrations stay.",
      "Announce in #deploys and open a ticket for the fix.",
    ],
    command:
      "fly releases --app plover-api\nfly deploy --image <last-good-image>",
  },
  {
    title: "giving support access to a clinic",
    steps: [
      "The clinic owner approves access from their settings.",
      "Support signs in through the impersonation screen; every action is logged.",
      "Access ends after 24 hours on its own.",
    ],
    command: "pnpm script support-access --clinic <clinic-id> --hours 24",
  },
  {
    title: "renewing TLS certificates by hand",
    steps: [
      "Check which certificate expires and where it is used.",
      "Request a new certificate and add it next to the old one.",
      "Remove the old certificate after traffic moves.",
    ],
    command: "fly certs show booking.plover.example.com --app plover-web",
  },
  {
    title: "investigating a slow query",
    steps: [
      "Find the query in pg_stat_statements by total time.",
      "Run EXPLAIN ANALYZE on a copy, not on production.",
      "Add the index concurrently, outside clinic hours.",
    ],
    command:
      "select query, calls, mean_exec_time\nfrom pg_stat_statements\norder by total_exec_time desc\nlimit 10;",
  },
];

const COMPETITORS = [
  "Bookwell",
  "Clinicly",
  "Calendo",
  "SlotSmart",
  "CareDesk",
  "Appointly",
  "Visitra",
  "Medibook",
] as const;

const INTERVIEW_ROLES = [
  "backend engineer",
  "product designer",
  "support specialist",
  "QA engineer",
  "frontend engineer",
] as const;

const UPDATE_LINES: readonly ((feature: string, person: string) => string)[] = [
  (feature, person) =>
    `${person}: ${feature} is in QA; two edge cases around time zones are still open.`,
  (feature, person) =>
    `${person} finished the first round of interviews about ${feature}; the notes are in Research.`,
  (feature) =>
    `The pilot of ${feature} is live at five clinics, and nobody has reported a problem yet.`,
  (feature, person) =>
    `${person} is blocked on ${feature} until the design review on Thursday.`,
  (feature) =>
    `Support saw fewer questions about ${feature} after the new help article went out.`,
  (feature, person) =>
    `${person} shared a prototype of ${feature}; feedback is welcome in the design channel.`,
  (feature) =>
    `We moved ${feature} to next sprint to make room for the payment fixes.`,
  (feature, person) =>
    `${person} found that ${feature} is used by a third of the larger clinics, more than we thought.`,
];

const DECISION_LINES: readonly ((feature: string) => string)[] = [
  (feature) =>
    `We will ship ${feature} behind a flag and turn it on clinic by clinic.`,
  (feature) => `${capitalize(feature)} stays out of the Solo plan for now.`,
  (feature) =>
    `We will not build ${feature} for the staff app until the web version is stable.`,
  (feature) =>
    `The help article for ${feature} is written before the release, not after.`,
  (feature) =>
    `${capitalize(feature)} gets a short survey after two weeks of use.`,
];

const ACTION_LINES: readonly ((feature: string, person: string) => string)[] = [
  (feature, person) =>
    `${person} to write up the open questions on ${feature}.`,
  (feature, person) =>
    `${person} to book three customer calls about ${feature}.`,
  (_feature, person) => `${person} to share the dashboard link in the channel.`,
  (feature, person) =>
    `${person} to check the support tickets that mention ${feature}.`,
  (_feature, person) => `${person} to move the retro to Friday.`,
  (feature, person) => `${person} to update the roadmap page with ${feature}.`,
];

const CUSTOMER_LINES = [
  "They book most appointments by phone and would like clients to do it online instead.",
  "Reminders are the reason they chose us; no-shows were down within a month.",
  "They want to take a deposit from new clients but not from regulars.",
  "Their biggest pain is the week before holidays, when everybody wants the same days.",
  "They use two calendars today and keep forgetting which one is right.",
  "The owner checks the monthly report and wants to see it by practitioner.",
  "They asked whether clients can book for a family member.",
  "Staff would like the app on their phones, mostly to see tomorrow's list.",
  "They tried a competitor last year and left because of the booking fee.",
  "Card payments matter less to them than a reliable reminder.",
] as const;

const CUSTOMER_QUOTES = [
  "Honestly, the reminders alone pay for it.",
  "I just want to see tomorrow without opening my laptop.",
  "If a client cancels, I want someone else in that slot within the hour.",
  "The booking page is the first thing my clients see. It has to look like us.",
  "I do not have time to learn software. It has to be obvious.",
  "We lose a morning every month reconciling payments.",
] as const;

const RETRO_GOOD = [
  "Pairing on the tricky migration saved us at least two days.",
  "Support joined the planning and caught a missing case early.",
  "We shipped every item we committed to, for the first time in a while.",
  "The new end-to-end test caught a regression before the release.",
  "Short daily check-ins instead of a long standup worked well.",
  "The design was final before development started.",
] as const;

const RETRO_IMPROVE = [
  "Too many items were started and too few finished.",
  "Reviews waited more than a day; two pull requests went stale.",
  "The staging database was out of date, so testing took longer.",
  "We underestimated the copy work for the emails.",
  "On-call interruptions were not counted in the plan.",
  "Nobody owned the release notes until the last day.",
] as const;

const capitalize = (value: string): string =>
  `${value.charAt(0).toUpperCase()}${value.slice(1)}`;

const DAY = 86_400_000;

const dayLabel = (date: Date): string =>
  date.toLocaleDateString("en-US", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });

const monthLabel = (date: Date): string =>
  date.toLocaleDateString("en-US", { month: "long", year: "numeric" });

const mondayOf = (date: Date): Date => {
  const monday = new Date(date);
  monday.setHours(0, 0, 0, 0);
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));

  return monday;
};

// Two-week sprints counted from a Monday; the team was at sprint 1 then.
const SPRINT_EPOCH = new Date(2024, 0, 1).getTime();

const sprintOf = (date: Date): number =>
  Math.floor((date.getTime() - SPRINT_EPOCH) / (14 * DAY)) + 1;

const sprintStart = (sprint: number): Date =>
  new Date(SPRINT_EPOCH + (sprint - 1) * 14 * DAY);

// One minor release a month since January 2024 (2.0).
const releaseOf = (date: Date): string =>
  `2.${(date.getFullYear() - 2024) * 12 + date.getMonth()}`;

// The first day of the date's month: the day a monthly document is about.
const monthStart = (date: Date): Date =>
  new Date(date.getFullYear(), date.getMonth(), 1);

type Drafted = Omit<SeedDocument, "labels"> & {
  // The day the text is about (a meeting, a week): the document was
  // created on it, if that is not after its last edit.
  day?: Date;
  labels: SeedLabelName[];
  place?: SeedPlace;
};

type TemplateContext = {
  date: Date;
  // Each pool item is used once: an id taken from it is not offered again.
  take: <T>(pool: readonly T[], key: (value: T) => string) => T | null;
  tools: Tools;
};

type Template = (context: TemplateContext) => Drafted | null;

const placeSometimes = (
  tools: Tools,
  place: SeedPlace,
): { place?: SeedPlace } => (tools.chance(0.35) ? { place } : {});

const TEMPLATES: Record<string, Template> = {
  weeklySync: ({ date, tools }) => {
    const day = mondayOf(date);
    const people = tools.sample(TEAM, tools.between(4, 6));
    const features = tools.sample(FEATURES, 3);
    const [first, second, third] = features as [string, string, string];

    return {
      title: `Weekly product sync — ${dayLabel(day)}`,
      day,
      labels: ["Meeting notes"],
      ...placeSometimes(tools, { space: "product" }),
      blocks: [
        p(
          `Attendees: ${people.join(", ")}. We went through the updates, made two decisions and agreed who does what before next Monday.`,
        ),
        h2("Updates"),
        ul(
          tools.pick(UPDATE_LINES)(first, tools.pick(people)),
          tools.pick(UPDATE_LINES)(second, tools.pick(people)),
          tools.pick(UPDATE_LINES)(third, tools.pick(people)),
        ),
        h2("Decisions"),
        ul(
          tools.pick(DECISION_LINES)(first),
          tools.pick(DECISION_LINES)(second),
        ),
        h2("Action items"),
        tasks(
          [false, tools.pick(ACTION_LINES)(first, tools.pick(people))],
          [
            tools.chance(0.5),
            tools.pick(ACTION_LINES)(second, tools.pick(people)),
          ],
          [false, tools.pick(ACTION_LINES)(third, tools.pick(people))],
        ),
      ],
    };
  },

  weeklyReport: ({ date, tools }) => {
    const day = mondayOf(date);
    const [shipped, building, blocked] = tools.sample(FEATURES, 3) as [
      string,
      string,
      string,
    ];
    const deploys = tools.between(9, 31);
    const latency = tools.between(180, 420);

    return {
      title: `Engineering weekly report — week of ${dayLabel(day)}`,
      day,
      labels: [],
      ...placeSometimes(tools, { space: "engineering" }),
      blocks: [
        p(
          `A quiet week on the platform and a busy one on features. We deployed ${deploys} times and had no incident that reached clinics.`,
        ),
        h2("Shipped"),
        ul(
          `${capitalize(shipped)}, now on for every clinic.`,
          "Smaller fixes to the booking page and the reports.",
        ),
        h2("In progress"),
        ul(
          `${capitalize(building)}: backend done, the screens are in review.`,
          `${capitalize(blocked)}: waiting for the design review.`,
        ),
        h2("Numbers"),
        table(
          ["Metric", "This week", "Last week"],
          ["Deploys", String(deploys), String(tools.between(9, 31))],
          ["p95 API latency", `${latency} ms`, `${tools.between(180, 420)} ms`],
          [
            "Error rate",
            `${tools.between(1, 9) / 100}%`,
            `${tools.between(1, 9) / 100}%`,
          ],
          [
            "Open bugs",
            String(tools.between(12, 40)),
            String(tools.between(12, 40)),
          ],
        ),
        ...(latency > 350
          ? [
              callout(
                "warning",
                "Latency is up because of the report queries. Daniel is looking at an index.",
              ),
            ]
          : []),
      ],
    };
  },

  supportDigest: ({ date, tools }) => {
    const day = mondayOf(date);
    const total = tools.between(120, 340);
    const [first, second] = tools.sample(FEATURES, 2) as [string, string];

    return {
      title: `Support digest — week of ${dayLabel(day)}`,
      day,
      labels: [],
      ...placeSometimes(tools, { space: "success" }),
      blocks: [
        p(
          `We answered ${total} conversations this week, with a median first reply of ${tools.between(12, 55)} minutes. Here is what clinics asked about most.`,
        ),
        table(
          ["Topic", "Conversations", "Trend"],
          [
            "Reminders",
            String(tools.between(20, 70)),
            tools.pick(["up", "down", "flat"]),
          ],
          [
            "Payments and payouts",
            String(tools.between(15, 60)),
            tools.pick(["up", "down", "flat"]),
          ],
          [
            capitalize(first),
            String(tools.between(5, 30)),
            tools.pick(["up", "down", "flat"]),
          ],
          [
            "Account and billing",
            String(tools.between(10, 40)),
            tools.pick(["up", "down", "flat"]),
          ],
        ),
        h2("Themes"),
        ul(
          `Several clinics asked how ${second} works with recurring appointments.`,
          tools.pick(CUSTOMER_LINES),
        ),
        quote(tools.pick(CUSTOMER_QUOTES)),
      ],
    };
  },

  bugTriage: ({ date, tools }) => {
    const day = new Date(date);
    day.setHours(0, 0, 0, 0);
    const [first, second, third] = tools.sample(FEATURES, 3) as [
      string,
      string,
      string,
    ];

    return {
      title: `Bug triage — ${dayLabel(day)}`,
      day,
      labels: ["Meeting notes"],
      blocks: [
        p(
          "We went through the new bugs since the last triage, set a severity for each and found an owner for everything that affects clinics this week.",
        ),
        table(
          ["Bug", "Severity", "Owner", "Decision"],
          [
            `${capitalize(first)}: wrong count after an edit`,
            "High",
            tools.pick(TEAM),
            "Fix this sprint",
          ],
          [
            `${capitalize(second)}: layout breaks on small phones`,
            "Medium",
            tools.pick(TEAM),
            "Next sprint",
          ],
          [
            `${capitalize(third)}: typo in the email`,
            "Low",
            tools.pick(TEAM),
            "Fix with the next copy change",
          ],
        ),
        p(
          `Open bugs after triage: ${tools.between(14, 38)}. Oleksandra will re-test the high one on staging.`,
        ),
      ],
    };
  },

  oneOnOne: ({ date, tools }) => {
    const day = new Date(date);
    day.setHours(0, 0, 0, 0);
    const person = tools.pick(FAKE_PEOPLE).firstName;
    const feature = tools.pick(FEATURES);

    return {
      title: `1:1 with ${person} — ${dayLabel(day)}`,
      day,
      labels: [],
      blocks: [
        p(
          `Thirty minutes with ${person}. We talked about ${feature}, the workload this sprint and what ${person} wants to learn next.`,
        ),
        h2("Topics"),
        ul(
          `How ${feature} is going and what is in the way.`,
          "Feedback on the last review.",
          tools.pick([
            "Time off in the summer.",
            "Taking over the release notes.",
            "A conference talk proposal.",
            "Mentoring the new joiner.",
          ]),
        ),
        h2("Follow-ups"),
        tasks(
          [false, `Share the notes on ${feature} with Maya.`],
          [tools.chance(0.5), "Book the next 1:1 in two weeks."],
        ),
      ],
    };
  },

  sprintRetro: ({ date, take, tools }) => {
    const sprint = sprintOf(date) - 1;

    if (take([sprint], (value) => `retro:${value}`) === null) return null;

    return {
      title: `Sprint ${sprint} retro`,
      day: new Date(sprintStart(sprint + 1).getTime() - 3 * DAY),
      labels: ["Meeting notes"],
      ...placeSometimes(tools, { space: "engineering" }),
      blocks: [
        p(
          `Retro for sprint ${sprint}. ${tools.between(6, 9)} people, 45 minutes, the usual format: what went well, what to improve, and at most three actions.`,
        ),
        h2("What went well"),
        ul(...tools.sample(RETRO_GOOD, 3)),
        h2("What to improve"),
        ul(...tools.sample(RETRO_IMPROVE, 2)),
        h2("Actions"),
        tasks(
          [false, `${tools.pick(TEAM)} to try a review rota next sprint.`],
          [
            false,
            `${tools.pick(TEAM)} to refresh the staging data every Monday.`,
          ],
        ),
      ],
    };
  },

  sprintPlanning: ({ date, take, tools }) => {
    const sprint = sprintOf(date);

    if (take([sprint], (value) => `planning:${value}`) === null) return null;

    const items = tools.sample(FEATURES, 4);

    return {
      title: `Sprint ${sprint} planning`,
      day: sprintStart(sprint),
      labels: ["Planning"],
      blocks: [
        p(
          `Goal of sprint ${sprint}: finish ${items[0] ?? "the open work"} and get the payments fixes out. Everything else is a stretch.`,
        ),
        table(
          ["Item", "Owner", "Estimate"],
          ...items.map((item) => [
            capitalize(item),
            tools.pick(TEAM),
            `${tools.between(1, 5)} days`,
          ]),
        ),
        callout(
          "info",
          `Capacity is ${tools.between(28, 42)} days after holidays and on-call.`,
        ),
      ],
    };
  },

  releaseNotes: ({ date, take, tools }) => {
    const version = releaseOf(date);

    if (take([version], (value) => `release:${value}`) === null) return null;

    const [added, improved] = tools.sample(FEATURES, 2) as [string, string];

    return {
      title: `Release notes — ${version}`,
      day: monthStart(date),
      labels: ["Release"],
      ...placeSometimes(tools, { space: "marketing" }),
      blocks: [
        p(
          `Plover ${version} is out for every clinic. The main change is ${added}; the rest is smaller improvements and fixes.`,
        ),
        h2("New"),
        ul(
          `${capitalize(added)}, turned on in the settings.`,
          tools.pick([
            "A printable day list for the front desk.",
            "Client language picked automatically for reminders.",
            "Export of the monthly report to a spreadsheet.",
          ]),
        ),
        h2("Improved"),
        ul(
          `${capitalize(improved)} is faster and easier to find.`,
          "Clearer error messages on the booking page.",
        ),
        h2("Fixed"),
        ul(
          tools.pick([
            "Reminders for appointments moved across midnight now go out on the right day.",
            "The week view no longer jumps when an appointment is saved.",
            "Phone numbers with spaces are accepted everywhere.",
          ]),
        ),
      ],
    };
  },

  metricsReview: ({ date, take, tools }) => {
    const month = monthLabel(date);

    if (take([month], (value) => `metrics:${value}`) === null) return null;

    const kept = tools.between(38_000, 61_000);

    return {
      title: `Metrics review — ${month}`,
      day: monthStart(date),
      labels: ["Planning"],
      ...placeSometimes(tools, { space: "product", folder: "Roadmap" }),
      blocks: [
        p(
          `Kept appointments reached ${kept.toLocaleString("en-US")} this month. The no-show rate moved ${tools.pick(["down", "slightly down", "sideways"])}, and payments are now on at more clinics.`,
        ),
        table(
          ["Metric", "This month", "Change"],
          [
            "Kept appointments",
            kept.toLocaleString("en-US"),
            `+${tools.between(1, 9)}%`,
          ],
          [
            "No-show rate",
            `${tools.between(60, 95) / 10}%`,
            `−${tools.between(1, 6) / 10} pt`,
          ],
          [
            "Active clinics",
            String(tools.between(310, 460)),
            `+${tools.between(3, 18)}`,
          ],
          [
            "Clinics with payments on",
            String(tools.between(40, 140)),
            `+${tools.between(2, 20)}`,
          ],
        ),
        p(
          "Next month we watch the waitlist pilot and the effect of the new reminder timing.",
        ),
      ],
    };
  },

  postmortem: ({ take, tools }) => {
    const incident = take(INCIDENTS, ({ title }) => `incident:${title}`);

    if (incident === null) return null;

    return {
      title: `Postmortem: ${incident.title}`,
      labels: ["Incident"],
      ...placeSometimes(tools, {
        space: "engineering",
        folder: "Postmortems",
      }),
      blocks: [
        callout("warning", [b("Impact: "), incident.impact]),
        h2("Root cause"),
        p(incident.cause),
        h2("Timeline"),
        table(
          ["Time", "Event"],
          [
            `0${tools.between(6, 9)}:${tools.between(10, 59)}`,
            "First alert or support ticket",
          ],
          [`1${tools.between(0, 1)}:${tools.between(10, 59)}`, "Cause found"],
          [
            `1${tools.between(2, 5)}:${tools.between(10, 59)}`,
            "Fix deployed and checked",
          ],
        ),
        h2("Action items"),
        tasks(
          [true, "Fix the immediate cause and add a test for it."],
          [false, "Add an alert that would have caught this an hour earlier."],
          [
            false,
            "Tell the affected clinics what happened and what we changed.",
          ],
        ),
      ],
    };
  },

  customerCall: ({ take, tools }) => {
    const clinic = take(CLINICS, ([name]) => `clinic:${name}`);

    if (clinic === null) return null;

    const [name, city] = clinic;

    return {
      title: `Customer call — ${name}, ${city}`,
      labels: ["Research"],
      ...placeSometimes(tools, { space: "product", folder: "Research" }),
      blocks: [
        p(
          `Call with the owner of ${name} in ${city}, a customer for ${tools.between(2, 30)} months with ${tools.between(2, 25)} staff.`,
        ),
        h2("What they said"),
        ul(...tools.sample(CUSTOMER_LINES, 3)),
        quote(tools.pick(CUSTOMER_QUOTES)),
        h2("Follow-ups"),
        tasks(
          [false, `Send them the help article on ${tools.pick(FEATURES)}.`],
          [false, "Add their request to the ideas backlog."],
        ),
      ],
    };
  },

  designReview: ({ take, tools }) => {
    const feature = take(FEATURES, (value) => `design:${value}`);

    if (feature === null) return null;

    return {
      title: `Design review — ${feature}`,
      labels: ["Meeting notes"],
      ...placeSometimes(tools, { space: "design", folder: "Reviews" }),
      blocks: [
        p(
          `${tools.pick(["Sofia", "Lena", "Chloe"])} showed the latest screens for ${feature}. We looked at the main path, the empty states and how it works on a phone.`,
        ),
        h2("Feedback"),
        ul(
          "The main action is clear; the secondary ones compete with it.",
          "Empty states need a sentence on what to do first.",
          "On a phone the table should become a list.",
        ),
        h2("Next"),
        tasks(
          [false, "Update the screens with the feedback."],
          [false, "Test with two clinics before building."],
        ),
      ],
    };
  },

  featureSpec: ({ take, tools }) => {
    const feature = take(FEATURES, (value) => `spec:${value}`);

    if (feature === null) return null;

    return {
      title: `Spec: ${capitalize(feature.replace(/^the /, ""))}`,
      labels: tools.chance(0.3) ? ["Spec", "Needs review"] : ["Spec"],
      ...placeSometimes(tools, { space: "product", folder: "Specs" }),
      blocks: [
        p(
          `Clinics keep asking for ${feature}. This spec describes the smallest version that solves the problem for most of them.`,
        ),
        h2("Problem"),
        p(tools.pick(CUSTOMER_LINES)),
        h2("Goals"),
        ul(
          "Works for a clinic with one practitioner and for one with twenty.",
          "Needs no help from support to set up.",
        ),
        h2("Non-goals"),
        ul(
          "Changes to the staff mobile app.",
          "Anything that touches billing.",
        ),
        h2("Open questions"),
        ol(
          `Is ${feature} part of every plan or only of Clinic?`,
          "What do we show clients while it is off?",
        ),
      ],
    };
  },

  researchNote: ({ take, tools }) => {
    const topic = take(RESEARCH_TOPICS, (value) => `research:${value}`);

    if (topic === null) return null;

    return {
      title: `Research notes — ${topic}`,
      labels: ["Research"],
      ...placeSometimes(tools, { space: "product", folder: "Research" }),
      blocks: [
        p(
          `Notes from ${tools.between(3, 8)} conversations and a look at the usage data, on ${topic}.`,
        ),
        h2("What we learned"),
        ul(...tools.sample(CUSTOMER_LINES, 3)),
        quote(tools.pick(CUSTOMER_QUOTES)),
        callout(
          "info",
          "Small sample. Treat this as a direction to test, not as a fact.",
        ),
      ],
    };
  },

  runbook: ({ take, tools }) => {
    const task = take(RUNBOOK_TASKS, ({ title }) => `runbook:${title}`);

    if (task === null) return null;

    return {
      title: `Runbook: ${task.title}`,
      labels: ["How-to"],
      ...placeSometimes(tools, { space: "engineering", folder: "Runbooks" }),
      blocks: [
        p(
          `Step by step guide to ${task.title}. It takes ${tools.between(10, 45)} minutes; ask in #engineering if a step does not match what you see.`,
        ),
        ol(...task.steps),
        code(task.command.startsWith("select") ? "sql" : "bash", task.command),
      ],
    };
  },

  competitor: ({ take, tools }) => {
    const name = take(COMPETITORS, (value) => `competitor:${value}`);

    if (name === null) return null;

    return {
      title: `Competitor teardown — ${name}`,
      labels: ["Research"],
      blocks: [
        p(
          `We signed up for ${name}, booked a few test appointments and went through their settings. Here is how they compare with Plover.`,
        ),
        table(
          ["Area", name, "Plover"],
          ["Setup time", `${tools.between(20, 90)} minutes`, "15 minutes"],
          [
            "SMS reminders",
            tools.pick(["Paid add-on", "Included", "None"]),
            "Included",
          ],
          [
            "Online payments",
            tools.pick(["Yes, with a fee", "Yes", "No"]),
            "Yes",
          ],
          [
            "Price for 5 staff",
            `€${tools.between(30, 120)} a month`,
            "€49 a month",
          ],
        ),
        p(
          tools.pick([
            "Their booking page is nicer than ours on desktop; ours is better on phones.",
            "They are strong on reports and weak on reminders.",
            "Setup is slow because everything is configured by their team.",
          ]),
        ),
      ],
    };
  },

  interviewDebrief: ({ take, tools }) => {
    const role = tools.pick(INTERVIEW_ROLES);
    const letter = take(
      ["A", "B", "C", "D", "E"],
      (value) => `interview:${role}:${value}`,
    );

    if (letter === null) return null;

    return {
      title: `Interview debrief — ${role}, candidate ${letter}`,
      labels: [],
      ...placeSometimes(tools, { space: "people" }),
      blocks: [
        p(
          `Debrief after the last interview for the ${role} role. Everyone wrote their notes before the meeting.`,
        ),
        table(
          ["Interview", "Signal"],
          ["Intro call", tools.pick(["Strong", "Mixed", "Strong"])],
          ["Code or portfolio review", tools.pick(["Strong", "Mixed", "Weak"])],
          ["Working together", tools.pick(["Strong", "Mixed"])],
        ),
        p(
          b("Decision: "),
          tools.pick([
            "offer, with a start date in two months.",
            "no offer; we will tell them today with specific feedback.",
            "one more conversation about the on-call expectations.",
          ]),
        ),
      ],
    };
  },
};

type TemplateName = keyof typeof TEMPLATES;

// Kinds a team writes every week weigh more than one-off documents.
const TEMPLATE_WEIGHTS: readonly (readonly [TemplateName, number])[] = [
  ["weeklySync", 6],
  ["weeklyReport", 4],
  ["supportDigest", 3],
  ["bugTriage", 3],
  ["oneOnOne", 3],
  ["sprintRetro", 2],
  ["sprintPlanning", 2],
  ["releaseNotes", 2],
  ["metricsReview", 1],
  ["postmortem", 1],
  ["customerCall", 2],
  ["designReview", 1],
  ["featureSpec", 1],
  ["researchNote", 1],
  ["runbook", 1],
  ["competitor", 1],
  ["interviewDebrief", 1],
];

// ----------------------------------------------------------- long documents

const longDocument = (
  title: string,
  labels: SeedLabelName[],
  sections: readonly string[],
  section: (name: string, tools: Tools) => DocumentBlockNode[],
  tools: Tools,
): Drafted => {
  const target = tools.between(30_000, 45_000);
  const blocks: DocumentBlockNode[] = [
    p(
      `${title} collects what we know in one place. Each section stands on its own; use the headings to jump to the part you need.`,
    ),
  ];
  let round = 0;

  while (JSON.stringify(blocks).length < target) {
    for (const name of sections) {
      if (JSON.stringify(blocks).length >= target) break;

      blocks.push(
        h2(
          round === 0
            ? capitalize(name)
            : `${capitalize(name)} (part ${round + 1})`,
        ),
        ...section(name, tools),
      );
    }

    round += 1;
  }

  return { title, labels, blocks };
};

const LONG_DOCUMENTS: readonly ((tools: Tools) => Drafted)[] = [
  (tools) =>
    longDocument(
      "Support knowledge base",
      ["How-to"],
      FEATURES,
      (feature, inner) => [
        p(
          `Clinics ask about ${feature} in about ${inner.between(1, 6)}% of conversations. Most questions are about setting it up for the first time or about what clients see.`,
        ),
        h3("Common questions"),
        ul(
          `How do I turn on ${feature}? From the settings page, in the section with the same name.`,
          `Does ${feature} cost extra? It is included in the Studio and Clinic plans.`,
          `Can I try ${feature} for one practitioner first? Yes, each practitioner has their own switch.`,
        ),
        p(
          `If the answer above does not help, check the clinic's plan and the last change in their audit log before escalating. ${inner.pick(CUSTOMER_LINES)}`,
        ),
      ],
      tools,
    ),
  (tools) =>
    longDocument(
      "Customer interview archive",
      ["Research"],
      CLINICS.map(([name, city]) => `${name}, ${city}`),
      (clinic, inner) => [
        p(
          `Interview with ${clinic}, ${inner.between(2, 25)} staff, customer for ${inner.between(1, 36)} months. Conducted by ${inner.pick(TEAM)}.`,
        ),
        ul(...inner.sample(CUSTOMER_LINES, 4)),
        quote(inner.pick(CUSTOMER_QUOTES)),
        p(
          `Follow-up: ${inner.pick(["none needed", "send the payments guide", "invite to the waitlist pilot", "check back in three months"])}.`,
        ),
      ],
      tools,
    ),
  (tools) =>
    longDocument(
      "Engineering handbook",
      ["How-to"],
      RUNBOOK_TASKS.map(({ title }) => title),
      (task, inner) => {
        const runbook = RUNBOOK_TASKS.find(({ title }) => title === task);

        return [
          p(
            `This section covers ${task}. It is done ${inner.pick(["a few times a year", "every month", "whenever support asks", "during incidents"])}, usually by whoever is on call.`,
          ),
          ol(...(runbook?.steps ?? [])),
          p(
            "Write down in the incident channel what you did and when. The next person will thank you, and the postmortem will be half written.",
          ),
          code(
            runbook?.command.startsWith("select") === true ? "sql" : "bash",
            runbook?.command ?? "",
          ),
        ];
      },
      tools,
    ),
];

// --------------------------------------------------------------- fake users

type PlannedFakeDocument = SeedDocument & {
  createdAt: Date;
  updatedAt: Date;
};

type SharedDocument = PlannedFakeDocument & {
  fakeIndex: 0 | 1 | 2 | 3;
  role: "editor" | "viewer";
};

type TeamDocument = PlannedFakeDocument & {
  folder?: (typeof TEAM_SPACE.folders)[number];
};

// Shared with the user by link, per fake user (25 in all).
const SHARED_PER_FAKE = [7, 6, 6, 6] as const;

// The first document of every fake user, and Maya's third, are editable by
// the user and discussed by the two of them.
const DISCUSSED_SHARED: Record<string, SeedDocument> = {
  "0:0": {
    title: "Spec: Group classes and capacity limits",
    labels: ["Spec"],
    blocks: [
      p(
        "Yoga and pilates studios run classes for up to twenty people. Today they book each person as a separate appointment and count places by hand.",
      ),
      h2("Proposal"),
      ul(
        "A class is a service with a capacity; clients book a place, not a slot.",
        "When the class is full, new clients join the waitlist.",
        "The instructor sees the list of attendees and can mark who came.",
      ),
      h2("Open questions"),
      ol(
        "Can a client book a place for a friend?",
        "Do we charge for a missed class when payments are on?",
      ),
    ],
    threads: [
      {
        quote: "Today they book each person as a separate appointment",
        comments: [
          {
            author: 0,
            body: "Is this how the studios you talked to do it too?",
            mention: "owner",
          },
          {
            author: "owner",
            body: "Yes, all three. One of them keeps a paper list next to the computer.",
          },
          { author: 0, body: "Great, I'll quote that in the problem section." },
        ],
      },
      {
        quote: "Do we charge for a missed class when payments are on?",
        comments: [
          {
            author: "owner",
            body: "I'd follow the clinic's cancellation window, same as appointments.",
          },
          { author: 0, body: "Agreed, writing it down." },
        ],
      },
    ],
  },
  "0:2": {
    title: "Customer advisory board — agenda",
    labels: ["Planning"],
    blocks: [
      p(
        "Six clinic owners meet with us for two hours every quarter. They see what we plan before anyone else and tell us where we are wrong.",
      ),
      h2("Agenda"),
      table(
        ["Time", "Topic"],
        ["0:00", "What changed since the last meeting"],
        ["0:20", "Payments: first results"],
        ["0:50", "Waitlist: the spec, and what they would change"],
        ["1:30", "Open questions from the board"],
      ),
      p("Maya hosts; one engineer joins to answer technical questions."),
    ],
    threads: [
      {
        quote: "Payments: first results",
        comments: [
          {
            author: 0,
            body: "Can you bring the no-show numbers from the pilot clinics?",
            mention: "owner",
          },
          { author: "owner", body: "Yes, I'll have a slide ready." },
        ],
      },
      {
        quote: "one engineer joins to answer technical questions",
        comments: [
          { author: "owner", body: "Daniel asked if Tom can join this time." },
          { author: 0, body: "Sure, good for him to hear it first-hand." },
          { author: "owner", body: "Great, I'll tell them both." },
        ],
      },
    ],
  },
  "1:0": {
    title: "Test plan: online payments",
    labels: ["Release"],
    blocks: [
      p(
        "What we test before online payments reach every clinic, and how. Automated tests cover the happy path; this plan is about the cases they do not.",
      ),
      h2("Cases"),
      tasks(
        [true, "Card that needs 3-D Secure, on a phone."],
        [true, "Card declined, then a second card succeeds."],
        [false, "Client closes the tab during payment and books again."],
        [false, "Clinic turns payments off while a client is paying."],
        [false, "Refund after the cancellation window, by the clinic."],
      ),
      callout(
        "info",
        "All tests run against the payment provider's test mode on staging; no real money moves.",
      ),
    ],
    threads: [
      {
        quote: "Client closes the tab during payment and books again.",
        comments: [
          {
            author: 1,
            body: "This one found a bug last time: the slot stayed held for 30 minutes. Can you check if the fix is on staging?",
            mention: "owner",
          },
          {
            author: "owner",
            body: "It is. The hold is now released when the payment intent is cancelled.",
          },
          { author: 1, body: "Thanks, testing it this afternoon." },
        ],
      },
      {
        quote: "no real money moves",
        comments: [
          { author: "owner", body: "Worth adding the test card numbers here?" },
          { author: 1, body: "Good idea, adding a table." },
        ],
      },
    ],
  },
  "2:0": {
    title: "On-call rotation and escalation",
    labels: ["How-to"],
    blocks: [
      p(
        "Who is on call this month, and who to call when the person on call needs help. Swaps are fine; update this page and tell the other person.",
      ),
      table(
        ["Week", "Primary", "Backup"],
        ["1", "Daniel", "Tom"],
        ["2", "Tom", "Marek"],
        ["3", "Marek", "Daniel"],
        ["4", "Arjun", "Tom"],
      ),
      h2("Escalation"),
      ol(
        "Primary on call, within 15 minutes.",
        "Backup, if the primary does not answer in 15 minutes.",
        "Daniel, for anything that affects payments.",
      ),
    ],
    threads: [
      {
        quote: "Swaps are fine; update this page and tell the other person.",
        comments: [
          {
            author: 2,
            body: "Could you take my week 3 slot? I'm travelling.",
            mention: "owner",
          },
          {
            author: "owner",
            body: "Yes, swap me in. I'll take your backup in week 1.",
          },
          { author: 2, body: "Thanks, updating the table." },
        ],
      },
      {
        quote: "Daniel, for anything that affects payments.",
        comments: [
          {
            author: "owner",
            body: "Should support also be told for payment issues?",
          },
          { author: 2, body: "Yes, Kenji wants a heads-up. Adding it." },
        ],
      },
    ],
  },
  "3:0": {
    title: "Support macros for the most common questions",
    labels: ["How-to"],
    blocks: [
      p(
        "Saved replies for the questions we answer every day. Change the wording to fit the conversation; never send a macro without reading it first.",
      ),
      h2("Reminder did not arrive"),
      p(
        "Thanks for letting us know! Most of the time this happens when the phone number is missing its country code. Could you check that it starts with + in the client's profile?",
      ),
      h2("When will I get my money?"),
      p(
        "Card payments reach your bank account two working days after the appointment. You can see each payout and its date under Settings → Payments.",
      ),
      h2("How do I cancel my subscription?"),
      p(
        "You can cancel at any time under Settings → Plan. Your data stays available for 90 days in case you change your mind.",
      ),
    ],
    threads: [
      {
        quote:
          "Card payments reach your bank account two working days after the appointment.",
        comments: [
          {
            author: 3,
            body: "Is it still two days for clinics in Poland, or three?",
            mention: "owner",
          },
          { author: "owner", body: "Three for Poland, two everywhere else." },
          { author: 3, body: "Thanks, I'll add a line for that." },
        ],
      },
      {
        quote: "Your data stays available for 90 days",
        comments: [
          { author: "owner", body: "Maybe link the export guide here too?" },
          { author: 3, body: "Good idea, done." },
        ],
      },
    ],
  },
};

const FAKE_TEMPLATES: readonly (readonly TemplateName[])[] = [
  ["featureSpec", "customerCall", "researchNote", "metricsReview"],
  ["bugTriage", "releaseNotes", "sprintRetro"],
  ["runbook", "postmortem", "sprintPlanning", "weeklyReport"],
  ["supportDigest", "customerCall", "runbook"],
];

// ---------------------------------------------------------------------- plan

const ACTIVE_COUNT = 250;
const ARCHIVED_COUNT = 30;
const TRASHED_COUNT = 20;

type Lifecycle = "active" | "archived" | "trashed";

type PlannedOwnerDocument = SeedDocument & {
  archivedAt?: Date;
  createdAt: Date;
  lifecycle: Lifecycle;
  place?: SeedPlace;
  trashedAt?: Date;
  updatedAt: Date;
};

type DemoPlan = {
  now: Date;
  // Active first, newest first; then archived, then in Trash.
  owner: PlannedOwnerDocument[];
  shared: SharedDocument[];
  team: TeamDocument[];
};

// Where the handwritten documents belong.
const HANDWRITTEN_PLACES: Record<string, SeedPlace> = {
  "Spec: Waitlist for fully booked days": { space: "product", folder: "Specs" },
  "Roadmap: the next two quarters": { space: "product", folder: "Roadmap" },
  "Postmortem: SMS reminders sent twice": {
    space: "engineering",
    folder: "Postmortems",
  },
  "RFC: Move reminders to a job queue": {
    space: "engineering",
    folder: "RFCs",
  },
  "Onboarding: your first week at Plover": { space: "people" },
  "User interviews: front-desk staff": {
    space: "product",
    folder: "Research",
  },
  "Design review: calendar week view": { space: "design", folder: "Reviews" },
  "Pricing page copy — draft": { space: "marketing", folder: "Launches" },
  "Support playbook: refunds and billing disputes": {
    space: "success",
    folder: "Playbooks",
  },
  "Launch plan: online payments": { space: "marketing", folder: "Launches" },
  "Spec: Online payments at booking": { space: "product", folder: "Specs" },
  "RFC: Calendar sync with Google and Outlook": {
    space: "engineering",
    folder: "RFCs",
  },
  "Hiring plan: second backend engineer": { space: "people" },
  "Accessibility audit of the booking flow": {
    space: "design",
    folder: "Guidelines",
  },
  "Plover changelog": { space: "marketing" },
  "Help: setting up appointment reminders": { space: "success" },
  "Runbook: database failover": { space: "engineering", folder: "Runbooks" },
  "Runbook: rotating API keys": { space: "engineering", folder: "Runbooks" },
  "Postmortem: booking page outage": {
    space: "engineering",
    folder: "Postmortems",
  },
  "🎉 Team offsite agenda": { space: "people" },
  "North-star metric and dashboards": { space: "product" },
  "Competitive landscape": { space: "product", folder: "Research" },
  "UI guidelines: buttons and forms": { space: "design", folder: "Guidelines" },
  "Brand voice and tone": { space: "marketing" },
  "Customer health score": { space: "success" },
  "Code review guidelines": { space: "engineering" },
  "On-call handbook": { space: "engineering", folder: "Runbooks" },
  "Survey results: reminder preferences": {
    space: "product",
    folder: "Research",
  },
  "🚀 Launch checklist: online payments": {
    space: "marketing",
    folder: "Launches",
  },
  "Interview loop: what we assess": { space: "people" },
  "Webhooks API: developer guide": { space: "engineering" },
};

const startOfDay = (time: number): number => {
  const day = new Date(time);
  day.setHours(0, 0, 0, 0);

  return day.getTime();
};

const planDemo = ({ now, random }: { now: Date; random: Random }): DemoPlan => {
  const tools = randomTools(random);
  const nowTime = now.getTime();
  const midnight = startOfDay(nowTime);
  const titles = new Set<string>();
  const taken = new Set<string>();
  const take = <T>(pool: readonly T[], key: (value: T) => string): T | null => {
    const free = pool.filter((value) => !taken.has(key(value)));

    if (free.length === 0) return null;

    const value = tools.pick(free);
    taken.add(key(value));

    return value;
  };
  const weighted = TEMPLATE_WEIGHTS.flatMap(([name, weight]) =>
    Array.from({ length: weight }, () => name),
  );

  // A document of `names` (any template when empty) unique by title and
  // about `date`.
  const draft = (date: Date, names: readonly TemplateName[] = []): Drafted => {
    for (let attempt = 0; attempt < 200; attempt += 1) {
      // A kind of its own first; any kind once those are used up.
      const name = tools.pick(
        names.length === 0 || attempt >= 40 ? weighted : names,
      );
      const drafted = TEMPLATES[name]?.({ date, take, tools }) ?? null;

      if (drafted === null || drafted.title === null) continue;

      if (titles.has(drafted.title)) continue;

      if (drafted.day !== undefined && drafted.day.getTime() > date.getTime()) {
        continue;
      }

      titles.add(drafted.title);

      return drafted;
    }

    throw new Error(`No template fits ${date.toISOString()}`);
  };

  // Clusters of today, yesterday, this week and this month, then months
  // back to 18; sorted, so rank 0 is the most recent.
  const activeDate = (rank: number): number => {
    if (rank < 12) return midnight + random() * (nowTime - midnight);
    if (rank < 22) return midnight - DAY + random() * DAY;
    if (rank < 47) return midnight - tools.between(2, 6) * DAY - random() * DAY;
    if (rank < 87)
      return midnight - tools.between(7, 30) * DAY - random() * DAY;
    if (rank < 157) return nowTime - tools.between(31, 182) * DAY;

    return nowTime - tools.between(183, 548) * DAY;
  };
  const activeDates = Array.from({ length: ACTIVE_COUNT }, (_, rank) =>
    activeDate(rank),
  ).sort((left, right) => right - left);

  const dated = (
    drafted: Drafted,
    updatedAt: number,
    lifecycle: Lifecycle,
  ): PlannedOwnerDocument => {
    const { day, place, ...document } = drafted;
    const createdAt =
      day === undefined
        ? updatedAt - random() * 60 * DAY
        : Math.min(updatedAt, day.getTime() + 10 * 3_600_000);

    return {
      ...document,
      lifecycle,
      createdAt: new Date(createdAt),
      updatedAt: new Date(updatedAt),
      ...(lifecycle === "active" && place !== undefined ? { place } : {}),
    };
  };

  const withPlace = (document: SeedDocument): Drafted => {
    const place =
      document.title === null ? undefined : HANDWRITTEN_PLACES[document.title];

    return place === undefined ? document : { ...document, place };
  };

  for (const document of [...FEATURED, ...HANDWRITTEN]) {
    if (document.title !== null) titles.add(document.title);
  }

  const long = LONG_DOCUMENTS.map((make) => make(tools));

  for (const document of long) {
    if (document.title !== null) titles.add(document.title);
  }

  // Handwritten and long documents at random ranks after the featured ones.
  const freeRanks = tools.shuffle(
    Array.from(
      { length: 150 - FEATURED.length },
      (_, index) => index + FEATURED.length,
    ),
  );
  const fixedAt = new Map<number, Drafted>([
    ...FEATURED.map((document, rank) => [rank, withPlace(document)] as const),
    ...[...HANDWRITTEN.map(withPlace), ...long].map(
      (document, index) => [freeRanks[index] ?? 0, document] as const,
    ),
  ]);

  const active = activeDates.map((time, rank) =>
    dated(fixedAt.get(rank) ?? draft(new Date(time)), time, "active"),
  );
  const archived = Array.from({ length: ARCHIVED_COUNT }, () => {
    const updatedAt = nowTime - tools.between(20, 400) * DAY;
    const document = dated(draft(new Date(updatedAt)), updatedAt, "archived");

    return {
      ...document,
      archivedAt: new Date(updatedAt + random() * (nowTime - updatedAt)),
    };
  });
  const trashed = Array.from({ length: TRASHED_COUNT }, () => {
    const updatedAt = nowTime - tools.between(25, 180) * DAY;
    const document = dated(draft(new Date(updatedAt)), updatedAt, "trashed");

    // Within the 30 days of Trash, or the purger would delete them.
    return { ...document, trashedAt: new Date(nowTime - random() * 20 * DAY) };
  });

  const owner = [...active, ...archived, ...trashed];

  // About two thirds labelled: the kinds that carry no label stay bare, a
  // few of the others lose theirs (nobody labels everything), and some get
  // "Needs review".
  const handwritten = new Set<string>(
    [...FEATURED, ...HANDWRITTEN].flatMap(({ title }) =>
      title === null ? [] : [title],
    ),
  );

  for (const document of owner) {
    if (document.title === null || handwritten.has(document.title)) continue;

    if (document.labels.length > 0 && tools.chance(0.12)) {
      document.labels = [];
    } else if (
      document.labels.length > 0 &&
      !document.labels.includes("Needs review") &&
      tools.chance(0.1)
    ) {
      document.labels = [...document.labels, "Needs review"];
    }
  }

  // Fake users' documents, dated as before: the n-th at rank n × 6.
  let fakeIndex = 0;
  const fakeDate = (): number => {
    const time = activeDate(fakeIndex * 6);
    fakeIndex += 1;

    return time;
  };
  const fakeDocument = (
    drafted: Drafted,
    time: number,
  ): PlannedFakeDocument => {
    const { day, ...document } = drafted;

    return {
      ...document,
      createdAt: new Date(
        day === undefined
          ? time - random() * 30 * DAY
          : Math.min(time, day.getTime() + 10 * 3_600_000),
      ),
      updatedAt: new Date(time),
    };
  };

  for (const document of Object.values(DISCUSSED_SHARED)) {
    if (document.title !== null) titles.add(document.title);
  }

  const shared = SHARED_PER_FAKE.flatMap((count, person) =>
    Array.from({ length: count }, (_, index): SharedDocument => {
      const time = fakeDate();
      const discussed = DISCUSSED_SHARED[`${person}:${index}`];
      const drafted =
        discussed ?? draft(new Date(time), FAKE_TEMPLATES[person] ?? []);

      return {
        ...fakeDocument(drafted, time),
        fakeIndex: person as 0 | 1 | 2 | 3,
        role: index % 2 === 0 ? "editor" : "viewer",
      };
    }),
  );
  const team = Array.from({ length: 6 }, (_, index): TeamDocument => {
    const time = fakeDate();
    const folder = index < 2 ? undefined : TEAM_SPACE.folders[index % 2];
    const names: readonly TemplateName[] =
      folder === "Specs"
        ? ["featureSpec"]
        : folder === "Meeting notes"
          ? ["sprintRetro", "sprintPlanning", "designReview"]
          : ["researchNote", "releaseNotes"];

    return {
      ...fakeDocument(draft(new Date(time), names), time),
      ...(folder === undefined ? {} : { folder }),
    };
  });

  return { now, owner, shared, team };
};

export {
  FAKE_PEOPLE,
  OWNER_SPACES,
  SEED_LABELS,
  TEAM_SPACE,
  contentOf,
  createRandom,
  findQuote,
  planDemo,
  toYDoc,
};
export type {
  DemoPlan,
  OwnerSpaceKey,
  PlannedOwnerDocument,
  SeedAuthor,
  SeedDocument,
  SeedLabelName,
  SeedThread,
  SharedDocument,
  TeamDocument,
};
