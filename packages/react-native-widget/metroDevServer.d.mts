// Types for the Metro widget dev-server middleware (.mjs runs under node/Metro).

import type { IncomingMessage, ServerResponse } from 'node:http';

/** Default URL namespace for the widget dev endpoints (`/__rnw`). */
export const RNW_DEV_BASE_PATH: string;

/** Connect-style request handler: serves the `${basePath}/*` widget endpoints
 *  and calls `next()` for everything else. */
export type WidgetDevMiddleware = (
  req: IncomingMessage,
  res: ServerResponse,
  next: () => void,
) => void;

/** Handle returned by {@link createWidgetDevMiddleware}. */
export interface WidgetDevMiddlewareHandle {
  middleware: WidgetDevMiddleware;
  dispose: () => Promise<void>;
  getVersion: () => number;
  getLatest: () => string | null;
}

/** Build the widget hot-reload middleware backed by an esbuild watch on `entry`,
 *  to be mounted on Metro's dev server via `server.enhanceMiddleware`. */
export function createWidgetDevMiddleware(opts?: {
  entry?: string;
  projectRoot?: string;
  basePath?: string;
}): Promise<WidgetDevMiddlewareHandle>;
