// The WCAG 2 contrast walk of ticket dark-theme/06: every visible text node
// of the page, its text colour against the background it is really drawn on.
// `measureContrast` runs inside the page (page.evaluate), so it is one
// self-contained function: no import, no outer helper.

type ContrastNode = {
  background: string;
  color: string;
  element: string;
  ratio: number;
  required: number;
  text: string;
};

// A measured text node, for the test's own checks of what the walk reached:
// the text, the `data-slot` of its nearest marked ancestor, and whether it
// stands inside an element marked `aria-current="true"` (a chosen list row).
type MeasuredText = {
  isCurrent: boolean;
  slot: string | null;
  text: string;
};

type ContrastReport = {
  // The colour <body> is drawn on, as hex (the print run reads it).
  bodyBackground: string;
  // Text nodes measured on this call (each node once per page load).
  checked: number;
  // Hidden under a painted box (a dialog, its overlay, a sticky header) or
  // clipped away by a scroll area: not measured on this call.
  covered: number;
  // Inside a disabled control, or a hidden separator glyph: WCAG 1.4.3
  // exempts inactive components and pure decoration.
  exempt: number;
  failures: ContrastNode[];
  lowest: ContrastNode | null;
  measured: MeasuredText[];
  // Drawn over a background image or gradient: no single colour to measure.
  skipped: number;
};

const measureContrast = (): ContrastReport => {
  type Rgba = [number, number, number, number];

  const scope = window as unknown as { __contrastSeen?: WeakSet<Text> };
  const seen = (scope.__contrastSeen ??= new WeakSet<Text>());
  const canvas = document.createElement("canvas");

  canvas.width = 1;
  canvas.height = 1;
  const context = canvas.getContext("2d", { willReadFrequently: true });

  const clip = (value: number): number => Math.min(1, Math.max(0, value));
  // Linear sRGB to the gamma-encoded channel (0..1).
  const encode = (value: number): number => {
    const linear = clip(value);

    return linear <= 0.0031308
      ? 12.92 * linear
      : 1.055 * Math.pow(linear, 1 / 2.4) - 0.055;
  };
  const decode = (value: number): number =>
    value <= 0.04045 ? value / 12.92 : Math.pow((value + 0.055) / 1.055, 2.4);

  const number = (token: string | undefined, percentScale: number): number => {
    if (token === undefined || token === "none") return 0;
    if (token.endsWith("%")) return (parseFloat(token) / 100) * percentScale;

    return parseFloat(token);
  };

  const fromOklab = (
    l: number,
    a: number,
    b: number,
  ): [number, number, number] => {
    const lPrime = l + 0.3963377774 * a + 0.2158037573 * b;
    const mPrime = l - 0.1055613458 * a - 0.0638541728 * b;
    const sPrime = l - 0.0894841775 * a - 1.291485548 * b;
    const lc = lPrime ** 3;
    const mc = mPrime ** 3;
    const sc = sPrime ** 3;

    return [
      encode(4.0767416621 * lc - 3.3077115913 * mc + 0.2309699292 * sc),
      encode(-1.2684380046 * lc + 2.6097574011 * mc - 0.3413193965 * sc),
      encode(-0.0041960863 * lc - 0.7034186147 * mc + 1.707614701 * sc),
    ];
  };

  const cache = new Map<string, Rgba>();

  // A computed colour as gamma-encoded sRGB 0..1 and alpha. Chromium keeps
  // oklch / oklab / color() as written, so those are converted exactly; any
  // other syntax goes through a 1px canvas.
  const parse = (css: string): Rgba => {
    const cached = cache.get(css);

    if (cached !== undefined) return cached;
    let result: Rgba = [0, 0, 0, 0];
    const match = /^([a-z]+)\((.*)\)$/u.exec(css.trim());

    if (css === "transparent") {
      result = [0, 0, 0, 0];
    } else if (match !== null) {
      const [, name, body = ""] = match;
      const [channels = "", alphaPart] = body.split("/");
      const parts = channels.replace(/,/gu, " ").trim().split(/\s+/u);
      let alpha = alphaPart === undefined ? 1 : number(alphaPart.trim(), 1);

      if (name === "rgb" || name === "rgba") {
        if (parts.length === 4) alpha = number(parts[3], 1);
        result = [
          number(parts[0], 255) / 255,
          number(parts[1], 255) / 255,
          number(parts[2], 255) / 255,
          alpha,
        ];
      } else if (name === "oklch") {
        const l = number(parts[0], 1);
        const c = number(parts[1], 0.4);
        const h = (number(parts[2], 1) * Math.PI) / 180;
        const [r, g, b] = fromOklab(l, c * Math.cos(h), c * Math.sin(h));

        result = [r, g, b, alpha];
      } else if (name === "oklab") {
        const [r, g, b] = fromOklab(
          number(parts[0], 1),
          number(parts[1], 0.4),
          number(parts[2], 0.4),
        );

        result = [r, g, b, alpha];
      } else if (name === "color" && parts[0] === "srgb") {
        result = [
          clip(number(parts[1], 1)),
          clip(number(parts[2], 1)),
          clip(number(parts[3], 1)),
          alpha,
        ];
      } else if (context !== null) {
        context.clearRect(0, 0, 1, 1);
        context.fillStyle = "#000";
        context.fillStyle = css;
        context.fillRect(0, 0, 1, 1);
        const data = context.getImageData(0, 0, 1, 1).data;

        result = [
          (data[0] ?? 0) / 255,
          (data[1] ?? 0) / 255,
          (data[2] ?? 0) / 255,
          (data[3] ?? 0) / 255,
        ];
      }
    }
    cache.set(css, result);

    return result;
  };

  const over = (top: Rgba, below: Rgba): Rgba => {
    const alpha = top[3];

    return [
      top[0] * alpha + below[0] * (1 - alpha),
      top[1] * alpha + below[1] * (1 - alpha),
      top[2] * alpha + below[2] * (1 - alpha),
      1,
    ];
  };

  const luminance = (color: Rgba): number =>
    0.2126 * decode(color[0]) +
    0.7152 * decode(color[1]) +
    0.0722 * decode(color[2]);

  const hex = (color: Rgba): string =>
    `#${color
      .slice(0, 3)
      .map((channel) =>
        Math.round(clip(channel) * 255)
          .toString(16)
          .padStart(2, "0"),
      )
      .join("")}`;

  const describe = (element: Element): string => {
    const classes =
      typeof element.className === "string"
        ? element.className.trim().split(/\s+/u).slice(0, 4).join(".")
        : "";

    return `${element.tagName.toLowerCase()}${classes === "" ? "" : `.${classes}`}`;
  };

  // The colour the element's box is drawn on: its own background and its
  // ancestors' stacked from the first opaque one up. `null` when an image or
  // a gradient lies in between.
  const backgroundOf = (element: Element): Rgba | null => {
    const layers: Rgba[] = [];
    let current: Element | null = element;

    while (current !== null) {
      const style = getComputedStyle(current);

      if (style.backgroundImage !== "none") return null;
      const color = parse(style.backgroundColor);

      if (color[3] > 0) layers.push(color);
      if (color[3] >= 0.999) break;
      current = current.parentElement;
    }

    // Nothing opaque up to <html>: the page canvas, white in a light scheme
    // and Chromium's dark canvas in a dark one.
    let base: Rgba =
      current === null
        ? getComputedStyle(document.documentElement).colorScheme.includes(
            "dark",
          )
          ? [0x12 / 255, 0x12 / 255, 0x12 / 255, 1]
          : [1, 1, 1, 1]
        : (layers.pop() ?? [1, 1, 1, 1]);

    for (let index = layers.length - 1; index >= 0; index -= 1) {
      const layer = layers[index];

      if (layer !== undefined) base = over(layer, base);
    }

    return base;
  };

  // The opacity of the element and its ancestors multiplied.
  const opacityOf = (element: Element): number => {
    let value = 1;

    for (
      let current: Element | null = element;
      current !== null;
      current = current.parentElement
    ) {
      value *= parseFloat(getComputedStyle(current).opacity);
    }

    return value;
  };

  // Whether a box paints anything that would hide text under it: a
  // background colour that is not fully transparent, or a background image,
  // on the element or on its ::before / ::after. A transparent layer (a
  // link's `::after` stretched over a whole tile, a wrapper that only takes
  // the pointer) paints nothing, so text under it is still seen.
  const isPainted = (element: Element): boolean =>
    [null, "::before", "::after"].some((pseudo) => {
      const style = getComputedStyle(element, pseudo);

      if (pseudo !== null && style.content === "none") return false;

      return (
        style.backgroundImage !== "none" || parse(style.backgroundColor)[3] > 0
      );
    });

  // Whether an ancestor that clips its overflow (a scroll area) leaves the
  // point outside its box, so the text is not drawn there.
  const isClipped = (element: Element, x: number, y: number): boolean => {
    for (
      let current = element.parentElement;
      current !== null && current !== document.documentElement;
      current = current.parentElement
    ) {
      const style = getComputedStyle(current);

      if (style.overflowX === "visible" && style.overflowY === "visible") {
        continue;
      }
      const box = current.getBoundingClientRect();

      if (x < box.left || x > box.right || y < box.top || y > box.bottom) {
        return true;
      }
    }

    return false;
  };

  // Whether the text's element is hidden at a point: clipped by a scroll
  // area, or, walking the hit-test stack from the top, a painted box comes
  // before the element (or one of its ancestors or descendants).
  const isCovered = (element: Element, x: number, y: number): boolean => {
    if (isClipped(element, x, y)) return true;
    for (const layer of document.elementsFromPoint(x, y)) {
      if (layer.contains(element) || element.contains(layer)) return false;
      if (isPainted(layer)) return true;
    }

    return true;
  };

  const report: ContrastReport = {
    bodyBackground: hex(backgroundOf(document.body) ?? [0, 0, 0, 0]),
    checked: 0,
    covered: 0,
    exempt: 0,
    failures: [],
    lowest: null,
    measured: [],
    skipped: 0,
  };
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const range = document.createRange();

  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const text = node as Text;
    const content = (text.textContent ?? "").replace(/\s+/gu, " ").trim();
    const element = text.parentElement;

    if (content === "" || element === null || seen.has(text)) continue;
    if (
      element.closest("script, style, noscript, template, title") !== null ||
      !element.checkVisibility({
        opacityProperty: true,
        visibilityProperty: true,
      })
    ) {
      continue;
    }

    range.selectNodeContents(text);
    const rect = Array.from(range.getClientRects()).find(
      (box) =>
        box.width > 1 &&
        box.height > 1 &&
        box.right > 0 &&
        box.bottom > 0 &&
        box.left < window.innerWidth &&
        box.top < window.innerHeight,
    );

    // Off screen, or a visually hidden (sr-only) text of one pixel.
    if (rect === undefined) continue;
    const style = getComputedStyle(element);
    const x = Math.min(
      window.innerWidth - 1,
      Math.max(0, rect.left + rect.width / 2),
    );
    const y = Math.min(
      window.innerHeight - 1,
      Math.max(0, rect.top + rect.height / 2),
    );
    // Covered by something painted (a modal's overlay, a dialog, a sticky
    // header) or clipped by a scroll area; text that takes no pointer (a
    // caret's name) is not in the hit-test stack, so it is not tested.
    if (style.pointerEvents !== "none" && isCovered(element, x, y)) {
      report.covered += 1;
      continue;
    }
    seen.add(text);
    if (
      element.closest(
        ":disabled, [aria-disabled=true], [data-disabled]:not([data-disabled=false])",
      ) !== null
    ) {
      report.exempt += 1;
      continue;
    }
    // A separator glyph hidden from assistive technology (the breadcrumb's
    // "/") is pure decoration, which WCAG 1.4.3 exempts too.
    if (
      /^[/·•›|—–-]+$/u.test(content) &&
      element.closest("[aria-hidden=true]") !== null
    ) {
      report.exempt += 1;
      continue;
    }

    const background = backgroundOf(element);

    if (background === null) {
      report.skipped += 1;
      continue;
    }
    const color = parse(style.color);
    const alpha = color[3] * opacityOf(element);

    if (alpha <= 0) continue;
    const drawn = over([color[0], color[1], color[2], alpha], background);
    const light = Math.max(luminance(drawn), luminance(background));
    const dark = Math.min(luminance(drawn), luminance(background));
    const ratio = (light + 0.05) / (dark + 0.05);
    const size = parseFloat(style.fontSize);
    const weight = parseFloat(style.fontWeight);
    const isLarge = size >= 24 || (size >= 18.66 && weight >= 700);
    const measured: ContrastNode = {
      background: hex(background),
      color: hex(drawn),
      element: describe(element),
      ratio: Math.round(ratio * 100) / 100,
      required: isLarge ? 3 : 4.5,
      text: content.slice(0, 60),
    };

    report.checked += 1;
    report.measured.push({
      isCurrent: element.closest("[aria-current=true]") !== null,
      slot: element.closest("[data-slot]")?.getAttribute("data-slot") ?? null,
      text: content,
    });
    if (report.lowest === null || ratio < report.lowest.ratio) {
      report.lowest = measured;
    }
    if (ratio < measured.required) report.failures.push(measured);
  }

  return report;
};

// Forgets which text nodes were measured on this page, so the next walk
// measures them again: a node that only changed colour (a list row once it
// is chosen) keeps its Text node and would otherwise be skipped. Runs inside
// the page.
const forgetMeasuredText = (): void => {
  const scope = window as unknown as { __contrastSeen?: WeakSet<Text> };

  delete scope.__contrastSeen;
};

export {
  type ContrastNode,
  type ContrastReport,
  forgetMeasuredText,
  measureContrast,
  type MeasuredText,
};
