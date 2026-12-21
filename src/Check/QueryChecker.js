/**
 * `outlet check`: verify recorded queries against a real database without
 * running them, in the spirit of sqlx's compile-time checks.
 *
 * 1. Run the test suite with OUTLET_RECORD_QUERIES=.outlet/queries.jsonl:
 *    every distinct SELECT/INSERT/UPDATE/DELETE sent to a driver is recorded.
 * 2. `outlet check` asks the database to prepare each one (syntax, tables,
 *    columns, types) and writes the hashes of the verified ones to a lock file.
 * 3. `outlet check --offline` (CI without a database) fails when a recorded
 *    query is not in the lock file.
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const hash = (driver, sqlText) => crypto.createHash('sha256').update(`${driver}\u0000${sqlText}`).digest('hex');

/** @returns {Array<{driver: string, sql: string, hash: string}>} unique entries */
function readRecorded(file) {
  if (!fs.existsSync(file)) return [];
  const seen = new Map();
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    if (!entry || typeof entry.sql !== 'string' || typeof entry.driver !== 'string') continue;
    const h = hash(entry.driver, entry.sql);
    if (!seen.has(h)) seen.set(h, { driver: entry.driver, sql: entry.sql, hash: h });
  }
  return [...seen.values()];
}

function readLock(file) {
  if (!fs.existsSync(file)) return { version: 1, queries: {} };
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  return { version: 1, queries: data.queries || {} };
}

function writeLock(file, lock) {
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const sorted = Object.fromEntries(Object.entries(lock.queries).sort(([a], [b]) => a.localeCompare(b)));
  fs.writeFileSync(file, JSON.stringify({ version: 1, queries: sorted }, null, 2) + '\n');
}

/** Ask the database to prepare one statement without executing it. */
async function prepareOne(db, entry, index) {
  const driver = db.driver;
  if (driver === 'sqlite') {
    await new Promise((resolve, reject) => {
      const stmt = db.connection.prepare(entry.sql, (err) => {
        if (err) reject(err);
        else stmt.finalize(() => resolve());
      });
    });
    return;
  }
  if (driver === 'mysql') {
    const conn = await db.pool.getConnection();
    try {
      const stmt = await conn.prepare(entry.sql);
      await stmt.close();
    } finally {
      conn.release();
    }
    return;
  }
  if (driver === 'postgres') {
    const client = await db.pool.connect();
    const name = `outlet_check_${index}`;
    try {
      // PREPARE plans the statement (tables, columns, types) without running it.
      await client.query(`PREPARE ${name} AS ${entry.sql}`);
      await client.query(`DEALLOCATE ${name}`);
    } finally {
      client.release();
    }
    return;
  }
  throw new Error(`Unsupported driver: ${driver}`);
}

/**
 * Prepare every recorded query of the connection's driver.
 * @returns {Promise<{ checked: number, skipped: number, failures: Array<{sql, error}>, verified: string[] }>}
 */
async function checkQueries(db, entries) {
  await db.connect();
  const failures = []; const verified = []; let skipped = 0;
  let i = 0;
  for (const entry of entries) {
    if (entry.driver !== db.driver) { skipped++; continue; }
    try {
      await prepareOne(db, entry, i++);
      verified.push(entry.hash);
    } catch (err) {
      failures.push({ sql: entry.sql, error: err.message || String(err) });
    }
  }
  return { checked: verified.length + failures.length, skipped, failures, verified };
}

/** Offline mode: recorded queries that are not in the lock file. */
function unverified(entries, lock) {
  return entries.filter((e) => !lock.queries[e.hash]);
}

module.exports = { readRecorded, readLock, writeLock, checkQueries, unverified, hash };
