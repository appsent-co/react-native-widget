#!/usr/bin/env node
import { existsSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { parseArgs } from 'node:util';
import { buildWidgetBundle } from './bundler.mjs';

try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      entry: { type: 'string' }, 'out-dir': { type: 'string' }, config: { type: 'string' },
      'max-image-bytes': { type: 'string' }, check: { type: 'boolean' }, help: { type: 'boolean' },
    },
  });
  if (values.help || positionals.length !== 1 || positionals[0] !== 'build') {
    console.log('Usage: react-native-widget build [--entry file] [--out-dir dir] [--check] [--config file.json] [--max-image-bytes n]');
    if (!values.help) process.exitCode = 1;
  } else {
    const file = values.config ?? 'app.json';
    const config = values.config || existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
    const plugin = (config.expo ?? config).plugins?.find(item => item[0] === '@appsent-co/react-native-widget');
    const options = plugin?.[1] ?? config;
    const { imageBytes } = await buildWidgetBundle({
      entry: values.entry ?? options.entry,
      outDir: values['out-dir'] ?? (options.bundlePath ? dirname(options.bundlePath) : undefined),
      widgets: options.widgets,
      maxImageBytes: values['max-image-bytes'] === undefined ? options.maxImageBytes : Number(values['max-image-bytes']),
      check: values.check,
    });
    console.log((values.check ? 'Checked widget bundle' : 'Built widget.bundle.js and widget.hbc') +
      ' (image inputs: ' + imageBytes + ' bytes)');
  }
} catch (error) {
  console.error('[react-native-widget] ' + error.message);
  process.exitCode = 1;
}
