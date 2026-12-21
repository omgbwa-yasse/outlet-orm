#!/usr/bin/env node
/**
 * outlet types <models dir or files...> [--out <file>]
 *
 * Loads the model files, keeps the exported Model classes that declare
 * `static schema`, and writes their TypeScript interfaces (generateTypes).
 */
const fs = require('fs');
const path = require('path');
const { generateTypes } = require('../src');
const { loadModels } = require('./_models');

function main() {
  const args = process.argv.slice(2);
  const outIndex = args.indexOf('--out');
  const out = outIndex === -1 ? null : args[outIndex + 1];
  const targets = args.filter((a, i) => !a.startsWith('--') && (outIndex === -1 || i !== outIndex + 1));
  if (!targets.length || args.includes('--help')) {
    console.log('Usage: outlet types <models dir or files...> [--out types/models.d.ts]');
    return targets.length ? 0 : 1;
  }
  const models = loadModels(targets);
  if (!models.length) {
    console.error('No exported model with static schema found.');
    return 1;
  }
  const source = generateTypes(models);
  if (out) {
    fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
    fs.writeFileSync(out, source);
    console.log(`Wrote types for ${models.length} model(s) to ${out}`);
  } else {
    process.stdout.write(source);
  }
  return 0;
}

try {
  process.exitCode = main();
} catch (err) {
  console.error(`types failed: ${err.message}`);
  process.exitCode = 1;
}
