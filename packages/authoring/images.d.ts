// Ambient module declarations so a standard JS image import typechecks under
// `tsc --noEmit`. The esbuild image-asset plugin (scripts/build-widget-bundle.mjs)
// rewrites `import logo from './logo.png'` into a default-exported source object
// `{ uri, width, height, scale }`; these declarations give that import a type at
// compile time. The shape is inlined (not imported from the `Image` component)
// to avoid any module-resolution coupling in a global `.d.ts`.

declare module '*.png' {
  const src: { uri: string; width: number; height: number; scale: number };
  export default src;
}

declare module '*.jpg' {
  const src: { uri: string; width: number; height: number; scale: number };
  export default src;
}

declare module '*.jpeg' {
  const src: { uri: string; width: number; height: number; scale: number };
  export default src;
}

declare module '*.gif' {
  const src: { uri: string; width: number; height: number; scale: number };
  export default src;
}

declare module '*.webp' {
  const src: { uri: string; width: number; height: number; scale: number };
  export default src;
}
