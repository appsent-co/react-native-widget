// Estimate a text run's intrinsic size so Yoga can lay out its siblings. Native
// Yoga (via __RNW_YOGA_LAYOUT) has no measure callback across the JSI boundary,
// so a measured leaf must carry a concrete width/height in the IR.
//
// This is deliberately approximate (no font metrics): width ~ chars x fontSize
// x an average glyph-aspect, height ~ fontSize x line-height, honoring explicit
// newlines only. v1 widgets use short labels where this is close enough; the
// adapter further leaves the real TextView wrap_content so the *drawn* text is
// never clipped even when the estimate is off. A native measure callback can
// replace this later for pixel accuracy.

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
