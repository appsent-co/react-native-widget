# React Native Widget documentation

This Docusaurus site is built for [appsent-co.github.io/react-native-widget](https://appsent-co.github.io/react-native-widget/).
Run commands from the repository root with Node 24 and the project's pnpm version.

## Local preview

```sh
pnpm install --frozen-lockfile
pnpm docs
```

Edit [the public pages](./docs/) and [sidebar](./sidebars.ts).
The older `expo-migration/` and `rebuild/` notes stay outside the published site.
Configuration, including GitHub links and the project base path, lives in
[`docusaurus.config.ts`](./docusaurus.config.ts).

## Verify a release

```sh
pnpm build:pkg
node test/docs.test.mjs
pnpm -C docs typecheck
pnpm docs:build
pnpm -C docs serve
```

The snippet test builds the counter in the installation guide, simulates a tap,
and checks that the GitHub and npm READMEs contain the same code. The production
site is written to `docs/build/`. The [text export](./src/textDocs.ts) also
writes `llms.txt` and `llms-full.txt` using each page's published URL.

## Assets

The homepage selects [the 1× header](./static/header-1x.png) or
[the 2× header](./static/header.png) by screen density. The root README uses
the 2× file directly. The package README loads the same file from GitHub Pages,
so publish the site before announcing the npm package. If supplied,
`static/img/logo.png` becomes the navbar logo and favicon, and
`static/img/social-card.png` replaces the header for link previews.

## GitHub Pages

Set the repository's Pages source to **GitHub Actions**. The
[documentation workflow](../.github/workflows/docs.yml) builds pull requests
and deploys changes from the default branch on `main` or `master`. It can
also run manually on the default branch. CI derives edit links from
`github.event.repository.default_branch`. For local builds, override the
`main` fallback with `DOCS_BRANCH` if needed.
