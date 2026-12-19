// ╔══════════════════════════════════════════════════════════════════════════╗
// ║  APP ISLAND ONLY — never imported by headless.ts / index.ts / abi.ts.       ║
// ║                                                                            ║
// ║  Ergonomic JS client of the `ReactWidgetCenter` TurboModule (codegen spec   ║
// ║  in ./NativeReactWidgetCenter.ts): the app-side refresh API the host RN     ║
// ║  app calls to push fresh state into a widget and ask the OS to re-render.   ║
// ║  Runs in the FULL RN app process (where TurboModules exist) — NOT in the     ║
// ║  ~30MB headless widget extension. Reachable ONLY from src/app.ts (./app).   ║
// ║                                                                            ║
// ║  The boundary is enforced STRUCTURALLY:                                     ║
// ║    1. scripts/build-widget-bundle.mjs marks ./app (+ this module + the spec)║
// ║       external, so it can NEVER enter widget.bundle.js.                      ║
// ║    2. test/bundle-island.test.mjs greps the built bundle for the            ║
// ║       ReactWidgetCenter symbols and FAILS CI on a leak.                      ║
// ╚══════════════════════════════════════════════════════════════════════════╝
import {Platform, TurboModuleRegistry} from 'react-native';
import type {Spec} from './NativeReactWidgetCenter';

/** Opaque, JSON-serializable state a widget renders from. */
export type WidgetState = Record<string, unknown>;

const NAME = 'ReactWidgetCenter';

/** Resolve the `ReactWidgetCenter` TurboModule, or null when absent (outside an
 *  RN app, in tests, or when the host app has not linked the native module).
 *  Never throws. */
function getModule(): Spec | null {
  return TurboModuleRegistry.get<Spec>(NAME) ?? null;
}

/** Throw a clear, actionable error when the native side is unavailable, so the
 *  public functions never silently no-op on a misconfigured app. */
export function requireModule(): Spec {
  const mod = getModule();
  if (!mod) {
    throw new Error(
      `[react-native-widget] ReactWidgetCenter native module is not available. ` +
        `The './app' push API runs in the host RN app process only (not the ` +
        `headless widget extension), and requires the ReactWidgetCenter native ` +
        `module to be linked. Run Expo prebuild and rebuild the native app. ` +
        `Android uses React Native autolinking and iOS uses RNWidgetReactCenter.`
    );
  }
  return mod;
}

/** Replace all shared state, including namespaces. widgetId only scopes the reload. */
export function setWidgetState(state: WidgetState, widgetId: string | null = null): void {
  requireModule().setWidgetState(widgetId, JSON.stringify(state));
}

/** Shallow-merge into shared state. A null value deletes its top-level key. */
export function mergeWidgetState(patch: WidgetState, widgetId: string | null = null): void {
  requireModule().mergeWidgetState(widgetId, JSON.stringify(patch));
}

/** Read a widget's current persisted state, or `null` if none has been set. */
export function getWidgetState(widgetId: string | null = null): WidgetState | null {
  const json = requireModule().getWidgetState(widgetId);
  if (json == null) return null;
  try {
    const parsed: unknown = JSON.parse(json);
    if (parsed && typeof parsed === 'object') return parsed as WidgetState;
  } catch {
    // A malformed blob is treated as "no state" rather than throwing into the
    // caller's render path.
  }
  return null;
}

/** Ask the OS to re-render the widget WITHOUT mutating its state. */
export function reloadWidget(widgetId: string | null = null): void {
  requireModule().reloadWidget(widgetId);
}

/** Push a real default-props preview into the launcher's widget picker for every
 *  registered widget, so the gallery shows the actual render instead of a static
 *  placeholder. ANDROID-ONLY: Android 15 / API 35+ pushes a live preview via
 *  `setWidgetPreview`; below 35 the picker falls back to the provider's
 *  `previewImage`/`previewLayout`. A no-op on iOS (which renders its WidgetKit
 *  gallery preview live, and whose native module has no such method) — the
 *  early return here keeps the public API a safe cross-platform call. Call once
 *  after the app initializes; the OS rate-limits it. */
export function publishWidgetPreviews(): void {
  // The iOS ReactWidgetCenter native module does not implement this method, so
  // returning early avoids a "not a function" throw for cross-platform callers.
  if (Platform.OS !== 'android') return;
  requireModule().publishWidgetPreviews();
}

/** DEV-only: stage a freshly-built widget bundle (raw JS source) into the
 *  widget's shared storage so the next render evaluates it instead of the
 *  embedded bundle. The native side only READS the staged bundle in DEBUG
 *  builds, so this is inert in release. Pair with `reloadWidget()` to re-render
 *  immediately — `enableWidgetHotReload` does exactly that. */
export function stageDevBundle(bundleJs: string, widgetId: string | null = null): void {
  requireModule().stageDevBundle(widgetId, bundleJs);
}

/** DEV-only: stage a freshly-built widget bundle as Hermes BYTECODE. The bytes
 *  are passed base64-encoded (the RN bridge can't carry raw binary); the native
 *  side decodes them and writes the SAME staged file as `stageDevBundle`, which
 *  the widget host auto-detects as bytecode by its file magic. Used for the
 *  opt-in dev-bytecode path (`enableWidgetHotReload({ bytecode: true })`) so you
 *  can measure the widget host's real memory without the source parse/compile
 *  transient. Inert in release. Pair with `reloadWidget()` to re-render. */
export function stageDevBundleBytecode(bytecodeBase64: string, widgetId: string | null = null): void {
  requireModule().stageDevBundleBytecode(widgetId, bytecodeBase64);
}

/** True when the `ReactWidgetCenter` native module is linked and reachable.
 *  Apps can branch on this to degrade gracefully. */
export function isWidgetCenterAvailable(): boolean {
  return getModule() != null;
}

/** Atomically consume a previously read JSON value. False if missing or changed. */
export async function compareAndRemoveWidgetState(key: string, expected: unknown): Promise<boolean> {
  const json = JSON.stringify(expected);
  if (json === undefined) throw new TypeError('Expected a JSON value');
  return requireModule().compareAndRemoveWidgetState(key, json);
}
