import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { BUNDLE_FILE_NAME, type ResolvedOpts } from './options';

const HBC_FILE_NAME = 'widget.hbc';

// One normalized options object per Expo config evaluation. Both platform mods
// await the same build, including when Expo runs them concurrently.
const builds = new WeakMap<ResolvedOpts, Promise<unknown>>();

export async function prepareBundle(root: string, opts: ResolvedOpts, destination: string) {
  if (opts.entry) {
    let pending = builds.get(opts);
    if (!pending) {
      pending = import('../../bundler.mjs').then(({ buildWidgetBundle }) => buildWidgetBundle({
        projectRoot: root,
        entry: opts.entry,
        outDir: path.dirname(opts.bundlePath),
        maxImageBytes: opts.maxImageBytes,
      }));
      builds.set(opts, pending);
    }
    await pending;
    const source = path.resolve(root, opts.bundlePath);
    for (const file of [source, path.join(path.dirname(source), HBC_FILE_NAME)]) {
      if (!fs.existsSync(file) || !fs.statSync(file).size) throw new Error('Missing widget output: ' + file);
    }
  }
  stageBundle(root, opts.bundlePath, destination);
}

/** Both hosts prefer embedded bytecode over source. Reconcile the pair together. */
export function stageBundle(projectRoot: string, bundlePath: string, destination: string): void {
  const js = path.resolve(projectRoot, bundlePath);
  const hbc = path.join(path.dirname(js), HBC_FILE_NAME);
  const hasJS = fs.existsSync(js);
  const hasHBC = fs.existsSync(hbc);
  if (!hasJS && !hasHBC) return;

  fs.mkdirSync(destination, { recursive: true });
  if (hasJS) copyChanged(js, path.join(destination, BUNDLE_FILE_NAME));
  const stagedHBC = path.join(destination, HBC_FILE_NAME);
  if (hasHBC) {
    copyChanged(hbc, stagedHBC);
  } else {
    fs.rmSync(stagedHBC, { force: true });
  }
}

/** Substitute only original template tokens. Props can contain literal "<widgetNameOverride>". */
export function renderTemplate(file: string, replacements: Record<string, string> = {}): string {
  const template = fs.readFileSync(path.join(__dirname, '..', 'templates', file), 'utf8');
  return template.replace(/<(\w+)>/g, (token, key) =>
    Object.prototype.hasOwnProperty.call(replacements, key) ? replacements[key] : token
  );
}

export function writeChanged(dest: string, contents: string | Buffer): void {
  if (fs.existsSync(dest) && fs.readFileSync(dest).equals(Buffer.from(contents))) return;
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const temporary = path.join(path.dirname(dest), '.' + path.basename(dest) + '.' + randomUUID());
  try {
    fs.writeFileSync(temporary, contents);
    fs.renameSync(temporary, dest);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

export function copyChanged(source: string, dest: string): void {
  writeChanged(dest, fs.readFileSync(source));
}

export function writeIfMissing(dest: string, contents: string): void {
  if (fs.existsSync(dest)) return;
  writeChanged(dest, contents);
}

export function stageFonts(root: string, files: string[], destination: string): string[] {
  const seen = new Set<string>();
  return files.map(file => {
    const name = path.basename(file);
    const face = path.parse(name).name.toLowerCase();
    if (!/^[\w.-]+\.(ttf|otf)$/.test(name) || seen.has(face)) {
      throw new Error('Expected a unique PostScript font filename (.ttf or .otf): ' + file);
    }
    seen.add(face);
    fs.mkdirSync(destination, { recursive: true });
    const source = path.resolve(root, file);
    const target = path.join(destination, name);
    if (source !== target) copyChanged(source, target);
    return name;
  });
}
