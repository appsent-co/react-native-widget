import type { SidebarsConfig } from '@docusaurus/plugin-content-docs';

const sidebars: SidebarsConfig = {
  docs: [
    'intro',
    {
      type: 'category',
      label: 'Getting Started',
      collapsed: false,
      items: [
        'getting-started/installation',
        'getting-started/your-first-widget',
        'getting-started/multiple-widgets',
      ],
    },
    {
      type: 'category',
      label: 'Renderer',
      items: ['renderer/layout', 'renderer/text-and-images', 'renderer/controls'],
    },
    {
      type: 'category',
      label: 'Data and updates',
      items: ['data/actions', 'data/app', 'data/shared-storage', 'data/loaders', 'data/refresh', 'data/configuration'],
    },
    'expo-plugin',
    {
      type: 'category',
      label: 'Native platforms',
      items: ['platforms/ios', 'platforms/android'],
    },
    {
      type: 'category',
      label: 'Development',
      items: ['development/metro', 'development/troubleshooting', 'development/release'],
    },
    'api',
    'architecture',
    'contributing',
  ],
};

export default sidebars;
