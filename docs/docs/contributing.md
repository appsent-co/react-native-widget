---
title: "Contributing"
description: "Build the workspace, run tests and validate the npm tarball in an isolated Expo app."
---

## Set up the workspace

Use Node 24 and the pnpm version in the root `package.json`. Run these
commands at the repository root.

```sh
pnpm install --frozen-lockfile
pnpm build:pkg
pnpm typecheck
pnpm exec tsc --noEmit -p example/tsconfig.json
pnpm test
```

The suite exercises the runtime, Expo plugin, packaging, examples and
protocol fixtures. On macOS it also compiles native Swift checks.

## Run the example

From a fresh checkout, run

```sh
cd example
pnpm build:widget --hbc
pnpm exec expo prebuild
pnpm android
# Or pnpm ios
```

The app includes a counter, an image and a network-backed forecast.
Place them in the system picker to test the native path.

## Test the published layout

From the repository root after `pnpm build:pkg`, run

```sh
node test/packed-example.mjs "$(mktemp -d)/widget-example"
```

This creates a separate app, installs the local npm archive, checks types,
builds bytecode and runs prebuild. The test adds configuration fields to
the weather widget in its temporary copy. Pass `ios` or `android` as the
second argument to generate only one platform.

## Edit these docs

Edit the Markdown under `docs/docs` and update `docs/sidebars.ts` for new
pages. Run `pnpm -C docs start` for live editing, then `pnpm -C docs typecheck`
and `pnpm -C docs build`. When changing the counter setup, update both
READMEs and run `node test/docs.test.mjs`.

[Report an issue](https://github.com/appsent-co/react-native-widget/issues)
with a minimal reproduction and platform versions.
