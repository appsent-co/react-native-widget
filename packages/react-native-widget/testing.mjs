// Implements host.layout with the yoga-layout npm package. Keep the mapping
// and setter precedence aligned with native/host-core/src/YogaLayout.cpp.

import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { storagePrefix } from './dist/storageKeys.js';

import Yoga from 'yoga-layout';
import { computeLayout } from './dist/layout/index.js';

// Edge / gutter indices (mirror src/layout/yogaEnums.ts and Yoga's YGEnums.h).
const EDGE = { left: 0, top: 1, right: 2, bottom: 3, start: 4, end: 5, horizontal: 6, vertical: 7, all: 8 };
const GUTTER = { column: 0, row: 1, all: 2 };

// Apply a Length (number=point | "<n>%"=percent | "auto") via a setter trio.
function applyLen(value, setPoint, setPercent, setAuto) {
  if (typeof value === 'number') setPoint(value);
  else if (value === 'auto') setAuto?.();
  else if (typeof value === 'string' && value.endsWith('%')) {
    setPercent(parseFloat(value));
  }
}

function applyEdges(edges, setPoint, setPercent, setAuto) {
  if (!edges) return;
  for (const key of Object.keys(edges)) {
    const edge = EDGE[key];
    if (edge === undefined) continue;
    applyLen(
      edges[key],
      (v) => setPoint(edge, v),
      (v) => setPercent(edge, v),
      setAuto ? () => setAuto(edge) : undefined
    );
  }
}

function applyStyle(node, s) {
  if (s.flexDirection !== undefined) node.setFlexDirection(s.flexDirection);
  if (s.justifyContent !== undefined) node.setJustifyContent(s.justifyContent);
  if (s.alignItems !== undefined) node.setAlignItems(s.alignItems);
  if (s.alignSelf !== undefined) node.setAlignSelf(s.alignSelf);
  if (s.alignContent !== undefined) node.setAlignContent(s.alignContent);
  if (s.flexWrap !== undefined) node.setFlexWrap(s.flexWrap);
  if (s.positionType !== undefined) node.setPositionType(s.positionType);
  if (s.display !== undefined) node.setDisplay(s.display);

  if (s.flexGrow !== undefined) node.setFlexGrow(s.flexGrow);
  if (s.flexShrink !== undefined) node.setFlexShrink(s.flexShrink);
  if (s.flexBasis !== undefined) {
    applyLen(
      s.flexBasis,
      (v) => node.setFlexBasis(v),
      (v) => node.setFlexBasisPercent(v),
      () => node.setFlexBasisAuto()
    );
  }
  if (s.aspectRatio !== undefined) node.setAspectRatio(s.aspectRatio);

  applyLen(s.width, (v) => node.setWidth(v), (v) => node.setWidthPercent(v), () => node.setWidthAuto());
  applyLen(s.height, (v) => node.setHeight(v), (v) => node.setHeightPercent(v), () => node.setHeightAuto());
  applyLen(s.minWidth, (v) => node.setMinWidth(v), (v) => node.setMinWidthPercent(v));
  applyLen(s.minHeight, (v) => node.setMinHeight(v), (v) => node.setMinHeightPercent(v));
  applyLen(s.maxWidth, (v) => node.setMaxWidth(v), (v) => node.setMaxWidthPercent(v));
  applyLen(s.maxHeight, (v) => node.setMaxHeight(v), (v) => node.setMaxHeightPercent(v));

  applyEdges(s.margin, (e, v) => node.setMargin(e, v), (e, v) => node.setMarginPercent(e, v), (e) => node.setMarginAuto(e));
  applyEdges(s.padding, (e, v) => node.setPadding(e, v), (e, v) => node.setPaddingPercent(e, v));
  applyEdges(s.position, (e, v) => node.setPosition(e, v), (e, v) => node.setPositionPercent(e, v));

  if (s.gap) {
    if (s.gap.all !== undefined) node.setGap(GUTTER.all, s.gap.all);
    if (s.gap.row !== undefined) node.setGap(GUTTER.row, s.gap.row);
    if (s.gap.column !== undefined) node.setGap(GUTTER.column, s.gap.column);
  }
}

/** Returns a `YogaLayoutFn`: input IR -> Frame[] (one per node, same order).
 *  Optional `options.textMeasurer(textMeasure, width, widthMode, height, heightMode)`
 *  enables `setMeasureFunc` for nodes carrying `textMeasure` (mirroring C++
 *  YogaLayout.cpp with a native CoreText/StaticLayout TextMeasurer). */
export function createYogaLayoutFn(options = {}) {
  const { textMeasurer } = options;
  return function layout(input) {
    const yogaNodes = input.nodes.map(() => Yoga.Node.create());
    input.nodes.forEach((n, i) => {
      applyStyle(yogaNodes[i], n.style);
      if (textMeasurer && n.textMeasure && (!n.children || n.children.length === 0)) {
        const tm = n.textMeasure;
        yogaNodes[i].setMeasureFunc((width, widthMode, height, heightMode) =>
          textMeasurer(tm, width, widthMode, height, heightMode)
        );
      }
    });
    input.nodes.forEach((n, i) => {
      n.children.forEach((childIndex, slot) => {
        yogaNodes[i].insertChild(yogaNodes[childIndex], slot);
      });
    });

    const root = yogaNodes[input.root];
    const w = typeof input.width === 'number' ? input.width : undefined;
    const h = typeof input.height === 'number' ? input.height : undefined;
    root.calculateLayout(w, h, Yoga.DIRECTION_LTR);

    const frames = yogaNodes.map((n) => {
      const l = n.getComputedLayout();
      return { left: l.left, top: l.top, width: l.width, height: l.height };
    });

    root.freeRecursive();
    return frames;
  };
}


export function layoutTree(nodes, width, height, options = {}) {
  computeLayout(nodes, width, height, {
    engine: createYogaLayoutFn(options),
    supportsTextMeasurement: !!options.textMeasurer,
  }, options.fontScale);
  return nodes;
}

/** Mirrors ResponsiveWidgets, WidgetRenderer and WidgetImageDecoder before PNG compression. */
export function androidBitmapBudget(nodes, { density = 1, sizes = 1, appearances = 1, screenPixels = 0 } = {}) {
  const bytes = Math.floor(Math.max(128 * 1024, Math.floor(512 * 1024 / sizes)) / appearances);
  // Without physical display dimensions, conservatively assume inline storage.
  const decodedLimit = Math.min(screenPixels * 6, 16 * 1024 * 1024);
  const sharedBytes = Math.floor(Math.max(0, decodedLimit - 512 * 1024) * bytes / (512 * 1024));
  let remaining = sharedBytes;
  const images = [], texts = [];
  function visit(node) {
    const { type, layout, tag } = node;
    if (type === 'Image') {
      const px = dp => dp > 0 ? Math.min(512, Math.ceil(dp * Math.max(1, density))) : 256;
      images.push({ tag, requested: 4 * px(layout?.width) * px(layout?.height) });
    } else if (type === 'Text') {
      if (layout && node.props?.textRuns) {
        const width = Math.ceil(layout.width * density), height = Math.ceil(layout.height * density);
        const pixels = width * height;
        const shared = pixels >= 16384 && pixels <= 1000000 && width <= 4096 && height <= 4096 &&
          pixels * 4 <= remaining;
        if (shared) remaining -= pixels * 4;
        texts.push({ tag, requested: pixels * 4, shared });
      }
    } else node.children?.forEach(visit);
  }
  nodes.forEach(visit);
  const sum = list => list.reduce((n, item) => n + item.requested, 0);
  const imageDemand = sum(images), textDemand = sum(texts.filter(t => !t.shared));
  const textBytes = Math.min(bytes - Math.min(imageDemand, Math.floor(bytes / 3)), textDemand);
  const imageBytes = bytes - textBytes;
  const floor = Math.min(4096, Math.floor(imageBytes / Math.max(1, images.length)));
  const reserved = images.reduce((n, image) => n + Math.min(floor, image.requested), 0);
  const ratio = Math.min(1, (imageBytes - reserved) / Math.max(1, imageDemand - reserved));
  for (const image of images) {
    const base = Math.min(floor, image.requested);
    image.bytes = base + Math.floor((image.requested - base) * ratio);
  }
  for (const text of texts) {
    text.bytes = text.shared ? text.requested : Math.floor(text.requested * textBytes / Math.max(1, textDemand));
  }
  return { bytes, sharedBytes, textBytes, imageBytes, texts, images };
}

/** Encode a snapshot using the same scoped keys as createWidgetStore. */
export function storageJSON(namespace, values, instanceId) {
  const prefix = storagePrefix(namespace, instanceId);
  return JSON.stringify(Object.fromEntries(Object.entries(values).map(([k, v]) => [prefix + k, v])));
}

/** For trusted application bundles. Each invocation starts with a fresh JS global. */
export function loadWidgetBundle(path, options = {}) {
  return widgetBundleFromSource(readFileSync(path, 'utf8'), { ...options, filename: path });
}

export function widgetBundleFromSource(source, { filename = 'widget.bundle.js', textMeasurer } = {}) {
  const script = new vm.Script(source, { filename });
  const layout = createYogaLayoutFn({ textMeasurer });
  function boot() {
    const host = { layout, supportsTextMeasurement: !!textMeasurer };
    const context = vm.createContext({ __RNWidget: { host }, console, queueMicrotask });
    vm.runInContext(`
      globalThis.setTimeout = (callback, delay, ...args) => {
        Promise.resolve().then(() => callback(...args));
        return 0;
      };
      globalThis.setInterval = () => 0;
      globalThis.clearTimeout = globalThis.clearInterval = () => {};
      for (const key of Object.getOwnPropertyNames(Intl)) {
        if (key !== 'NumberFormat' && key !== 'DateTimeFormat') delete Intl[key];
      }
    `, context);
    script.runInContext(context);
    const runtime = context.__RNWidget.runtime;
    if (!runtime?.render) throw new Error(filename + ': missing widget runtime. Import /headless in the entry.');
    return runtime;
  }
  const encode = state => typeof state === 'string' ? state : JSON.stringify(state ?? {});
  return {
    names: () => Array.from(boot().registeredWidgetNames()),
    render(widget, { props = {}, storage, data, ...context } = {}) {
      const result = boot().render(JSON.stringify(props), JSON.stringify({ ...context, widget }),
        encode(storage), JSON.stringify(data));
      if (result.error) throw new Error(widget + ': ' + result.error);
      return JSON.parse(result.treeJson);
    },
    async invokeAction(name, params = {}, storage) {
      const result = JSON.parse(await boot().invokeAction(name, JSON.stringify(params), encode(storage)));
      if (!result.ok) throw new Error(name + ': ' + result.error);
      return result;
    },
    getPolicy(widget) {
      return JSON.parse(boot().getPolicy(widget));
    },
  };
}
