// Fallback for hosts without a native text measurer. Estimate just the
// longest line and explicit line breaks when font metrics are unavailable.

/** RN's default font size (sp/dp). */
export const DEFAULT_FONT_SIZE = 14;

/** Average glyph advance as a fraction of font size for a proportional font. */
const GLYPH_ASPECT = 0.55;

/** Line height as a multiple of font size. */
const LINE_HEIGHT = 1.3;

export interface TextMetrics {
  width: number;
  height: number;
}

export function measureText(
  text: string,
  fontSize: number = DEFAULT_FONT_SIZE
): TextMetrics {
  const lines = text.split('\n');
  let longest = 0;
  for (const line of lines) {
    if (line.length > longest) longest = line.length;
  }
  return {
    width: Math.ceil(longest * fontSize * GLYPH_ASPECT),
    height: Math.ceil(lines.length * fontSize * LINE_HEIGHT),
  };
}
