#!/usr/bin/env node
/**
 * outlet schema pull [--sql <file>] [--out <file>]
 *
 * Generates models with `static schema` from CREATE TABLE statements, or from
 * the database configured in database/config.js or the environment
 * (DB_DRIVER, DB_HOST, DB_DATABASE, DB_FILE, ...).
 */
const fs = require('fs');
const { parseCreateTable } = require('./reverse');
const SchemaPull = require('../src/Schema/SchemaPull');

function option(args, name) {
  const i = args.indexOf(name);
  return i === -1 ? null : args[i + 1];
}

async function main() {
  const args = process.argv.slice(2);
  if (!['pull', 'diff'].includes(args[0]) || args.includes('--help') || args.includes('-h')) {
    console.log('Usage:\n  outlet schema pull [--sql <file>] [--out <file>]\n  outlet schema diff <models dir or files...> [--out <migration file>]');
    process.exit(['pull', 'diff'].includes(args[0]) ? 0 : 1);
  }
  if (args[0] === 'diff') return schemaDiff(args.slice(1));

  let infos;
  const sqlFile = option(args, '--sql');
  if (sqlFile) {
    infos = SchemaPull.fromSql(fs.readFileSync(sqlFile, 'utf8'), parseCreateTable);
  } else {
    const db = require('./_db').loadConnection();
    try {
      infos = await SchemaPull.fromDatabase(db, parseCreateTable);
    } finally {
      await db.close().catch(() => {});
    }
  }

  if (!infos.length) {
    console.error('No CREATE TABLE statement or table found.');
    process.exit(1);
  }
  const source = SchemaPull.fileSource(infos);
  const out = option(args, '--out');
  if (out) {
    if (fs.existsSync(out) && !args.includes('--force')) {
      console.error(`${out} exists. Use --force to overwrite.`);
      process.exit(1);
    }
    fs.writeFileSync(out, source);
    console.log(`Wrote ${infos.length} model(s) to ${out}`);
  } else {
    process.stdout.write(source);
  }
}

async function schemaDiff(args) {
  const { loadModels } = require('./_models');
  const { diff } = require('../src/Schema/SchemaDiff');
  const outIndex = args.indexOf('--out');
  const out = outIndex === -1 ? null : args[outIndex + 1];
  const targets = args.filter((a, i) => !a.startsWith('--') && (outIndex === -1 || i !== outIndex + 1));
  if (!targets.length) throw new Error('outlet schema diff needs the models directory or files');
  const models = loadModels(targets);
  if (!models.length) throw new Error('No exported model with static schema found.');
  const db = require('./_db').loadConnection();
  let result;
  try {
    const infos = await SchemaPull.fromDatabase(db, parseCreateTable);
    result = diff(models, infos, db.driver);
  } finally {
    await db.close().catch(() => {});
  }
  if (!result.source) {
    console.log(`Database matches the schema of ${models.length} model(s).`);
    return;
  }
  if (out) {
    if (fs.existsSync(out) && !args.includes('--force')) throw new Error(`${out} exists. Use --force to overwrite.`);
    fs.writeFileSync(out, result.source);
    console.log(`Wrote migration to ${out}`);
  } else {
    process.stdout.write(result.source);
  }
}

main().catch((err) => {
  console.error(`schema pull failed: ${err.message}`);
  process.exit(1);
});
