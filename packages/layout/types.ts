// Neutral "Yoga IR" that crosses the JS <-> layout-engine boundary. The JS style
// mapper produces it (RN style -> resolved Yoga enums/dimensions); a minimal
// executor consumes it (native Yoga via JSI on-device, the `yoga-layout` npm
// package in Node tests). Keeping the engine minimal and the RN-style
// intelligence in JS lets every platform reuse the same mapper and IR.

/** A length: points (number), percent ("50%"), or "auto". Matches RN style
 *  values, which the mapper mostly passes through unchanged. */
export type Length = number | string;

/** Edges for margin / padding / position insets. Yoga resolves precedence
 *  (specific > horizontal/vertical > all) internally, so the mapper may emit
 *  several and let the executor set them all. */
export interface Edges {
  left?: Length;
  top?: Length;
  right?: Length;
  bottom?: Length;
  start?: Length;
  end?: Length;
  horizontal?: Length;
  vertical?: Length;
  all?: Length;
}

/** Resolved Yoga style for one node. Enums are numbers (see yogaEnums.ts);
 *  dimensions are {@link Length}. Every field is optional — unset means Yoga
 *  default. */
export interface YogaStyleIR {
  flexDirection?: number;
  justifyContent?: number;
  alignItems?: number;
  alignSelf?: number;
  alignContent?: number;
  flexWrap?: number;
  positionType?: number;
  display?: number;

  flexGrow?: number;
  flexShrink?: number;
  flexBasis?: Length;

  width?: Length;
  height?: Length;
  minWidth?: Length;
  minHeight?: Length;
  maxWidth?: Length;
  maxHeight?: Length;
  aspectRatio?: number;

  margin?: Edges;
  padding?: Edges;
  position?: Edges;

  /** Flex gap. `all` sets both axes; row/column override per axis. */
  gap?: { all?: number; row?: number; column?: number };
}

/** Text-measurement payload attached to text leaves when native text
 *  measurement (`YGNodeSetMeasureFunc` with CoreText / StaticLayout) is active. */
export interface TextMeasureIR {
  text: string;
  fontSize: number;
  fontWeight?: string;
  lineHeight?: number;
  numberOfLines?: number;
  fontScale?: number;
}

export interface YogaNodeIR {
  style: YogaStyleIR;
  /** Indices into {@link YogaLayoutInput.nodes}. Empty for leaves. */
  children: number[];
  /** Present on text leaves so the native Yoga executor can attach a real
   *  `YGNodeSetMeasureFunc` (CoreText on iOS / StaticLayout on Android). */
  textMeasure?: TextMeasureIR;
}

export interface YogaLayoutInput {
  /** Index of the root node in {@link nodes}. */
  root: number;
  /** Available size for the root in dp (the widget cell). "auto" = content. */
  width: Length;
  height: Length;
  /** Flat node list; node[i] referenced by index from parents' `children`. */
  nodes: YogaNodeIR[];
}

/** Computed frame in dp, relative to the parent's border-box origin (Yoga bakes
 *  parent padding/margins into this), one per IR node, same order as
 *  {@link YogaLayoutInput.nodes}. */
export interface Frame {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** The single primitive the JS driver calls. Backed by native Yoga (JSI) in
 *  Hermes and by `yoga-layout` in Node tests — same numeric enums, same result. */
export type YogaLayoutFn = (input: YogaLayoutInput) => Frame[];

declare global {
  // eslint-disable-next-line no-var
  var __RNW_YOGA_LAYOUT: YogaLayoutFn | undefined;
  // eslint-disable-next-line no-var
  var __RNW_YOGA_TEXT_MEASURE: boolean | undefined;
}
