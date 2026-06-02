import type { ReactNode } from 'react';

import type { Frame } from './layout/types';

/** Opaque per-render node identity. Reset to 1 at the start of each render so
 *  the serialized output is deterministic (handy for tests + diffing). */
export type Tag = number;

/** RN-style flexbox + visual style. Phase 1 feeds this to Yoga; for now it's an
 *  open record so authors can write the styles they expect without us having
 *  pinned the typed subset yet. */
export type Style = Record<string, unknown>;

/** Props common to every widget element. */
export interface CommonProps {
  style?: Style;
  children?: ReactNode;
}

// ---------------------------------------------------------------------------
// Mutable host instances — the reconciler manipulates these in place. Unlike
// react-native-watchos (where C++ owns the tree and JS holds only integer
// tags), the widget renderer keeps the whole tree in JS so a finished render
// can be serialized to a runtime-independent payload and handed to the native
// widget host (RemoteViews on Android, later a SwiftUI snapshot on iOS).
// ---------------------------------------------------------------------------

export interface ElementInstance {
  kind: 'element';
  tag: Tag;
  type: string;
  props: Record<string, unknown>;
  children: Instance[];
}

export interface TextInstance {
  kind: 'text';
  tag: Tag;
  text: string;
}

export type Instance = ElementInstance | TextInstance;

/** Root holder. `nextTag` lives here so tag allocation is scoped to one render
 *  (the reconciler passes the root container to createInstance). */
export interface Container {
  children: Instance[];
  nextTag: Tag;
}

// ---------------------------------------------------------------------------
// Serialized snapshot — plain JSON, no functions, no React internals. This is
// the contract the native adapters consume. Keeping it runtime-independent is
// cheap insurance for the deferred iOS path (it consumes the same payload).
// ---------------------------------------------------------------------------

export interface SerializedElement {
  tag: Tag;
  kind: 'element';
  type: string;
  props: Record<string, unknown>;
  children: SerializedNode[];
  /** Yoga-computed frame (dp), relative to the parent. Added by the layout pass
   *  (src/layout); absent until then. The native adapter places by this. */
  layout?: Frame;
}

export interface SerializedText {
  tag: Tag;
  kind: 'text';
  text: string;
  layout?: Frame;
}

export type SerializedNode = SerializedElement | SerializedText;
