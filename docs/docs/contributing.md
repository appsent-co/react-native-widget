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

## Publish the library

Run the root scripts from a clean, up-to-date `main` after CI passes.
They run [release-it](https://github.com/release-it/release-it) in
`packages/react-native-widget`, where the public package version lives.
The workspace root is private.

For the first release the package already declares `0.1.0`. Preview that
exact version without publishing, tagging or pushing.

```sh
git switch main
git pull --ff-only
pnpm install --frozen-lockfile
pnpm release:current --dry-run --ci --npm.skipChecks --no-github
```

The preview skips authentication checks and GitHub Release creation. Confirm
it shows `@appsent-co/react-native-widget` at `0.1.0` and tag `v0.1.0`.
For a real release, use an npm account with publish access to `@appsent-co`
and a GitHub account that can push to this repository and create releases.
Run `npm login` or `gh auth login` first if needed.

```sh
npm whoami
gh auth status
GITHUB_TOKEN="$(gh auth token)" pnpm release:current
```

Review the prompts and complete npm's authentication challenge. The
`prepublishOnly` script builds the library and Expo plugin. The release
publishes the package publicly on npm, pushes the annotated `v0.1.0` tag
and creates a GitHub Release with generated notes. Check both destinations.

```sh
npm view @appsent-co/react-native-widget@0.1.0 version
gh release view v0.1.0
```

For later versions use `GITHUB_TOKEN="$(gh auth token)" pnpm release patch`
or choose `minor` or `major`. This increments the library manifest and commits
the change. Reserve `release:current` for a version already recorded in Git
that still needs publishing.

## Edit these docs

Edit the Markdown under `docs/docs` and update `docs/sidebars.ts` for new
pages. Run `pnpm -C docs start` for live editing, then `pnpm -C docs typecheck`
and `pnpm -C docs build`. When changing the counter setup, update both
READMEs and run `node test/docs.test.mjs`.

[Report an issue](https://github.com/appsent-co/react-native-widget/issues)
with a minimal reproduction and platform versions.
