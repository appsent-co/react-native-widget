import * as fs from 'node:fs';
import * as path from 'node:path';
import { BUNDLE_FILE_NAME } from './options';

const HBC_FILE_NAME = 'widget.hbc';

/** Both hosts prefer embedded bytecode over source. Reconcile the pair together. */
export function stageBundle(projectRoot: string, bundlePath: string, destination: string): void {
  const js = path.resolve(projectRoot, bundlePath);
  const hbc = path.join(path.dirname(js), HBC_FILE_NAME);
  const hasJS = fs.existsSync(js);
  const hasHBC = fs.existsSync(hbc);
  if (!hasJS && !hasHBC) return;

  fs.mkdirSync(destination, { recursive: true });
  if (hasJS) fs.copyFileSync(js, path.join(destination, BUNDLE_FILE_NAME));
  const stagedHBC = path.join(destination, HBC_FILE_NAME);
  if (hasHBC) {
    fs.copyFileSync(hbc, stagedHBC);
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

export function writeIfMissing(dest: string, contents: string): void {
  if (fs.existsSync(dest)) return;
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, contents);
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
    if (source !== target) fs.copyFileSync(source, target);
    return name;
  });
}
