// Type companion for the JS build/dev-server script. The script itself stays
// plain `.mjs` (it runs under node, not tsx), so `tsc` can't infer its exports
// — without this, importers fall back to `any` (TS7016). We declare only what
// the type-checked tests actually import; runtime behaviour lives in the .mjs.

/** The esbuild options shape the tests read (a loose subset of esbuild's). */
export interface WidgetBundleOptions {
  define: Record<string, string>;
  [key: string]: unknown;
}

/** Shared esbuild options for the PRODUCTION widget bundle (define.__DEV__ === 'false'). */
export function bundleOptions(overrides?: Record<string, unknown>): WidgetBundleOptions;

/** DEV variant of {@link bundleOptions}: define.__DEV__ === 'true', NODE_ENV development. */
export function devBundleOptions(overrides?: Record<string, unknown>): WidgetBundleOptions;

/** Handle returned by {@link watchWidgetBundle}. */
export interface WidgetBundleWatcher {
  getLatest: () => string | null;
  getVersion: () => number;
  dispose: () => Promise<void>;
}

/** Watch the widget entry; `onRebuild` fires with the patched bytes + version per rebuild. */
export function watchWidgetBundle(opts?: {
  entry?: string;
  onRebuild?: (info: { version: number; code: string }) => void;
}): Promise<WidgetBundleWatcher>;

/** Hermes bytecode file magic (`0xc61fbc03`), first 4 bytes of any `.hbc`. */
export const HBC_MAGIC: Uint8Array;

/** Resolve react-native's bundled, version-matched hermesc binary, or null. */
export function resolveHermesc(): string | null;

/** Compile a JS bundle to Hermes bytecode (`.hbc`) with RN's bundled hermesc.
 *  Throws if hermesc is unavailable or the compile fails. Returns `hbcPath`. */
export function compileWidgetHbc(jsPath: string, hbcPath: string): string;

/** Compile a JS bundle SOURCE STRING to Hermes bytecode and return the `.hbc`
 *  bytes (the Metro dev server's on-demand dev-bytecode endpoint). Throws if
 *  hermesc is unavailable or the compile fails. */
export function compileWidgetHbcFromSource(code: string): Buffer;
