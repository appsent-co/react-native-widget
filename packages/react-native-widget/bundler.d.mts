// Types for the widget bundler (.mjs runs under node, not tsc). Declares the
// reusable surface the Metro integration, the monorepo build script, and the
// tests consume.

/** The esbuild options shape callers read (a loose subset of esbuild's). */
export interface WidgetBundleOptions {
  define: Record<string, string>;
  [key: string]: unknown;
}

/** Shared esbuild options for the widget bundle. `entry` is required; `projectRoot`
 *  sets esbuild's working dir (defaults to process.cwd()). */
export function bundleOptions(opts: {
  entry: string;
  projectRoot?: string;
  [key: string]: unknown;
}): WidgetBundleOptions;

/** DEV variant of {@link bundleOptions}: __DEV__ === 'true', NODE_ENV development. */
export function devBundleOptions(opts: {
  entry: string;
  projectRoot?: string;
  [key: string]: unknown;
}): WidgetBundleOptions;

/** esbuild plugin marking the './app' island specifiers external. */
export function islandGuardPlugin(): unknown;

/** esbuild plugin inlining image imports as `{uri,width,height,scale}`. */
export function imageAssetPlugin(): unknown;

/** Parse intrinsic pixel dimensions from image header bytes. */
export function imageDimensions(bytes: Buffer, path: string): { width: number; height: number };

/** Hermes-compat post-process for esbuild's CJS-interop helper. */
export function patchHermesInterop(code: string): string;

/** Handle returned by {@link watchWidgetBundle}. */
export interface WidgetBundleWatcher {
  getLatest: () => string | null;
  getVersion: () => number;
  dispose: () => Promise<void>;
}

/** Watch the widget entry; `onRebuild` fires with the patched bytes + version. */
export function watchWidgetBundle(opts: {
  entry: string;
  projectRoot?: string;
  onRebuild?: (info: { version: number; code: string }) => void;
}): Promise<WidgetBundleWatcher>;

/** Hermes bytecode file magic (`0xc61fbc03`), first 4 bytes of any `.hbc`. */
export const HBC_MAGIC: Uint8Array;

/** Resolve react-native's bundled, version-matched hermesc binary, or null. */
export function resolveHermesc(projectRoot?: string): string | null;

/** Compile a JS bundle file to Hermes bytecode (`.hbc`). Returns `hbcPath`. */
export function compileWidgetHbc(jsPath: string, hbcPath: string, projectRoot?: string): string;

/** Compile a JS bundle SOURCE STRING to Hermes bytecode bytes. */
export function compileWidgetHbcFromSource(code: string, projectRoot?: string): Buffer;

export interface BuildWidgetBundleOptions {
  entry?: string;
  projectRoot?: string;
  outDir?: string;
  widgets?: Array<{ name: string; props?: Record<string, unknown>; families?: readonly string[] }>;
  check?: boolean;
  maxImageBytes?: number;
}
export function buildWidgetBundle(options?: BuildWidgetBundleOptions): Promise<{ code: string; imageBytes: number }>;
