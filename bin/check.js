#!/usr/bin/env node
/**
 * outlet check [--queries <file>] [--lock <file>] [--offline]
 *
 * Record:  OUTLET_RECORD_QUERIES=.outlet/queries.jsonl npm test
 * Check:   outlet check            (prepares every recorded query on the database)
 * CI:      outlet check --offline  (no database: fails on queries never verified)
 */
const { readRecorded, readLock, writeLock, checkQueries, unverified } = require('../src/Check/QueryChecker');
const { loadConnection } = require('./_db');

function option(args, name, fallback) {
  const i = args.indexOf(name);
  return i === -1 ? fallback : args[i + 1];
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    console.log('Usage: outlet check [--queries .outlet/queries.jsonl] [--lock .outlet/queries.lock.json] [--offline]');
    return 0;
  }
  const queriesFile = option(args, '--queries', '.outlet/queries.jsonl');
  const lockFile = option(args, '--lock', '.outlet/queries.lock.json');
  const entries = readRecorded(queriesFile);
  if (!entries.length) {
    console.error(`No recorded queries in ${queriesFile}. Run your tests with OUTLET_RECORD_QUERIES=${queriesFile}.`);
    return 1;
  }
  const lock = readLock(lockFile);

  if (args.includes('--offline')) {
    const missing = unverified(entries, lock);
    for (const m of missing) console.log(`UNVERIFIED [${m.driver}] ${m.sql}`);
    console.log(`${entries.length} recorded queries, ${missing.length} not verified.`);
    return missing.length ? 1 : 0;
  }

  const db = loadConnection();
  try {
    const result = await checkQueries(db, entries);
    for (const f of result.failures) console.log(`FAIL ${f.sql}\n     ${f.error}`);
    for (const h of result.verified) lock.queries[h] = true;
    writeLock(lockFile, lock);
    console.log(`${result.checked} queries checked on ${db.driver}: ${result.failures.length} failed, ${result.skipped} for another driver.`);
    return result.failures.length ? 1 : 0;
  } finally {
    await db.close().catch(() => {});
  }
}

main().then((code) => process.exit(code)).catch((err) => {
  console.error(`check failed: ${err.message}`);
  process.exit(1);
});
