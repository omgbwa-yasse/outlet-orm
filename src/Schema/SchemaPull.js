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

  if (col.nullable && !col.primary) expr += '.nullable()';
  if (col.unique) expr += '.unique()';
  if (col.default !== null && col.default !== undefined && !/(current_timestamp|now\(\)|nextval|::)/i.test(String(col.default))) {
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
  return splitCreateTables(sql).map(parseCreateTable).filter(Boolean);
}

/** Read table definitions from a live connection. Table names are bound, never interpolated. */
async function fromDatabase(db, parseCreateTable) {
  await db.connect();
  const driver = db.driver;
  if (driver === 'sqlite') {
    const rows = await db.execute('SELECT sql FROM sqlite_master WHERE type = \'table\' AND name NOT LIKE \'sqlite_%\' AND sql IS NOT NULL');
    return rows.map((r) => parseCreateTable(r.sql)).filter(Boolean);
  }
  if (driver === 'mysql') {
    const tables = await db.execute('SELECT table_name AS name FROM information_schema.tables WHERE table_schema = DATABASE() AND table_type = \'BASE TABLE\'');
    const out = [];
    for (const { name } of tables) {
      if (!/^[A-Za-z_][A-Za-z0-9_$]*$/.test(name)) continue;
      const [row] = await db.execute(`SHOW CREATE TABLE \`${name}\``);
      const info = parseCreateTable(row['Create Table']);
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
      out.push({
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
      });
    }
    return out;
  }
  throw new Error(`Unsupported driver: ${driver}`);
}

module.exports = { splitCreateTables, fieldFor, modelSource, fileSource, fromSql, fromDatabase, pascal };
