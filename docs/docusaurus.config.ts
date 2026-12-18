import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Config } from '@docusaurus/types';
import type * as Preset from '@docusaurus/preset-classic';
import textDocs from './src/textDocs.ts';
import { themes } from 'prism-react-renderer';

const projectName = 'react-native-widget';
const repo = `https://github.com/appsent-co/${projectName}`;
const branch = process.env.DOCS_BRANCH || 'main';
const tagline = 'Build iOS and Android home screen widgets with React and Expo.';
const asset = (path: string) => existsSync(join(__dirname, 'static', path)) ? path : undefined;
const logo = asset('img/logo.png');

const config: Config = {
  title: projectName,
  tagline,
  url: 'https://appsent-co.github.io',
  baseUrl: `/${projectName}/`,
  organizationName: 'appsent-co',
  projectName,
  trailingSlash: false,
  ...(logo && { favicon: logo }),
  onBrokenLinks: 'throw',
  markdown: { hooks: { onBrokenMarkdownLinks: 'throw' } },
  plugins: [textDocs],
  presets: [
    [
      'classic',
      {
        docs: {
          routeBasePath: '/',
          sidebarPath: './sidebars.ts',
          editUrl: `${repo}/edit/${branch}/docs/`,
        },
        blog: false,
        theme: { customCss: './src/css/custom.css' },
      } satisfies Preset.Options,
    ],
  ],
  themeConfig: {
    image: asset('img/social-card.png') ?? asset('header.png'),
    colorMode: { defaultMode: 'dark', respectPrefersColorScheme: true },
    navbar: {
      title: projectName,
      ...(logo && { logo: { alt: '', src: logo } }),
      items: [
        { type: 'docSidebar', sidebarId: 'docs', label: 'Docs', position: 'left' },
        { to: '/api', label: 'API', position: 'left' },
        { href: repo, label: 'GitHub', position: 'right' },
      ],
    },
    footer: {
      style: 'dark',
      links: [
        {
          title: 'Docs',
          items: [
            { label: 'Introduction', to: '/' },
            { label: 'Installation', to: '/getting-started/installation' },
            { label: 'API reference', to: '/api' },
            { label: 'Architecture', to: '/architecture' },
          ],
        },
        {
          title: 'Project',
          items: [
            { label: 'GitHub', href: repo },
            { label: 'Example app', href: `${repo}/tree/${branch}/example` },
            { label: 'Issues', href: `${repo}/issues` },
            { label: 'Contributing', to: '/contributing' },
          ],
        },
      ],
      copyright: `MIT © ${new Date().getFullYear()} Appsent.`,
    },
    prism: {
      theme: themes.github,
      darkTheme: themes.dracula,
      additionalLanguages: ['swift', 'kotlin', 'bash', 'json'],
    },
  } satisfies Preset.ThemeConfig,
};

export default config;
