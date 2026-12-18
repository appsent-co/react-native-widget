// The single color resolver shared by both platforms. Every color input is
// resolved here to one canonical form so each native side reads the identical
// value with no parser of its own:
//
//   CANONICAL FORM:  "rgba(r,g,b,a)"   r,g,b ints 0-255   a float 0-1
//   (e.g. "rgba(255,0,0,0.502)")
//
// Resolution runs before serialization (see serialize.ts), so the node tree that
// crosses to native already carries canonical rgba strings. The native style
// readers recognise only `rgba(r,g,b,a)` and need no hex/named/alpha-order logic,
// which keeps the two platforms byte-for-byte in agreement.
//
// Unknown / invalid colors resolve to `undefined`; the caller drops the key, so a
// bad color sets no color on either platform.

/** Style keys whose values are colors and must be resolved to canonical rgba.
 *  Layout keys are handled elsewhere and left untouched. */
const COLOR_KEYS = new Set([
  'backgroundColor',
  'color',
  'borderColor',
  'borderTopColor',
  'borderRightColor',
  'borderBottomColor',
  'borderLeftColor',
  'tintColor',
  'shadowColor',
]);

// Named-color table, all resolved to fixed sRGB rgba so both platforms agree
// byte-for-byte (rather than using platform-adaptive system colors that differ
// between light/dark or across OSes). 'transparent' and 'clear' both map to
// fully-transparent black.
const NAMED: Record<string, [number, number, number, number]> = {
  transparent: [0, 0, 0, 0],
  clear: [0, 0, 0, 0],
  black: [0, 0, 0, 1],
  white: [255, 255, 255, 1],
  red: [255, 0, 0, 1],
  green: [0, 128, 0, 1], // CSS-named "green" is sRGB 0x008000 (NOT 0x00FF00 — that is "lime")
  blue: [0, 0, 255, 1],
  gray: [128, 128, 128, 1],
  grey: [128, 128, 128, 1],
  yellow: [255, 255, 0, 1],
  cyan: [0, 255, 255, 1],
  aqua: [0, 255, 255, 1],
  magenta: [255, 0, 255, 1],
  fuchsia: [255, 0, 255, 1],
  lime: [0, 255, 0, 1],
  maroon: [128, 0, 0, 1],
  navy: [0, 0, 128, 1],
  olive: [128, 128, 0, 1],
  purple: [128, 0, 128, 1],
  silver: [192, 192, 192, 1],
  teal: [0, 128, 128, 1],
  orange: [255, 165, 0, 1],
  pink: [255, 192, 203, 1],
  brown: [165, 42, 42, 1],
  darkgray: [169, 169, 169, 1],
  darkgrey: [169, 169, 169, 1],
  lightgray: [211, 211, 211, 1],
  lightgrey: [211, 211, 211, 1],
};

/** Clamp + round a 0-255 channel to an integer. */
function clamp255(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(255, Math.round(n)));
}

/** Round alpha to 3 decimals so e.g. 128/255 -> 0.502. */
function roundAlpha(a: number): number {
  if (!Number.isFinite(a)) return 1;
  const clamped = Math.max(0, Math.min(1, a));
  return Math.round(clamped * 1000) / 1000;
}

/** Compose the canonical rgba string. */
function rgba(r: number, g: number, b: number, a: number): string {
  return `rgba(${clamp255(r)},${clamp255(g)},${clamp255(b)},${roundAlpha(a)})`;
}

/** Parse a #-prefixed hex color. Handles:
 *    #RGB     -> expand each nibble (short-hex)
 *    #RRGGBB  -> opaque
 *    #RRGGBBAA-> alpha LAST (React Native convention)
 *  Returns canonical rgba or undefined for malformed hex. */
function parseHex(hex: string): string | undefined {
  let s = hex;
  if (s.length === 3) {
    s = s[0] + s[0] + s[1] + s[1] + s[2] + s[2];
  } else if (s.length === 4) {
    // #RGBA short-hex (alpha last), expand each nibble.
    s = s[0] + s[0] + s[1] + s[1] + s[2] + s[2] + s[3] + s[3];
  }
  if (!/^[0-9a-fA-F]+$/.test(s)) return undefined;
  if (s.length === 6) {
    const v = parseInt(s, 16);
    return rgba((v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff, 1);
  }
  if (s.length === 8) {
    // #RRGGBBAA — alpha LAST. Use unsigned shifts so bit 31 is safe.
    const v = parseInt(s, 16);
    return rgba(
      (v >>> 24) & 0xff,
      (v >>> 16) & 0xff,
      (v >>> 8) & 0xff,
      (v & 0xff) / 255
    );
  }
  return undefined;
}

/** Parse an rgb()/rgba() functional string and normalise to canonical rgba.
 *  Accepts integer or float channels and an optional alpha; channels outside
 *  0-255 / alpha outside 0-1 are clamped. Returns undefined if malformed. */
function parseFunctional(input: string): string | undefined {
  const m = input.match(
    /^rgba?\(\s*([-\d.]+)\s*,\s*([-\d.]+)\s*,\s*([-\d.]+)\s*(?:,\s*([-\d.]+)\s*)?\)$/i
  );
  if (!m) return undefined;
  const r = Number(m[1]);
  const g = Number(m[2]);
  const b = Number(m[3]);
  const a = m[4] === undefined ? 1 : Number(m[4]);
  if ([r, g, b, a].some((n) => Number.isNaN(n))) return undefined;
  return rgba(r, g, b, a);
}

/**
 * Resolve any supported color input to the canonical `rgba(r,g,b,a)` string.
 * Returns `undefined` for unknown/invalid input; the caller drops the key.
 */
export function resolveColor(input: unknown): string | undefined {
  if (typeof input !== 'string') return undefined;
  const raw = input.trim();
  if (raw.length === 0) return undefined;

  if (raw[0] === '#') {
    return parseHex(raw.slice(1));
  }
  if (/^rgba?\(/i.test(raw)) {
    return parseFunctional(raw);
  }
  const named = NAMED[raw.toLowerCase()];
  if (named) return rgba(named[0], named[1], named[2], named[3]);

  return undefined;
}

/**
 * Resolve every color-valued key in a style object to canonical rgba. Returns a
 * new object (does not mutate the input). Non-color keys pass through untouched;
 * a color key whose value resolves to undefined is dropped.
 */
export function resolveStyle(
  style: Record<string, unknown>
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key in style) {
    if (COLOR_KEYS.has(key)) {
      const resolved = resolveColor(style[key]);
      if (resolved !== undefined) out[key] = resolved;
      // else: drop the key (invalid color -> no color).
      continue;
    }
    out[key] = style[key];
  }
  return out;
}
