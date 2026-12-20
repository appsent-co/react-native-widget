// Codegen TurboModule spec for the app-side `ReactWidgetCenter` module — the
// `./app` push API a HOST RN app calls to push fresh widget state and trigger an
// OS re-render. `@react-native/codegen` discovers this file by its `Native*`
// filename; a consuming app's build generates the native spec base classes from
// this interface.
//
// APP ISLAND ONLY — never reachable from `./headless` or `.` (the ~30MB widget
// extension). The boundary is enforced structurally by the esbuild island guard
// + the bundle-island lint (scripts/build-widget-bundle.mjs).
import type {TurboModule} from 'react-native';
import {TurboModuleRegistry} from 'react-native';

export interface Spec extends TurboModule {
  /** Replace the persisted widget state wholesale, then reload. */
  setWidgetState(widgetId: string | null, stateJson: string): void;
  /** Shallow-merge a patch into the persisted widget state, then reload. */
  mergeWidgetState(widgetId: string | null, patchJson: string): void;
  /** Read the persisted widget state as a JSON string (null if none). */
  getWidgetState(widgetId: string | null): string | null;
  compareAndRemoveWidgetState(key: string, expectedJson: string): Promise<boolean>;
  mergeWidgetStateAsync(widgetId: string | null, patchJson: string): Promise<void>;
  /** Android NativeEventEmitter lifecycle. iOS has a dedicated RCTEventEmitter. */
  addListener(eventName: string): void;
  removeListeners(count: number): void;
  saveWidgetAsset(name: string, sourceUri: string): Promise<void>;
  getWidgetAsset(name: string): Promise<string | null>;
  removeWidgetAsset(name: string): Promise<void>;
  /** Ask the OS to re-render the widget WITHOUT changing state. */
  reloadWidget(widgetId: string | null): void;
  /** Push a real default-props preview into the launcher's widget picker for
   *  every registered widget. ANDROID-ONLY (15 / API 35+ via setWidgetPreview; a
   *  no-op below 35). No iOS implementation — call via the `publishWidgetPreviews`
   *  wrapper in widgetCenter.ts, which gates on Platform.OS. The OS rate-limits it. */
  publishWidgetPreviews(): void;
  /** DEV-only: stage a freshly-built widget bundle (raw JS source) into the
   *  widget's shared storage so the next render evaluates it. Ignored by release
   *  builds (the staged bundle is only read under DEBUG). Pair with
   *  reloadWidget() to re-render. */
  stageDevBundle(widgetId: string | null, bundleJs: string): void;
  /** DEV-only: stage a freshly-built widget bundle as Hermes BYTECODE, passed
   *  base64-encoded (the bridge can't carry raw binary). The native side decodes
   *  it to raw bytes and writes the SAME staged file `stageDevBundle` writes; the
   *  widget host auto-detects bytecode vs. source from the file magic. Used for
   *  the opt-in dev-bytecode path (measuring the widget host's real memory).
   *  Ignored by release builds. Pair with reloadWidget() to re-render. */
  stageDevBundleBytecode(widgetId: string | null, bytecodeBase64: string): void;
}

export default TurboModuleRegistry.getEnforcing<Spec>('ReactWidgetCenter');
