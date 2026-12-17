// Wires up the four outbound `__RNW_*` globals (host -> JS). The native Hermes
// host calls these after evaluating the bundle:
//
//   __RNW_WIDGET_RENDER(propsJson, optsJson?, storageJson?, dataJson?)
//        -> SerializedNode[] JSON                              (sync, pure render)
//   __RNW_ACTIONS.invoke(name, paramsJson?, storageJson?)
//        -> { ok, result|error, state? } JSON                  (a tap)
//   __RNW_LOAD(widgetName, ctxJson?)
//        -> Promise<{ ok, data|error } JSON>                   (async data pre-pass)
//   __RNW_WIDGET_POLICY(widgetName)
//        -> RefreshPolicy JSON                                 (refresh cadence)
//
// Keeping these a plain `string -> string` (or `-> Promise<string>`) means the
// JS never references any host API — the same bundle runs under Android Hermes
// and the iOS host unchanged.

import { invokeAction } from '../authoring/registry/actions';
import { runLoader } from '../authoring/registry/loader';
import { renderRegisteredWidget } from '../authoring/registry/renderRegisteredWidget';
import {
  getWidgetLoaderName,
  getWidgetPolicy,
} from '../authoring/registry/registerWidget';

declare global {
  // eslint-disable-next-line no-var
  var __RNW_WIDGET_RENDER:
    | ((propsJson: string, optsJson?: string, storageJson?: string, dataJson?: string) => string)
    | undefined;
  // eslint-disable-next-line no-var
  var __RNW_ACTIONS:
    | {
        invoke: (
          name: string,
          paramsJson?: string,
          storageJson?: string
        ) => string | Promise<string>;
      }
    | undefined;
  // eslint-disable-next-line no-var
  var __RNW_LOAD: ((widgetName: string, ctxJson?: string) => Promise<string>) | undefined;
  // eslint-disable-next-line no-var
  var __RNW_WIDGET_POLICY: ((widgetName: string) => string) | undefined;
}

/** Install the four outbound `__RNW_*` globals on `globalThis`. Call once, after
 *  the runtime polyfills are in place. */
export function installAbi(): void {
  // optsJson carries the widget cell size (for the Yoga layout pass) + widget
  // name: { "width": <dp>, "height": <dp>, "widget": "<name>" }. dataJson
  // (optional) is the loader's result, injected into the component as `data`.
  globalThis.__RNW_WIDGET_RENDER = (
    propsJson: string,
    optsJson?: string,
    storageJson?: string,
    dataJson?: string
  ): string => renderRegisteredWidget(propsJson ?? '{}', optsJson, storageJson, dataJson);

  // Action invocation entry for the native tap path. The storage snapshot flows
  // in; any mutation comes back in the result's `state`. Returns a JSON string
  // for sync actions or a Promise<string> for async actions (pumped natively).
  globalThis.__RNW_ACTIONS = {
    invoke: (
      name: string,
      paramsJson?: string,
      storageJson?: string
    ): string | Promise<string> => invokeAction(name, paramsJson, storageJson),
  };

  // Headless data-load pre-pass. The native host (iOS getTimeline / an Android
  // Worker) calls this BEFORE render, awaits the Promise while pumping
  // `__RNW_FETCH` completions, persists the result as last-known-good, then feeds
  // it into __RNW_WIDGET_RENDER's `data` arg. Resolves
  // { ok:true, data } | { ok:false, error } | { ok:true, data:null } (no loader
  // declared) as JSON — never rejects.
  globalThis.__RNW_LOAD = (widgetName: string, ctxJson?: string): Promise<string> => {
    const loaderName = getWidgetLoaderName(widgetName);
    if (loaderName == null) {
      // No loader for this widget — not an error; the host renders existing data.
      return Promise.resolve(JSON.stringify({ ok: true, data: null }));
    }
    return runLoader(loaderName, ctxJson);
  };

  // Declarative refresh policy for a widget, read by the native scheduler
  // (iOS TimelineReloadPolicy / Android WorkManager). Pure and separate from
  // render so __RNW_WIDGET_RENDER's bare-array return is unchanged.
  globalThis.__RNW_WIDGET_POLICY = (widgetName: string): string =>
    JSON.stringify(getWidgetPolicy(widgetName));
}
