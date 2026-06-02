// Map an RN-flavored style object to the resolved Yoga IR. This is the
// platform-independent layout intelligence (the iOS path reuses it). Output
// enums are numbers (yogaEnums.ts); lengths pass through as number | "%" |
// "auto"; shorthand margins/paddings expand to Yoga edges.

import {
  Align,
  Display,
  FlexDirection,
  Justify,
  PositionType,
  Wrap,
} from './yogaEnums';
import type { Edges, YogaStyleIR } from './types';

type StyleRecord = Record<string, unknown>;

const FLEX_DIRECTION: Record<string, number> = {
  column: FlexDirection.Column,
  'column-reverse': FlexDirection.ColumnReverse,
  row: FlexDirection.Row,
  'row-reverse': FlexDirection.RowReverse,
};

const JUSTIFY: Record<string, number> = {
  'flex-start': Justify.FlexStart,
  center: Justify.Center,
  'flex-end': Justify.FlexEnd,
  'space-between': Justify.SpaceBetween,
  'space-around': Justify.SpaceAround,
  'space-evenly': Justify.SpaceEvenly,
};

const ALIGN: Record<string, number> = {
  auto: Align.Auto,
  'flex-start': Align.FlexStart,
  center: Align.Center,
  'flex-end': Align.FlexEnd,
  stretch: Align.Stretch,
  baseline: Align.Baseline,
  'space-between': Align.SpaceBetween,
  'space-around': Align.SpaceAround,
  'space-evenly': Align.SpaceEvenly,
};

const WRAP: Record<string, number> = {
  nowrap: Wrap.NoWrap,
  wrap: Wrap.Wrap,
  'wrap-reverse': Wrap.WrapReverse,
};

/** Accept a length the way RN does: number (dp), "<n>%", or "auto". Anything
 *  else is ignored (returns undefined). */
function len(value: unknown): number | string | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && (value === 'auto' || value.endsWith('%'))) {
    return value;
  }
  return undefined;
}

function num(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function enumOf(map: Record<string, number>, value: unknown): number | undefined {
  return typeof value === 'string' && value in map ? map[value] : undefined;
}

/** Build an Edges object for a property family (e.g. "margin"). Reads
 *  `<base>`, `<base>Horizontal/Vertical`, and `<base>Left/Top/Right/Bottom`
 *  plus `<base>Start/End`. */
function edges(s: StyleRecord, base: string): Edges | undefined {
  const e: Edges = {};
  const set = (k: keyof Edges, raw: unknown) => {
    const v = len(raw);
    if (v !== undefined) e[k] = v;
  };
  set('all', s[base]);
  set('horizontal', s[`${base}Horizontal`]);
  set('vertical', s[`${base}Vertical`]);
  set('left', s[`${base}Left`]);
  set('top', s[`${base}Top`]);
  set('right', s[`${base}Right`]);
  set('bottom', s[`${base}Bottom`]);
  set('start', s[`${base}Start`]);
  set('end', s[`${base}End`]);
  return Object.keys(e).length > 0 ? e : undefined;
}

/** Position insets live as top-level style keys (left/top/right/bottom/...). */
function positionEdges(s: StyleRecord): Edges | undefined {
  const e: Edges = {};
  const set = (k: keyof Edges, raw: unknown) => {
    const v = len(raw);
    if (v !== undefined) e[k] = v;
  };
  set('left', s.left);
  set('top', s.top);
  set('right', s.right);
  set('bottom', s.bottom);
  set('start', s.start);
  set('end', s.end);
  return Object.keys(e).length > 0 ? e : undefined;
}

export function styleToYoga(style: StyleRecord | undefined): YogaStyleIR {
  const s = style ?? {};
  const out: YogaStyleIR = {};

  const assign = <K extends keyof YogaStyleIR>(
    key: K,
    value: YogaStyleIR[K] | undefined
  ) => {
    if (value !== undefined) out[key] = value;
  };

  assign('flexDirection', enumOf(FLEX_DIRECTION, s.flexDirection));
  assign('justifyContent', enumOf(JUSTIFY, s.justifyContent));
  assign('alignItems', enumOf(ALIGN, s.alignItems));
  assign('alignSelf', enumOf(ALIGN, s.alignSelf));
  assign('alignContent', enumOf(ALIGN, s.alignContent));
  assign('flexWrap', enumOf(WRAP, s.flexWrap));
  if (s.position === 'absolute') out.positionType = PositionType.Absolute;
  else if (s.position === 'relative') out.positionType = PositionType.Relative;
  if (s.display === 'none') out.display = Display.None;

  // `flex` shorthand (RN semantics): flex:n>0 -> grow n, shrink 1, basis 0.
  const flex = num(s.flex);
  if (flex !== undefined && flex > 0) {
    out.flexGrow = flex;
    out.flexShrink = 1;
    out.flexBasis = 0;
  }
  // Explicit longhands win over the shorthand.
  assign('flexGrow', num(s.flexGrow));
  assign('flexShrink', num(s.flexShrink));
  assign('flexBasis', len(s.flexBasis));

  assign('width', len(s.width));
  assign('height', len(s.height));
  assign('minWidth', len(s.minWidth));
  assign('minHeight', len(s.minHeight));
  assign('maxWidth', len(s.maxWidth));
  assign('maxHeight', len(s.maxHeight));
  assign('aspectRatio', num(s.aspectRatio));

  assign('margin', edges(s, 'margin'));
  assign('padding', edges(s, 'padding'));
  assign('position', positionEdges(s));

  const gapAll = num(s.gap);
  const rowGap = num(s.rowGap);
  const columnGap = num(s.columnGap);
  if (gapAll !== undefined || rowGap !== undefined || columnGap !== undefined) {
    out.gap = {};
    if (gapAll !== undefined) out.gap.all = gapAll;
    if (rowGap !== undefined) out.gap.row = rowGap;
    if (columnGap !== undefined) out.gap.column = columnGap;
  }

  return out;
}
