/**
 * Tagged-template SQL fragments.
 *
 *   User.query().whereRaw(sql`LOWER(email) = ${input}`)
 *
 * Every interpolated value becomes a bound `?` parameter, so it can never be
 * spliced into the SQL text. Nested fragments are inlined with their bindings.
 * `sql.raw(text)` marks trusted text; `sql.id(name)` inserts a checked identifier.
 */

class SqlFragment {
  constructor(text, bindings = []) {
    this.sql = text;
    this.bindings = bindings;
    Object.freeze(this);
  }

  toString() {
    return this.sql;
  }
}

class TrustedSql {
  constructor(text) {
    this.text = String(text);
  }
}

const IDENT_PART = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

function sql(strings, ...values) {
  if (!Array.isArray(strings) || !Array.isArray(strings.raw)) {
    throw new TypeError('sql must be used as a tagged template: sql`...`');
  }
  let text = strings[0];
  const bindings = [];
  values.forEach((value, i) => {
    if (value instanceof SqlFragment) {
      text += value.sql;
      bindings.push(...value.bindings);
    } else if (value instanceof TrustedSql) {
      text += value.text;
    } else if (Array.isArray(value)) {
      if (value.length === 0) throw new Error('sql: cannot interpolate an empty array');
      text += value.map(() => '?').join(', ');
      bindings.push(...value);
    } else {
      text += '?';
      bindings.push(value);
    }
    text += strings[i + 1];
  });
  return new SqlFragment(text, bindings);
}

/** Mark text as trusted SQL. Never pass user input here. */
sql.raw = (text) => new TrustedSql(text);

/** Insert a validated identifier such as `users.email`. */
sql.id = (name) => {
  if (typeof name !== 'string' || !name.split('.').every((p) => IDENT_PART.test(p))) {
    throw new Error(`Invalid SQL identifier: ${String(name)}`);
  }
  return new TrustedSql(name);
};

sql.join = (fragments, separator = ', ') => {
  const parts = fragments.map((f) => (f instanceof SqlFragment ? f : sql`${f}`));
  return new SqlFragment(
    parts.map((p) => p.sql).join(separator),
    parts.flatMap((p) => p.bindings)
  );
};

const settings = {
  // On by default since 17.0.0: plain strings in *Raw methods are refused.
  // OUTLET_STRICT_RAW=0 (or false) restores the 16.x behaviour during a migration.
  strictRaw: !['0', 'false', 'off'].includes(String(process.env.OUTLET_STRICT_RAW || '').toLowerCase())
};

/**
 * Normalize the input of a *Raw method into `{ sql, bindings }`.
 * Plain strings are refused when strict raw mode is on.
 */
function normalizeRaw(input, bindings, method, { allowBindings = true } = {}) {
  let out;
  if (input instanceof SqlFragment) {
    if (bindings && bindings.length) {
      throw new Error(`${method}(): pass bindings inside the sql\`\` fragment, not as a second argument`);
    }
    out = { sql: input.sql, bindings: [...input.bindings] };
  } else if (typeof input === 'string') {
    if (settings.strictRaw) {
      throw new Error(
        `${method}(): plain strings are refused (strict raw mode, default since 17.0.0). `
        + `Use the sql\`\` tag: ${method}(sql\`...\`), or set OUTLET_STRICT_RAW=0 while migrating.`
      );
    }
    out = { sql: input, bindings: bindings || [] };
  } else {
    throw new TypeError(`${method}() expects a string or an sql\`\` fragment`);
  }
  if (!allowBindings && out.bindings.length) {
    throw new Error(`${method}() does not support bound values`);
  }
  return out;
}

module.exports = { sql, SqlFragment, TrustedSql, normalizeRaw, settings };
