// HostConfig for the widget renderer. Unlike react-native-watchos — which
// forwards every mutation to a JSI host object and lets C++ own the tree — this
// renderer keeps the host tree in plain JS. A widget render is one-shot
// (props/state -> tree -> serialize -> exit), so there's no live native
// registry to drive incrementally; we just mutate JS objects and serialize the
// result when the commit settles. That also makes the whole reconciler unit
// testable in bare Node with zero native code.
//
// We deliberately don't import `HostConfig` from `react-reconciler`: the
// generic signature drifts every minor version (0.28 -> 0.29 -> 0.32 each
// rearranged params). The reconciler only ever calls these methods
// positionally, so a loose object is safer than chasing the types.

import type { Container, ElementInstance, Instance, TextInstance } from './types';

// react-reconciler 0.32 (React 19) split the old getCurrentEventPriority into
// get/set/resolve. Lanes are bitmasks: NoEventPriority=0, DefaultEventPriority=32.
// We don't dispatch real events during a one-shot render, so a single
// module-level slot is enough — but resolveUpdatePriority MUST return a real
// lane or requestUpdateLane throws "undefined is not a function".
const NoEventPriority = 0;
const DefaultEventPriority = 32;
let currentUpdatePriority = NoEventPriority;

const g = globalThis as unknown as {
  setTimeout: (cb: () => void, ms?: number) => number;
  clearTimeout: (id: number) => void;
};

/** Strip `children` (React passes it as a prop, but child nodes are tracked
 *  via the reconciler's own append/insert calls — keeping it would duplicate
 *  the subtree and drag non-serializable React elements into props). */
function cleanProps(props: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key in props) {
    if (key === 'children') continue;
    out[key] = props[key];
  }
  return out;
}

function detach(children: Instance[], child: Instance): void {
  const i = children.indexOf(child);
  if (i >= 0) children.splice(i, 1);
}

function insert(
  children: Instance[],
  child: Instance,
  before: Instance | null
): void {
  // Detach first so reorders (append/insert of an already-present node) move
  // it rather than duplicating it.
  detach(children, child);
  if (before == null) {
    children.push(child);
    return;
  }
  const i = children.indexOf(before);
  if (i < 0) children.push(child);
  else children.splice(i, 0, child);
}

export function createHostConfig(): Record<string, unknown> {
  return {
    supportsMutation: true,
    supportsPersistence: false,
    isPrimaryRenderer: true,
    supportsHydration: false,

    createInstance(
      type: string,
      props: Record<string, unknown>,
      rootContainer: Container
    ): ElementInstance {
      return {
        kind: 'element',
        tag: rootContainer.nextTag++,
        type,
        props: cleanProps(props),
        children: [],
      };
    },
    createTextInstance(text: string, rootContainer: Container): TextInstance {
      return { kind: 'text', tag: rootContainer.nextTag++, text };
    },

    appendInitialChild(parent: ElementInstance, child: Instance) {
      parent.children.push(child);
    },
    appendChild(parent: ElementInstance, child: Instance) {
      insert(parent.children, child, null);
    },
    appendChildToContainer(container: Container, child: Instance) {
      insert(container.children, child, null);
    },

    insertBefore(parent: ElementInstance, child: Instance, before: Instance) {
      insert(parent.children, child, before);
    },
    insertInContainerBefore(
      container: Container,
      child: Instance,
      before: Instance
    ) {
      insert(container.children, child, before);
    },

    removeChild(parent: ElementInstance, child: Instance) {
      detach(parent.children, child);
    },
    removeChildFromContainer(container: Container, child: Instance) {
      detach(container.children, child);
    },

    clearContainer(container: Container) {
      container.children.length = 0;
    },

    // 0.32 dropped prepareUpdate and the updatePayload arg from commitUpdate.
    // Signature is now (instance, type, oldProps, newProps, internalHandle).
    // The old 5-arg shape silently swaps oldProps<->newProps so updates forward
    // stale props and the widget never changes.
    commitUpdate(
      instance: ElementInstance,
      _type: string,
      _oldProps: Record<string, unknown>,
      newProps: Record<string, unknown>
    ) {
      instance.props = cleanProps(newProps);
    },
    commitTextUpdate(instance: TextInstance, _oldText: string, newText: string) {
      instance.text = newText;
    },

    finalizeInitialChildren(): boolean {
      return false;
    },
    // Always materialize text as a real text instance (never inline string
    // content) so the serialized tree has a uniform node shape.
    shouldSetTextContent(): boolean {
      return false;
    },

    getRootHostContext() {
      return {};
    },
    getChildHostContext() {
      return {};
    },
    getPublicInstance(instance: Instance): Instance {
      return instance;
    },

    prepareForCommit(): null {
      return null;
    },
    resetAfterCommit() {
      // One-shot render: serialization happens in render.ts after the commit
      // settles, so nothing to flush here.
    },

    preparePortalMount() {},

    now: Date.now,
    scheduleTimeout: g.setTimeout,
    cancelTimeout: g.clearTimeout,
    noTimeout: -1,

    // Priority APIs (0.32). requestUpdateLane calls resolveUpdatePriority
    // synchronously on every update; it must return a real lane.
    getCurrentUpdatePriority(): number {
      return currentUpdatePriority;
    },
    setCurrentUpdatePriority(priority: number) {
      currentUpdatePriority = priority;
    },
    resolveUpdatePriority(): number {
      return currentUpdatePriority !== NoEventPriority
        ? currentUpdatePriority
        : DefaultEventPriority;
    },
    shouldAttemptEagerTransition(): boolean {
      return false;
    },

    // Suspense-on-commit hooks — called during every commit even with no
    // <Suspense> in the tree, so they must exist. We never suspend.
    maySuspendCommit(): boolean {
      return false;
    },
    preloadInstance(): boolean {
      return true;
    },
    startSuspendingCommit() {},
    suspendInstance() {},
    waitForCommitToBeReady(): null {
      return null;
    },

    // Form/transition plumbing. HostTransitionContext is read via readContext();
    // the reconciler writes to its _currentValue slots, so it must be a real
    // object. Any stable reference works as NotPendingTransition.
    NotPendingTransition: null,
    HostTransitionContext: {
      $$typeof: Symbol.for('react.context'),
      Provider: null,
      Consumer: null,
      _currentValue: null,
      _currentValue2: null,
      _threadCount: 0,
      _defaultValue: null,
      _globalName: null,
    },
    resetFormInstance() {},

    // Contract no-ops, irrelevant to a one-shot, non-interactive render.
    commitMount() {},
    detachDeletedInstance() {},
    getInstanceFromNode() {
      return null;
    },
    beforeActiveInstanceBlur() {},
    afterActiveInstanceBlur() {},
    prepareScopeUpdate() {},
    getInstanceFromScope() {
      return null;
    },
  };
}
