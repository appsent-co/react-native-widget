import { invokeAction } from '../authoring/registry/actions';
import { runLoader } from '../authoring/registry/loader';
import { renderWithResult } from '../authoring/registry/renderRegisteredWidget';
import { getWidgetLoaderName, getWidgetPolicy, registeredWidgetNames } from '../authoring/registry/registerWidget';
import { bridge } from './bridge';

export function installAbi(): void {
  if (!bridge) return;
  const { layout, supportsTextMeasurement } = bridge.host;
  bridge.runtime = {
    render(props, options, storage, data) {
      return renderWithResult(props ?? '{}', options, storage, data, {
        engine: layout,
        supportsTextMeasurement,
      });
    },
    invokeAction,
    registeredWidgetNames,
    load(widget, context) {
      const loader = getWidgetLoaderName(widget);
      return loader == null
        ? Promise.resolve(JSON.stringify({ ok: true, data: null }))
        : runLoader(loader, context);
    },
    getPolicy(widget) {
      return JSON.stringify(getWidgetPolicy(widget));
    },
  };
}
