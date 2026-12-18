// React creates a fresh host tree for each widget render. Keep the loose
// HostConfig type private because the reconciler and its types differ.
import { createContext } from 'react';
import { DefaultEventPriority } from 'react-reconciler/constants';
import type { Container, ElementInstance, Instance, TextInstance } from './types';

// The installed reconciler types omit NoEventPriority.
const NoEventPriority = 0;
let currentUpdatePriority = NoEventPriority;

const g = globalThis as unknown as {
  setTimeout: (cb: () => void, ms?: number) => number;
  clearTimeout: (id: number) => void;
};

/** Strip `children` (React passes it as a prop, but child nodes are tracked
 *  via the reconciler's own append/insert calls — keeping it would duplicate
 *  the subtree and drag non-serializable React elements into props). */
function cleanProps(props: Record<string, unknown>): Record<string, unknown> {
  const { children, ...hostProps } = props;
  return hostProps;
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

    // requestUpdateLane calls resolveUpdatePriority synchronously on every
    // update; it must return a real lane.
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

    // A snapshot render has no originating browser event or async commit.
    trackSchedulerEvent() {},
    resolveEventType: () => null,
    resolveEventTimeStamp: () => -1,
    maySuspendCommitOnUpdate: () => false,
    maySuspendCommitInSyncRender: () => false,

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

    NotPendingTransition: null,
    HostTransitionContext: createContext(null),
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
