#!/usr/bin/env node
/**
 * outlet schema pull [--sql <file>] [--out <file>]
 *
 * Generates models with `static schema` from CREATE TABLE statements, or from
 * the database configured in database/config.js or the environment
 * (DB_DRIVER, DB_HOST, DB_DATABASE, DB_FILE, ...).
 */
const fs = require('fs');
const path = require('path');
const { parseCreateTable } = require('./reverse');
const SchemaPull = require('../src/Schema/SchemaPull');

function option(args, name) {
  const i = args.indexOf(name);
  return i === -1 ? null : args[i + 1];
}

async function main() {
  const args = process.argv.slice(2);
  if (args[0] !== 'pull' || args.includes('--help') || args.includes('-h')) {
    console.log('Usage: outlet schema pull [--sql <file>] [--out <file>]');
    process.exit(args[0] === 'pull' ? 0 : 1);
  }

  let infos;
  const sqlFile = option(args, '--sql');
  if (sqlFile) {
    infos = SchemaPull.fromSql(fs.readFileSync(sqlFile, 'utf8'), parseCreateTable);
  } else {
    const { DatabaseConnection } = require('../src');
    let config;
    const configPath = path.join(process.cwd(), 'database', 'config.js');
    if (fs.existsSync(configPath)) {
      const loaded = require(configPath);
      config = loaded.connections ? loaded.connections[loaded.default || Object.keys(loaded.connections)[0]] : loaded;
    } else {
      try { require('dotenv').config(); } catch { /* optional */ }
    }
    const db = new DatabaseConnection(config);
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

main().catch((err) => {
  console.error(`schema pull failed: ${err.message}`);
  process.exit(1);
});
