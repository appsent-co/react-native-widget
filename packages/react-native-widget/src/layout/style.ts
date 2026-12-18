// Map an RN-flavored style object to the resolved, platform-independent Yoga IR.
// Output enums are numbers (yogaEnums.ts); lengths pass through as number | "%" |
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
function readLength(value: unknown): number | string | undefined {
  if (typeof value === 'string' && (value === 'auto' || value.endsWith('%'))) {
    return value;
  }
  return finiteNumber(value);
}

export function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function enumOf(map: Record<string, number>, value: unknown): number | undefined {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(map, value)
    ? map[value]
    : undefined;
}

// Position insets use unprefixed keys. Margin and padding also support a
// shorthand for all edges or a single axis.
function edges(style: StyleRecord, prefix: 'margin' | 'padding' | ''): Edges | undefined {
  const result: Edges = {};
  const add = (edge: keyof Edges, key: string) => {
    const length = readLength(style[key]);
    if (length !== undefined) result[edge] = length;
  };
  if (prefix) {
    add('all', prefix);
    add('horizontal', prefix + 'Horizontal');
    add('vertical', prefix + 'Vertical');
  }
  for (const edge of ['left', 'top', 'right', 'bottom', 'start', 'end'] as const) {
    add(edge, prefix ? prefix + edge[0].toUpperCase() + edge.slice(1) : edge);
  }
  return Object.keys(result).length ? result : undefined;
}

export function styleToYoga(style: StyleRecord | undefined): YogaStyleIR {
  const input = style ?? {};
  const out: YogaStyleIR = {};

  const assign = <K extends keyof YogaStyleIR>(
    key: K,
    value: YogaStyleIR[K] | undefined
  ) => {
    if (value !== undefined) out[key] = value;
  };

  assign('flexDirection', enumOf(FLEX_DIRECTION, input.flexDirection));
  assign('justifyContent', enumOf(JUSTIFY, input.justifyContent));
  assign('alignItems', enumOf(ALIGN, input.alignItems));
  assign('alignSelf', enumOf(ALIGN, input.alignSelf));
  assign('alignContent', enumOf(ALIGN, input.alignContent));
  assign('flexWrap', enumOf(WRAP, input.flexWrap));
  if (input.position === 'absolute') out.positionType = PositionType.Absolute;
  else if (input.position === 'relative') out.positionType = PositionType.Relative;
  if (input.display === 'none') out.display = Display.None;

  // `flex` shorthand (RN semantics): flex:n>0 -> grow n, shrink 1, basis 0.
  const flex = finiteNumber(input.flex);
  if (flex !== undefined && flex > 0) {
    out.flexGrow = flex;
    out.flexShrink = 1;
    out.flexBasis = 0;
  }
  // Explicit longhands win over the shorthand.
  assign('flexGrow', finiteNumber(input.flexGrow));
  assign('flexShrink', finiteNumber(input.flexShrink));
  assign('flexBasis', readLength(input.flexBasis));

  assign('width', readLength(input.width));
  assign('height', readLength(input.height));
  assign('minWidth', readLength(input.minWidth));
  assign('minHeight', readLength(input.minHeight));
  assign('maxWidth', readLength(input.maxWidth));
  assign('maxHeight', readLength(input.maxHeight));
  assign('aspectRatio', finiteNumber(input.aspectRatio));

  assign('margin', edges(input, 'margin'));
  assign('padding', edges(input, 'padding'));
  assign('position', edges(input, ''));

  const gapAll = finiteNumber(input.gap);
  const rowGap = finiteNumber(input.rowGap);
  const columnGap = finiteNumber(input.columnGap);
  if (gapAll !== undefined || rowGap !== undefined || columnGap !== undefined) {
    out.gap = {};
    if (gapAll !== undefined) out.gap.all = gapAll;
    if (rowGap !== undefined) out.gap.row = rowGap;
    if (columnGap !== undefined) out.gap.column = columnGap;
  }

  return out;
}
