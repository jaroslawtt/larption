import { readFileSync } from "node:fs";
import path from "node:path";
import { LABEL_COLORS, PRESENCE_COLORS } from "@shared/index";
import { describe, expect, it } from "vitest";
import { DOCUMENT_COLORS } from "~/_pages/documents/libs/constants/constants";

// One test for the contrast of both themes (ADR-0028, decisions 10 and 13).
// It reads `:root` and `.dark` of globals.css, turns every value (OKLCH, hex,
// OKLCH with alpha) into sRGB, takes WCAG 2 relative luminance and the ratio
// (L1 + 0.05) / (L2 + 0.05), and checks the same list of pairs against the
// thresholds on both themes. It replaces access-contrast.test.ts and
// document-colors.test.ts. The document palettes (highlight, callout, code,
// presence, document colour, comment anchor, diff, table border; ticket
// dark-theme/03) are in the same list; a mix over a ground (the comment
// anchor's 60%) is checked over each ground it can lie on.
const globals = readFileSync(path.resolve(__dirname, "globals.css"), "utf8");

type Color = { rgb: number[]; alpha: number };

const TEXT = 4.5;
const GRAPHIC = 3;

const stripComments = (text: string): string =>
  text.replaceAll(/\/\*[\s\S]*?\*\//g, "");

// The body of the block that opens with `header` at the start of a line, with
// its nested braces balanced.
const getBlock = (source: string, header: string): string => {
  const start = source.indexOf(header);

  if (start === -1) {
    throw new Error(`No block "${header}" in globals.css`);
  }

  let depth = 0;

  for (let index = source.indexOf("{", start); index < source.length; index++) {
    if (source[index] === "{") {
      depth += 1;
    } else if (source[index] === "}") {
      depth -= 1;

      if (depth === 0) {
        return source.slice(source.indexOf("{", start) + 1, index);
      }
    }
  }

  throw new Error(`Block "${header}" is not closed`);
};

const getDeclarations = (block: string): Map<string, string> => {
  const result = new Map<string, string>();

  for (const match of block.matchAll(/^\s*(--[a-z0-9-]+):\s*([^;]+);/gm)) {
    if (match[1] !== undefined && match[2] !== undefined) {
      result.set(match[1], match[2].trim());
    }
  }

  return result;
};

const clean = stripComments(globals);
const light = getDeclarations(getBlock(clean, "\n:root {"));
const dark = getDeclarations(getBlock(clean, "\n.dark {"));
const print = getDeclarations(
  getBlock(getBlock(clean, "@media print {"), ":root,"),
);

const encode = (linear: number): number =>
  linear <= 0.003_130_8 ? 12.92 * linear : 1.055 * linear ** (1 / 2.4) - 0.055;
const decode = (channel: number): number =>
  channel <= 0.040_45 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
const clamp = (value: number): number => Math.min(1, Math.max(0, value));

const fromOklch = (lightness: number, chroma: number, hue: number): Color => {
  const a = chroma * Math.cos((hue * Math.PI) / 180);
  const b = chroma * Math.sin((hue * Math.PI) / 180);
  const l = (lightness + 0.396_337_777_4 * a + 0.215_803_757_3 * b) ** 3;
  const m = (lightness - 0.105_561_345_8 * a - 0.063_854_172_8 * b) ** 3;
  const s = (lightness - 0.089_484_177_5 * a - 1.291_485_548 * b) ** 3;

  return {
    rgb: [
      4.076_741_662_1 * l - 3.307_711_591_3 * m + 0.230_969_929_2 * s,
      -1.268_438_004_6 * l + 2.609_757_401_1 * m - 0.341_319_396_5 * s,
      -0.004_196_086_3 * l - 0.703_418_614_7 * m + 1.707_614_701 * s,
    ].map((value) => clamp(encode(clamp(value))) * 255),
    alpha: 1,
  };
};

const parseColor = (text: string): Color => {
  const hex = /^#([0-9a-f]{6})$/i.exec(text);

  if (hex?.[1] !== undefined) {
    const value = Number.parseInt(hex[1], 16);

    return {
      rgb: [(value >> 16) & 255, (value >> 8) & 255, value & 255],
      alpha: 1,
    };
  }

  const oklch =
    /^oklch\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+)(%?))?\s*\)$/.exec(
      text,
    );

  if (oklch?.[1] !== undefined && oklch[2] !== undefined) {
    const color = fromOklch(
      Number(oklch[1]),
      Number(oklch[2]),
      Number(oklch[3]),
    );

    if (oklch[4] !== undefined) {
      color.alpha =
        oklch[5] === "%" ? Number(oklch[4]) / 100 : Number(oklch[4]);
    }

    return color;
  }

  throw new Error(`Cannot read the colour "${text}"`);
};

const luminance = ({ rgb }: Color): number => {
  const [red = 0, green = 0, blue = 0] = rgb.map((channel) =>
    decode(channel / 255),
  );

  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
};

const getRatio = (first: Color, second: Color): number => {
  const [high = 0, low = 0] = [luminance(first), luminance(second)].toSorted(
    (left, right) => right - left,
  );

  return (high + 0.05) / (low + 0.05);
};

// A colour with alpha lies over the pair's background, as `--border` does.
const over = (color: Color, base: Color): Color => ({
  rgb: color.rgb.map(
    (channel, index) =>
      channel * color.alpha + (base.rgb[index] ?? 0) * (1 - color.alpha),
  ),
  alpha: 1,
});

const getContrast = (
  palette: Map<string, string>,
  foreground: string,
  background: string,
): number => {
  const read = (name: string): Color => {
    const value = palette.get(`--${name}`);

    if (value === undefined) {
      throw new Error(`No token --${name}`);
    }

    return parseColor(value);
  };
  const base = over(read(background), { rgb: [255, 255, 255], alpha: 1 });

  return getRatio(over(read(foreground), base), base);
};

type Pair = readonly [
  foreground: string,
  background: string,
  threshold: number,
];

const SURFACES = [
  "background",
  "card",
  "popover",
  "muted",
  "sidebar",
  "row-selected",
] as const;

const HIGHLIGHTS = ["yellow", "green", "blue", "red", "purple"] as const;
const FILLS = [
  ...HIGHLIGHTS.map((key) => `highlight-${key}`),
  "diff-insert",
  "diff-delete",
  "callout-info",
  "callout-warning",
  ...PRESENCE_COLORS.map((key) => `presence-${key}-selection`),
] as const;

const DOCUMENT_PAIRS: Pair[] = [
  // Text drawn on a fill: the document's body (primary), the page's
  // foreground, a quote's text and a done checklist item's text.
  ...FILLS.flatMap((fill): Pair[] => [
    ["primary", fill, TEXT],
    ["foreground", fill, TEXT],
    ["foreground-600", fill, TEXT],
  ]),
  ["muted-foreground", "callout-info", TEXT],
  ["muted-foreground", "callout-warning", TEXT],
  ["diff-insert-mark", "diff-insert", TEXT],
  ["diff-insert-mark", "background", TEXT],
  ["diff-delete-mark", "diff-delete", TEXT],
  ["diff-delete-mark", "background", TEXT],
  ["callout-info-border", "background", GRAPHIC],
  ["callout-info-border", "callout-info", GRAPHIC],
  ["callout-warning-border", "background", GRAPHIC],
  ["callout-warning-border", "callout-warning", GRAPHIC],
  ["table-border", "background", GRAPHIC],
  ["table-border", "muted", GRAPHIC],
  ...[
    "code-keyword",
    "code-string",
    "code-comment",
    "code-constant",
    "code-title",
    "code-built-in",
    "code-tag",
    "code-addition",
    "code-deletion",
    "primary",
    "foreground-600",
  ].map((token): Pair => [token, "muted", TEXT]),
  ...PRESENCE_COLORS.flatMap((key): Pair[] => [
    [`presence-${key}`, "background", GRAPHIC],
    ["presence-foreground", `presence-${key}`, TEXT],
  ]),
  ...DOCUMENT_COLORS.map(
    (key): Pair => [`document-${key}`, `document-${key}-tint`, TEXT],
  ),
];

// A label's colour (ADR-0031; owner decision 3 of the document-labels
// epic): the chip's text on its own soft fill is text, 4.5:1; the dot is a
// graphic (WCAG 1.4.11), 3:1 against the chip's fill and every surface it is
// drawn on: the sidebar with its hover and current fill, the dialog, the page.
const LABEL_DOT_SURFACES = [
  "sidebar",
  "sidebar-accent",
  "popover",
  "background",
] as const;

const LABEL_PAIRS: Pair[] = LABEL_COLORS.flatMap((key): Pair[] => [
  [`label-${key}-fg`, `label-${key}-bg`, TEXT],
  [`label-${key}`, `label-${key}-bg`, GRAPHIC],
  ...LABEL_DOT_SURFACES.map(
    (surface): Pair => [`label-${key}`, surface, GRAPHIC],
  ),
]);

// Every pair is checked on both themes. "Owner" in the table's "Access"
// column is `muted-foreground` on `background` and `row-selected`.
const PAIRS: Pair[] = [
  ...SURFACES.flatMap((surface): Pair[] => [
    ["foreground", surface, TEXT],
    ["foreground-700", surface, TEXT],
    ["foreground-600", surface, TEXT],
    ["muted-foreground", surface, TEXT],
    ["foreground-400", surface, GRAPHIC],
  ]),
  ["muted-foreground", "accent", TEXT],
  ["card-foreground", "card", TEXT],
  ["popover-foreground", "popover", TEXT],
  ["primary-foreground", "primary", TEXT],
  ["secondary-foreground", "secondary", TEXT],
  ["accent-foreground", "accent", TEXT],
  ["sidebar-foreground", "sidebar", TEXT],
  ["sidebar-primary-foreground", "sidebar-primary", TEXT],
  ["sidebar-accent-foreground", "sidebar-accent", TEXT],
  ["primary-foreground", "avatar-medium", TEXT],
  ["foreground-600", "avatar-light", TEXT],
  ["destructive", "background", TEXT],
  ["destructive", "card", TEXT],
  ["destructive", "popover", TEXT],
  ["destructive", "muted", TEXT],
  ["ring", "background", GRAPHIC],
  ["avatar-medium", "background", GRAPHIC],
  // The sign-up strip's avatars sit on --muted: circle against the strip,
  // initials against the circle (the first two reuse --primary-foreground
  // pairs above).
  ["primary", "muted", GRAPHIC],
  ["avatar-medium", "muted", GRAPHIC],
  ["avatar-mid", "muted", GRAPHIC],
  ["avatar-mid-foreground", "avatar-mid", TEXT],
  ["sidebar-primary", "sidebar", GRAPHIC],
  // The Publish to web globe and its dot while the page is published: an
  // outline button on the top bar, with the accent fill on hover.
  ["published", "background", GRAPHIC],
  ["published", "accent", GRAPHIC],
  ...DOCUMENT_PAIRS,
  ...LABEL_PAIRS,
];

const DOCUMENT_LETTER_FIGURES = {
  orange: 4.52,
  green: 4.57,
  teal: 4.86,
  pink: 5.14,
  red: 5.3,
  blue: 5.49,
  purple: 5.92,
  indigo: 6.41,
} satisfies Record<(typeof DOCUMENT_COLORS)[number], number>;

const name = ([foreground, background]: Pair): string =>
  `${foreground} on ${background}`;

describe.each([
  ["light", light],
  ["dark", dark],
] as const)("%s theme", (theme, palette) => {
  const merged = new Map([...light, ...(theme === "dark" ? dark : [])]);

  it.each(PAIRS.map((pair) => [name(pair), pair] as const))(
    "%s",
    (_label, pair) => {
      const [foreground, background, threshold] = pair;
      const contrast = getContrast(merged, foreground, background);

      expect(contrast).toBeGreaterThanOrEqual(threshold);
    },
  );

  it("sets every token the pairs read", () => {
    const names = new Set(PAIRS.flatMap(([first, second]) => [first, second]));

    for (const token of names) {
      expect(palette.has(`--${token}`)).toBe(true);
    }
  });
});

describe("sign-up strip avatars: figures", () => {
  // [circle, initials, circle on --muted, initials on circle], per theme.
  const FIGURES = {
    light: [
      ["primary", "primary-foreground", 16.42, 17.16],
      ["avatar-medium", "primary-foreground", 7.15, 7.47],
      ["avatar-mid", "avatar-mid-foreground", 3.34, 4.92],
    ],
    dark: [
      ["primary", "primary-foreground", 11.21, 14.38],
      ["avatar-medium", "primary-foreground", 5.28, 6.78],
      ["avatar-mid", "avatar-mid-foreground", 3.58, 4.98],
    ],
  } as const;

  it.each([
    ["light", light],
    ["dark", new Map([...light, ...dark])],
  ] as const)(
    "%s: circles are 3:1 on the strip, initials 4.5:1",
    (theme, palette) => {
      for (const [circle, initials, onStrip, onCircle] of FIGURES[theme]) {
        expect(getContrast(palette, circle, "muted")).toBeGreaterThanOrEqual(3);
        expect(getContrast(palette, circle, "muted")).toBeCloseTo(onStrip, 0);
        expect(getContrast(palette, initials, circle)).toBeGreaterThanOrEqual(
          4.5,
        );
        expect(getContrast(palette, initials, circle)).toBeCloseTo(onCircle, 0);
      }
    },
  );
});

describe("published globe: figures", () => {
  it.each([
    ["light", light, 5.02, 4.6],
    ["dark", new Map([...light, ...dark]), 10.39, 8.1],
  ] as const)(
    "%s: the globe on the bar and on its hover fill",
    (_theme, palette, onBackground, onAccent) => {
      expect(getContrast(palette, "published", "background")).toBeCloseTo(
        onBackground,
        2,
      );
      expect(getContrast(palette, "published", "accent")).toBeCloseTo(
        onAccent,
        2,
      );
    },
  );
});

describe("light theme: figures", () => {
  it("--muted-foreground on --muted is at least 4.5:1 (4.54:1)", () => {
    expect(getContrast(light, "muted-foreground", "muted")).toBeCloseTo(
      4.54,
      2,
    );
  });

  it.each(DOCUMENT_COLORS)(
    "%s: the letter's figure in the comment of globals.css is the real one",
    (key) => {
      expect(
        getContrast(light, `document-${key}`, `document-${key}-tint`),
      ).toBeCloseTo(DOCUMENT_LETTER_FIGURES[key], 2);
    },
  );

  it.each(DOCUMENT_COLORS)(
    "%s: has --document-%s, its tint and the theme classes",
    (key) => {
      expect(light.has(`--document-${key}`)).toBe(true);
      expect(light.has(`--document-${key}-tint`)).toBe(true);
      expect(globals).toContain(`--color-document-${key}: var(`);
      expect(globals).toContain(`--color-document-${key}-tint: var(`);
    },
  );
});

const readToken = (palette: Map<string, string>, token: string): Color => {
  const value = palette.get(`--${token}`);

  if (value === undefined) {
    throw new Error(`No token --${token}`);
  }

  return parseColor(value);
};

// OKLab distance between two colours, to tell the presence colours apart.
const toOklab = ({ rgb }: Color): number[] => {
  const [red = 0, green = 0, blue = 0] = rgb.map((channel) =>
    decode(channel / 255),
  );
  const l = Math.cbrt(
    0.412_221_470_8 * red + 0.536_332_536_3 * green + 0.051_445_992_9 * blue,
  );
  const m = Math.cbrt(
    0.211_903_498_2 * red + 0.680_699_545_1 * green + 0.107_396_956_6 * blue,
  );
  const s = Math.cbrt(
    0.088_302_461_9 * red + 0.281_718_837_6 * green + 0.629_978_700_5 * blue,
  );

  return [
    0.210_454_255_3 * l + 0.793_617_785 * m - 0.004_072_046_8 * s,
    1.977_998_495_1 * l - 2.428_592_205 * m + 0.450_593_709_9 * s,
    0.025_904_037_1 * l + 0.782_771_766_2 * m - 0.808_675_766 * s,
  ];
};

const getDistance = (first: Color, second: Color): number => {
  const [a = [], b = []] = [toOklab(first), toOklab(second)];

  return Math.hypot(
    (a[0] ?? 0) - (b[0] ?? 0),
    (a[1] ?? 0) - (b[1] ?? 0),
    (a[2] ?? 0) - (b[2] ?? 0),
  );
};

// The destructive button (`ui/button.tsx`, variant "destructive") draws
// --destructive text on its own colour at 10% (15% in the dark theme) over
// the surface it stands on (a page, a card, a dialog); `pnpm e2e:dark-theme`
// found the light one at 3.99:1 on the settings' "Delete account…" (ticket
// dark-theme/06).
describe.each([
  ["light", 0.1],
  ["dark", 0.15],
] as const)("%s theme: destructive button", (theme, alpha) => {
  const merged = new Map([...light, ...(theme === "dark" ? dark : [])]);

  it.each(["background", "card", "popover"])(
    "--destructive on its fill over %s is at least 4.5:1",
    (surface) => {
      const base = over(readToken(merged, surface), {
        rgb: [255, 255, 255],
        alpha: 1,
      });
      const fill = over({ ...readToken(merged, "destructive"), alpha }, base);

      expect(
        getRatio(readToken(merged, "destructive"), fill),
      ).toBeGreaterThanOrEqual(TEXT);
    },
  );
});

describe.each([
  ["light", light],
  ["dark", dark],
] as const)("%s theme: palettes of the document", (theme, palette) => {
  const merged = new Map([...light, ...(theme === "dark" ? dark : [])]);
  const grounds = [
    "background",
    ...HIGHLIGHTS.map((key) => `highlight-${key}`),
    ...PRESENCE_COLORS.map((key) => `presence-${key}-selection`),
  ];

  // The anchor of a comment thread is its colour at 60% over whatever is
  // under it (the rule at `.comment-anchor`), so the text is checked over
  // the mix on every ground the anchor can lie on.
  it.each(
    ["comment-highlight", "comment-highlight-active"].flatMap((fill) =>
      grounds.map((ground) => [fill, ground] as const),
    ),
  )("%s at 60%% over %s keeps the text readable", (fill, ground) => {
    const base = over(readToken(merged, ground), {
      rgb: [255, 255, 255],
      alpha: 1,
    });
    const mix = over({ ...readToken(merged, fill), alpha: 0.6 }, base);

    for (const token of ["foreground", "foreground-600", "primary"]) {
      expect(
        getRatio(readToken(merged, token), mix),
        `${token} on ${fill} over ${ground}`,
      ).toBeGreaterThanOrEqual(TEXT);
    }
  });

  it("the eight presence colours are told apart pairwise", () => {
    const colors = PRESENCE_COLORS.map((key) =>
      readToken(merged, `presence-${key}`),
    );

    for (const [index, first] of colors.entries()) {
      for (const second of colors.slice(index + 1)) {
        expect(getDistance(first, second)).toBeGreaterThanOrEqual(0.05);
      }
    }
  });

  it("sets every document palette token", () => {
    if (theme === "light") {
      return;
    }

    for (const token of [
      ...HIGHLIGHTS.map((key) => `highlight-${key}`),
      ...DOCUMENT_COLORS.flatMap((key) => [
        `document-${key}`,
        `document-${key}-tint`,
      ]),
      ...PRESENCE_COLORS.flatMap((key) => [
        `presence-${key}`,
        `presence-${key}-selection`,
      ]),
      "presence-foreground",
      "callout-info",
      "callout-info-border",
      "callout-warning",
      "callout-warning-border",
      "diff-insert",
      "diff-delete",
      "diff-insert-mark",
      "diff-delete-mark",
      "comment-highlight",
      "comment-highlight-active",
      "table-border",
      "image-backing",
    ]) {
      expect(palette.has(`--${token}`), token).toBe(true);
    }
  });
});

// The chip's text on its fill, WCAG 2 in sRGB, as the comment above the
// label tokens in globals.css gives them.
const LABEL_CHIP_FIGURES = {
  light: {
    gray: 13.34,
    red: 6.8,
    orange: 6.38,
    yellow: 6.38,
    green: 6.49,
    teal: 6.73,
    blue: 7.15,
    purple: 7.39,
  },
  dark: {
    gray: 9.37,
    red: 6.93,
    orange: 6.92,
    yellow: 7.45,
    green: 7.52,
    teal: 7.52,
    blue: 7.29,
    purple: 7.99,
  },
} as const satisfies Record<
  "dark" | "light",
  Record<(typeof LABEL_COLORS)[number], number>
>;

describe("label colours: figures and classes", () => {
  const palettes = { light, dark: new Map([...light, ...dark]) } as const;

  it.each(
    (["light", "dark"] as const).flatMap((theme) =>
      LABEL_COLORS.map((key) => [theme, key] as const),
    ),
  )("%s %s: the chip's figure in globals.css is the real one", (theme, key) => {
    expect(
      getContrast(palettes[theme], `label-${key}-fg`, `label-${key}-bg`),
    ).toBeCloseTo(LABEL_CHIP_FIGURES[theme][key], 2);
  });

  it.each(LABEL_COLORS)(
    "%s: has the dot, the chip's pair and the theme classes",
    (key) => {
      for (const suffix of ["", "-bg", "-fg"]) {
        expect(light.has(`--label-${key}${suffix}`)).toBe(true);
        expect(dark.has(`--label-${key}${suffix}`)).toBe(true);
        expect(globals).toContain(`--color-label-${key}${suffix}: var(`);
      }
    },
  );
});

describe("print", () => {
  it("puts back the light value of every token `.dark` sets", () => {
    expect([...print.keys()].toSorted()).toEqual([...dark.keys()].toSorted());

    for (const [token, value] of print) {
      expect(value, token).toBe(light.get(token));
    }
  });

  it("gives paper the light --foreground and --background under .dark", () => {
    expect(print.get("--foreground")).toBe(light.get("--foreground"));
    expect(print.get("--background")).toBe(light.get("--background"));
    expect(getContrast(print, "foreground", "background")).toBeGreaterThan(15);
  });
});
