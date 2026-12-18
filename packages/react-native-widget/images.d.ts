// Ambient module declarations so standard JS image imports typecheck under
// `tsc --noEmit`. The esbuild image-asset plugin (`bundler.mjs`) rewrites
// `import logo from './logo.png'` into `{ uri, width, height, scale }`.
// Include `@appsent-co/react-native-widget/images.d.ts` (or reference it from
// your tsconfig) to enable typed static image imports in your widget files.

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
