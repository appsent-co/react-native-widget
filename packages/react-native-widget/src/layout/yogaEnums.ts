// Yoga enum values, mirrored as plain numbers. These MUST match Yoga's C
// `YGEnums.h` and the `yoga-layout` npm package (same Yoga source, so the
// numeric values are stable). Mirrored here so the style mapper never imports
// `yoga-layout`, whose WASM cannot run in Hermes.

export const FlexDirection = {
  Column: 0,
  ColumnReverse: 1,
  Row: 2,
  RowReverse: 3,
} as const;

export const Justify = {
  FlexStart: 0,
  Center: 1,
  FlexEnd: 2,
  SpaceBetween: 3,
  SpaceAround: 4,
  SpaceEvenly: 5,
} as const;

export const Align = {
  Auto: 0,
  FlexStart: 1,
  Center: 2,
  FlexEnd: 3,
  Stretch: 4,
  Baseline: 5,
  SpaceBetween: 6,
  SpaceAround: 7,
  SpaceEvenly: 8,
} as const;

export const Wrap = {
  NoWrap: 0,
  Wrap: 1,
  WrapReverse: 2,
} as const;

export const PositionType = {
  Static: 0,
  Relative: 1,
  Absolute: 2,
} as const;

export const Display = {
  Flex: 0,
  None: 1,
} as const;
