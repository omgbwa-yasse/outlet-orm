/**
 * Declarative invariants: one definition is checked by the application on
 * save() AND emitted as a CHECK constraint by Model.defineColumns().
 *
 *   static invariants = {
 *     positive_balance: inv.gte('balance', 0),
 *     ordered_dates:    inv.lt('starts_at', inv.col('ends_at')),
 *     closed_has_date:  inv.when(inv.eq('status', 'closed'), inv.notNull('closed_at')),
 *     custom:           (m) => m.items.length < 100,   // application only
 *   };
 *
 * Like SQL CHECK, a comparison involving NULL passes (use notNull to forbid it).
 */

const IDENT = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

function assertColumn(col) {
  if (typeof col !== 'string' || !IDENT.test(col)) throw new Error(`Invalid invariant column: ${String(col)}`);
  return col;
}

class ColumnRef {
  constructor(name) { this.name = assertColumn(name); }
}

function sqlLiteral(v) {
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw new Error('Invariant values must be finite numbers');
    return String(v);
  }
  if (typeof v === 'string') return `'${v.replace(/'/g, '\'\'')}'`;
  throw new Error('Invariant values must be numbers, strings or inv.col() references');
}

function assertValue(v) {
  if (v instanceof ColumnRef) return v;
  sqlLiteral(v); // validates
  return v;
}

const resolve = (operand, attrs) => (operand instanceof ColumnRef ? attrs[operand.name] : operand);
const operandSql = (operand) => (operand instanceof ColumnRef ? operand.name : sqlLiteral(operand));
const isNull = (v) => v === null || v === undefined;

function toComparable(v) {
  if (v instanceof Date) return v.getTime();
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) && !isNaN(Date.parse(v))) return Date.parse(v);
  return v;
}

class Invariant {
  constructor(test, sql, label) {
    this._test = test;
    this._sql = sql;
    this.label = label;
  }

  /** @returns {boolean} true when attrs satisfy the invariant (NULL passes, like SQL). */
  test(attrs) {
    const r = this._test(attrs);
    return r === null ? true : r;
  }

  /** Three-valued result: true, false or null (unknown). @private */
  evaluate(attrs) { return this._test(attrs); }

  /** @param {string} driver */
  toSql(driver) { return this._sql(driver); }
}

const OPS = {
  eq: ['=', (a, b) => a === b],
  ne: ['<>', (a, b) => a !== b],
  lt: ['<', (a, b) => a < b],
  lte: ['<=', (a, b) => a <= b],
  gt: ['>', (a, b) => a > b],
  gte: ['>=', (a, b) => a >= b],
};

const inv = {
  col: (name) => new ColumnRef(name),
};

for (const [name, [sqlOp, fn]] of Object.entries(OPS)) {
  inv[name] = (column, value) => {
    assertColumn(column);
    assertValue(value);
    return new Invariant(
      (attrs) => {
        const a = attrs[column]; const b = resolve(value, attrs);
        if (isNull(a) || isNull(b)) return null;
        return fn(toComparable(a), toComparable(b));
      },
      () => `${column} ${sqlOp} ${operandSql(value)}`,
      `${column} ${sqlOp} ${value instanceof ColumnRef ? value.name : JSON.stringify(value)}`
    );
  };
}

inv.between = (column, lo, hi) => inv.and(inv.gte(column, lo), inv.lte(column, hi));

inv.in = (column, values) => {
  assertColumn(column);
  if (!Array.isArray(values) || values.length === 0) throw new Error('inv.in() expects a non-empty array');
  values.forEach(assertValue);
  return new Invariant(
    (attrs) => (isNull(attrs[column]) ? null : values.map(String).includes(String(attrs[column]))),
    () => `${column} IN (${values.map(sqlLiteral).join(', ')})`,
    `${column} in [${values.join(', ')}]`
  );
};

inv.notNull = (column) => {
  assertColumn(column);
  return new Invariant((attrs) => !isNull(attrs[column]), () => `${column} IS NOT NULL`, `${column} is not null`);
};

inv.isNull = (column) => {
  assertColumn(column);
  return new Invariant((attrs) => isNull(attrs[column]), () => `${column} IS NULL`, `${column} is null`);
};

const LENGTH_FN = { mysql: 'CHAR_LENGTH', postgres: 'char_length', postgresql: 'char_length', sqlite: 'length' };

/** Length comparison: inv.length('name', '<=', 50). */
inv.length = (column, op, n) => {
  assertColumn(column);
  const entry = Object.values(OPS).find(([s]) => s === op);
  if (!entry) throw new Error(`inv.length(): unsupported operator ${op}`);
  if (!Number.isInteger(n) || n < 0) throw new Error('inv.length(): length must be a non-negative integer');
  return new Invariant(
    (attrs) => (isNull(attrs[column]) ? null : entry[1]([...String(attrs[column])].length, n)),
    (driver) => `${LENGTH_FN[driver] || 'length'}(${column}) ${op} ${n}`,
    `length(${column}) ${op} ${n}`
  );
};

/** Kleene three-valued logic, matching SQL. */
inv.and = (...parts) => new Invariant(
  (attrs) => {
    const r = parts.map((p) => p.evaluate(attrs));
    if (r.includes(false)) return false;
    return r.includes(null) ? null : true;
  },
  (driver) => parts.map((p) => `(${p.toSql(driver)})`).join(' AND '),
  parts.map((p) => p.label).join(' and ')
);

inv.or = (...parts) => new Invariant(
  (attrs) => {
    const r = parts.map((p) => p.evaluate(attrs));
    if (r.includes(true)) return true;
    return r.includes(null) ? null : false;
  },
  (driver) => parts.map((p) => `(${p.toSql(driver)})`).join(' OR '),
  parts.map((p) => p.label).join(' or ')
);

inv.not = (p) => new Invariant(
  (attrs) => { const r = p.evaluate(attrs); return r === null ? null : !r; },
  (driver) => `NOT (${p.toSql(driver)})`,
  `not (${p.label})`
);

/**
 * Implication: when `cond` holds, `then` must hold (NOT cond OR then).
 * Three-valued logic makes a NULL condition pass, exactly like the CHECK.
 */
inv.when = (cond, then) => {
  const out = inv.or(inv.not(cond), then);
  out.label = `when ${cond.label} then ${then.label}`;
  return out;
};

/**
 * Check a model's invariants against attributes.
 * @returns {Array<{ name: string, message: string }>}
 */
function checkInvariants(Model, attrs) {
  const failures = [];
  for (const [name, def] of Object.entries(Model.invariants || {})) {
    let ok;
    if (def instanceof Invariant) ok = def.test(attrs);
    else if (typeof def === 'function') ok = def(attrs) !== false;
    else throw new TypeError(`Invariant "${name}" must be built with inv.*() or be a function`);
    if (!ok) failures.push({ name, message: `invariant "${name}" violated${def.label ? ` (${def.label})` : ''}` });
  }
  return failures;
}

module.exports = { inv, Invariant, ColumnRef, checkInvariants, LENGTH_FN };
