import type { Plugin } from '@docusaurus/types';
import type { LoadedContent } from '@docusaurus/plugin-content-docs';
import { readFile, writeFile } from 'node:fs/promises';
import { join, posix } from 'node:path';

// Docusaurus permalinks already contain the Pages project path and custom slugs.
// Use them for both the index and the links in the combined Markdown document.
export default function textDocs(): Plugin {
  return {
    name: 'widget-text-docs',
    async postBuild({ plugins, siteConfig, siteDir, outDir }) {
      const content = plugins.find(p => p.name === 'docusaurus-plugin-content-docs')?.content as LoadedContent;
      const { docs, sidebars } = content.loadedVersions[0];
      const order = sidebars.docs.flatMap(item => item.type === 'category' ? item.items : [item])
        .flatMap(item => item.type === 'doc' ? [item.id] : []);
      const pages = docs.filter(d => !d.unlisted)
        .sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
      const urls = new Map(pages.map(d => [d.source, new URL(d.permalink, siteConfig.url).href]));
      const heading = '# ' + siteConfig.title + '\n\n> ' + siteConfig.tagline + '\n\n';
      const index = [];
      const chapters = [];
      for (const page of pages) {
        const link = '[' + page.title + '](' + urls.get(page.source) + ')';
        index.push('- ' + link + ' — ' + page.description);
        const source = await readFile(join(siteDir, page.source.replace(/^@site\//, '')), 'utf8');
        const body = source
          .replace(/^---\r?\n[\s\S]*?\n---\r?\n/, '')
          .replace(/^import PackageHeader .*|^<PackageHeader \/>/gm, '')
          .replace(/\]\((\.\.?\/[^)#]+\.md)(#[^)]*)?\)/g, (_, file, hash = '') => {
            const url = urls.get(posix.join(posix.dirname(page.source), file));
            if (!url) throw new Error('Unknown page ' + file + ' in ' + page.source);
            return '](' + url + hash + ')';
          });
        chapters.push('## ' + link + '\n\n' + body.trim());
      }
      await writeFile(join(outDir, 'llms.txt'), heading + index.join('\n') + '\n');
      await writeFile(join(outDir, 'llms-full.txt'), heading + chapters.join('\n\n') + '\n');
    },
  };
}
