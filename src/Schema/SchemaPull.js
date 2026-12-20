/**
 * Generate `static schema` model code from CREATE TABLE statements or from a
 * live database (sqlite, mysql, postgres).
 */

const SENSITIVE = /(password|passwd|secret|token|api_key|private_key)/i;

/** Split a SQL dump into CREATE TABLE statements (quote-aware). */
function splitCreateTables(sql) {
  const out = [];
  const re = /CREATE\s+TABLE/gi;
  let m;
  while ((m = re.exec(sql))) {
    let i = sql.indexOf('(', m.index);
    if (i === -1) break;
    let depth = 0; let quote = null;
    for (; i < sql.length; i++) {
      const c = sql[i];
      if (quote) { if (c === quote) quote = null; continue; }
      if (c === '\'' || c === '"' || c === '`') { quote = c; continue; }
      if (c === '(') depth++;
      else if (c === ')' && --depth === 0) break;
    }
    out.push(sql.slice(m.index, i + 1));
    re.lastIndex = i;
  }
  return out;
}

const Q = '[`"\\[]?';
const QE = '[`"\\]]?';

/**
 * Apply table-level declarations that parseCreateTable skips: single-column
 * PRIMARY KEY / UNIQUE, and simple CHECK bounds (`col >= n`, `col <= n`).
 * @param {object} info - parseCreateTable output (mutated)
 * @param {string[]} definitions - table-level constraint texts
 */
function enrich(info, definitions) {
  const byName = new Map(info.columns.map((c) => [c.name, c]));
  for (const def of definitions) {
    const pk = def.match(new RegExp(`PRIMARY\\s+KEY\\s*\\(\\s*${Q}(\\w+)${QE}\\s*\\)`, 'i'));
    if (pk && byName.has(pk[1])) byName.get(pk[1]).primary = true;
    const uq = def.match(new RegExp(`UNIQUE(?:\\s+(?:KEY|INDEX))?(?:\\s+${Q}\\w+${QE})?\\s*\\(\\s*${Q}(\\w+)${QE}\\s*\\)`, 'i'));
    if (uq && byName.has(uq[1])) byName.get(uq[1]).unique = true;
    for (const ck of def.matchAll(new RegExp(`CHECK\\s*\\(+\\s*${Q}(\\w+)${QE}\\s*(>=|<=|>|<)\\s*\\(?\\s*(-?\\d+(?:\\.\\d+)?)`, 'gi'))) {
      const col = byName.get(ck[1]);
      if (!col) continue;
      const n = Number(ck[3]);
      if (ck[2] === '>=') col.min = n;
      else if (ck[2] === '<=') col.max = n;
    }
  }
  return info;
}

/** Table-level definitions (constraints) of a CREATE TABLE statement. */
function tableConstraints(sql) {
  const start = sql.indexOf('(');
  const end = sql.lastIndexOf(')');
  if (start === -1 || end <= start) return [];
  const body = sql.slice(start + 1, end);
  const parts = []; let depth = 0; let quote = null; let cur = '';
  for (const c of body) {
    if (quote) { cur += c; if (c === quote) quote = null; continue; }
    if (c === '\'' || c === '"' || c === '`') quote = c;
    if (c === '(') depth++;
    if (c === ')') depth--;
    if (c === ',' && depth === 0) { parts.push(cur.trim()); cur = ''; continue; }
    cur += c;
  }
  if (cur.trim()) parts.push(cur.trim());
  // Column-level CHECKs too: `total decimal(10,2) CHECK (total >= 0)`.
  return parts.filter((p) => /^(CONSTRAINT|PRIMARY|UNIQUE|CHECK)\b/i.test(p) || /\bCHECK\s*\(/i.test(p));
}

function parseTable(sql, parseCreateTable) {
  const info = parseCreateTable(sql);
  return info ? enrich(info, tableConstraints(sql)) : null;
}

function pascal(table) {
  const singular = table.endsWith('ies') ? `${table.slice(0, -3)}y`
    : table.endsWith('ses') ? table.slice(0, -2)
      : table.endsWith('s') ? table.slice(0, -1) : table;
  return singular.split(/[_\W]+/).filter(Boolean).map((p) => p[0].toUpperCase() + p.slice(1)).join('');
}

function literal(v) {
  if (v === null || v === undefined) return 'null';
  const s = String(v).trim().replace(/^'(.*)'$/, '$1');
  if (/^-?\d+(\.\d+)?$/.test(s)) return s;
  if (/^(true|false)$/i.test(s)) return s.toLowerCase();
  return JSON.stringify(s);
}

/**
 * Map one column to a `t.*()` expression.
 * @param {{name, type, nullable, autoIncrement, primary, unique, default}} col
 * @param {Array<{column, referencedTable, referencedColumn}>} foreignKeys
 */
function fieldFor(col, foreignKeys) {
  const type = String(col.type || '').trim();
  const base = type.toLowerCase().replace(/\s*\(.*$/, '');
  const args = (type.match(/\(([^)]*)\)/) || [])[1];
  const fk = foreignKeys.find((f) => f.column === col.name);
  let expr;

  if (col.primary && (col.autoIncrement || /^(integer|int|bigint|serial|bigserial)$/.test(base))) return 't.id()';
  if (fk) {
    expr = `t.foreignId(${JSON.stringify(fk.referencedTable)}${fk.referencedColumn && fk.referencedColumn !== 'id' ? `, ${JSON.stringify(fk.referencedColumn)}` : ''})`;
  } else if (base === 'enum' && args) {
    const values = [...args.matchAll(/'((?:[^']|'')*)'/g)].map((x) => x[1].replace(/''/g, '\''));
    expr = `t.enum(${JSON.stringify(values)})`;
  } else if (/^(varchar|character|char|nvarchar|nchar)$/.test(base) || base === 'character varying') {
    expr = args && /^\d+$/.test(args.trim()) ? `t.string(${args.trim()})` : 't.string()';
  } else if (/^(text|tinytext|mediumtext|longtext|clob)$/.test(base)) {
    expr = 't.text()';
  } else if (base === 'tinyint' && args && args.trim() === '1') {
    expr = 't.boolean()';
  } else if (/^(bool|boolean)$/.test(base)) {
    expr = 't.boolean()';
  } else if (/^(bigint|bigserial|int8)$/.test(base)) {
    expr = 't.bigInteger()';
  } else if (/^(int|integer|smallint|tinyint|mediumint|serial|int4|int2)$/.test(base)) {
    expr = 't.integer()';
  } else if (/^(decimal|numeric)$/.test(base)) {
    const [p, s] = (args || '').split(',').map((x) => x.trim()).filter(Boolean);
    expr = p ? `t.decimal(${p}${s ? `, ${s}` : ''})` : 't.decimal()';
  } else if (/^(float|double|real|double precision)$/.test(base) || base === 'double') {
    expr = 't.float()';
  } else if (base === 'date') {
    expr = 't.date()';
  } else if (base === 'datetime') {
    expr = 't.datetime()';
  } else if (base.startsWith('timestamp')) {
    expr = 't.timestamp()';
  } else if (/^(json|jsonb)$/.test(base)) {
    expr = 't.json()';
  } else if (base === 'uuid') {
    expr = 't.uuid()';
  } else {
    expr = 't.text() /* TODO: unmapped type ' + type.replace(/\*\//g, '') + ' */';
  }

  if (col.min !== undefined) expr += `.min(${col.min})`;
  if (col.max !== undefined) expr += `.max(${col.max})`;
  if (col.nullable && !col.primary) expr += '.nullable()';
  if (col.unique) expr += '.unique()';
  if (col.default !== null && col.default !== undefined && !/(current_timestamp|now\(\)|nextval|::|^null$)/i.test(String(col.default).trim())) {
    let value = literal(col.default);
    if (expr.startsWith('t.boolean()')) value = value === '1' || value === 'true' ? 'true' : 'false';
    expr += `.default(${value})`;
  }
  if (SENSITIVE.test(col.name)) expr += '.hidden()';
  return expr;
}

/**
 * @param {{ tableName, columns, foreignKeys }} info - as returned by parseCreateTable
 * @returns {string} model source code
 */
function modelSource(info) {
  const names = new Set(info.columns.map((c) => c.name));
  const timestamps = names.has('created_at') && names.has('updated_at');
  const softDeletes = names.has('deleted_at');
  const lines = [];
  for (const col of info.columns) {
    if (timestamps && (col.name === 'created_at' || col.name === 'updated_at')) continue;
    if (softDeletes && col.name === 'deleted_at') continue;
    lines.push(`    ${col.name}: ${fieldFor(col, info.foreignKeys || [])},`);
  }
  const cls = pascal(info.tableName);
  return [
    `class ${cls} extends Model {`,
    `  static table = ${JSON.stringify(info.tableName)};`,
    `  static timestamps = ${timestamps};`,
    ...(softDeletes ? ['  static softDeletes = true;'] : []),
    '  static schema = {',
    ...lines,
    '  };',
    '}',
  ].join('\n');
}

function fileSource(infos) {
  return [
    '// Generated by `outlet schema pull`. Review before use.',
    'const { Model, t } = require(\'outlet-orm\');',
    '',
    infos.map(modelSource).join('\n\n'),
    '',
    `module.exports = { ${infos.map((i) => pascal(i.tableName)).join(', ')} };`,
    '',
  ].join('\n');
}

function fromSql(sql, parseCreateTable) {
  return splitCreateTables(sql).map((stmt) => parseTable(stmt, parseCreateTable)).filter(Boolean);
}

/** Read table definitions from a live connection. Table names are bound, never interpolated. */
async function fromDatabase(db, parseCreateTable) {
  await db.connect();
  const driver = db.driver;
  if (driver === 'sqlite') {
    const rows = await db.execute('SELECT sql FROM sqlite_master WHERE type = \'table\' AND name NOT LIKE \'sqlite_%\' AND sql IS NOT NULL');
    return rows.map((r) => parseTable(r.sql, parseCreateTable)).filter(Boolean);
  }
  if (driver === 'mysql') {
    const tables = await db.execute('SELECT table_name AS name FROM information_schema.tables WHERE table_schema = DATABASE() AND table_type = \'BASE TABLE\'');
    const out = [];
    for (const { name } of tables) {
      if (!/^[A-Za-z_][A-Za-z0-9_$]*$/.test(name)) continue;
      const [row] = await db.execute(`SHOW CREATE TABLE \`${name}\``);
      const info = parseTable(row['Create Table'], parseCreateTable);
      if (info) out.push(info);
    }
    return out;
  }
  if (driver === 'postgres') {
    const tables = await db.execute('SELECT table_name AS name FROM information_schema.tables WHERE table_schema = \'public\' AND table_type = \'BASE TABLE\'');
    const out = [];
    for (const { name } of tables) {
      const cols = await db.execute(
        `SELECT c.column_name, c.data_type, c.character_maximum_length, c.numeric_precision, c.numeric_scale,
                c.is_nullable, c.column_default,
                EXISTS (SELECT 1 FROM information_schema.table_constraints tc
                        JOIN information_schema.key_column_usage k ON k.constraint_name = tc.constraint_name
                        WHERE tc.table_name = c.table_name AND k.column_name = c.column_name AND tc.constraint_type = 'PRIMARY KEY') AS is_primary,
                EXISTS (SELECT 1 FROM information_schema.table_constraints tc
                        JOIN information_schema.key_column_usage k ON k.constraint_name = tc.constraint_name
                        WHERE tc.table_name = c.table_name AND k.column_name = c.column_name AND tc.constraint_type = 'UNIQUE') AS is_unique
         FROM information_schema.columns c WHERE c.table_schema = 'public' AND c.table_name = $1 ORDER BY c.ordinal_position`, [name]);
      const fks = await db.execute(
        `SELECT k.column_name AS column, ccu.table_name AS referenced_table, ccu.column_name AS referenced_column
         FROM information_schema.table_constraints tc
         JOIN information_schema.key_column_usage k ON k.constraint_name = tc.constraint_name
         JOIN information_schema.constraint_column_usage ccu ON ccu.constraint_name = tc.constraint_name
         WHERE tc.constraint_type = 'FOREIGN KEY' AND tc.table_name = $1`, [name]);
      const checks = await db.execute(
        `SELECT pg_get_constraintdef(c.oid) AS def FROM pg_constraint c
         JOIN pg_class t ON t.oid = c.conrelid JOIN pg_namespace n ON n.oid = t.relnamespace
         WHERE c.contype = 'c' AND n.nspname = 'public' AND t.relname = $1`, [name]);
      out.push(enrich({
        tableName: name,
        columns: cols.map((c) => ({
          name: c.column_name,
          type: c.data_type === 'character varying' && c.character_maximum_length ? `varchar(${c.character_maximum_length})`
            : c.data_type === 'numeric' && c.numeric_precision ? `numeric(${c.numeric_precision},${c.numeric_scale || 0})`
              : c.data_type,
          nullable: c.is_nullable === 'YES',
          primary: Boolean(c.is_primary),
          autoIncrement: /nextval/.test(String(c.column_default || '')),
          unique: Boolean(c.is_unique),
          default: c.column_default,
        })),
        foreignKeys: fks.map((f) => ({ column: f.column, referencedTable: f.referenced_table, referencedColumn: f.referenced_column })),
      }, checks.map((c) => c.def)));
    }
    return out;
  }
  throw new Error(`Unsupported driver: ${driver}`);
}

module.exports = { enrich, tableConstraints, parseTable, splitCreateTables, fieldFor, modelSource, fileSource, fromSql, fromDatabase, pascal };
