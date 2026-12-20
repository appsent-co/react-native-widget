import type { ReactNode } from 'react';

import type { Frame } from '../layout/types';

/** Opaque per-render node identity. Reset to 1 at the start of each render so
 *  the serialized output is deterministic. */
export type Tag = number;

/** RN-style flexbox + visual style. An open record so authors can write any
 *  style key; the typed subset is not pinned. */
export type Style = Record<string, unknown> & {
  textDecorationLine?: 'none' | 'underline' | 'line-through' | 'underline line-through';
};

/** Props common to every widget element. */
export interface CommonProps {
  style?: Style;
  accessibilityHidden?: boolean;
  accessibilityLabel?: string;
  children?: ReactNode;
  /** iOS 18+ WidgetKit Tinted/Accented/StandBy rendering: opt this element
   *  into the accent group (`.widgetAccentable(true)`). Ignored on Android. */
  accentable?: boolean;
}

// Mutable host instances — the reconciler manipulates these in place. The whole
// tree is kept in JS so a finished render can be serialized to a
// runtime-independent payload and handed to the native widget host (RemoteViews
// on Android, a SwiftUI snapshot on iOS).

// The element `type` is an open string (not a closed union) so author packages
// can register new primitives without a type change here. Known authoring
// primitives: 'View' | 'Text' | 'Button' | 'Link' | 'Toggle' | 'Timer' |
// 'Image'. Native adapters dispatch on this string.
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

// Serialized snapshot — plain JSON, no functions, no React internals. This is
// the runtime-independent contract the native adapters consume.

export interface SerializedElement {
  tag: Tag;
  kind: 'element';
  type: string;
  props: Record<string, unknown>;
  children: SerializedNode[];
  /** Yoga-computed frame (dp), relative to the parent. Added by the layout
   *  pass; absent until then. The native adapter places by this. */
  layout?: Frame;
}

export interface SerializedText {
  tag: Tag;
  kind: 'text';
  text: string;
  layout?: Frame;
}

export type SerializedNode = SerializedElement | SerializedText;
