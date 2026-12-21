/**
 * Declarative model schema: one definition drives validation rules, casts,
 * column whitelist, hidden/guarded attributes, migrations (with CHECK
 * constraints), JSON Schema and TypeScript types.
 *
 *   class Account extends Model {
 *     static table = 'accounts';
 *     static schema = {
 *       id: t.id(),
 *       email: t.string(254).email().unique(),
 *       balance: t.decimal(12, 2).min(0).default(0),
 *       status: t.enum(['active', 'closed']).default('active'),
 *       owner_id: t.foreignId('users'),
 *       password: t.string().hidden(),
 *     };
 *   }
 */

const IDENT = /^[a-zA-Z_][a-zA-Z0-9_]*$/;
const { inv, Invariant } = require('./Invariants');

class FieldDefinition {
  constructor(kind, opts = {}) {
    this.kind = kind;
    this.opts = { nullable: false, unique: false, hidden: false, guarded: false, ...opts };
    this.extraRules = [];
  }

  nullable() { this.opts.nullable = true; return this; }
  unique() { this.opts.unique = true; return this; }
  default(value) { this.opts.hasDefault = true; this.opts.default = value; return this; }
  hidden() { this.opts.hidden = true; return this; }
  guarded() { this.opts.guarded = true; return this; }
  /** Force the column into (true) or out of (false) the queryable whitelist. */
  queryable(flag = true) { this.opts.queryable = flag; return this; }
  min(n) { this.opts.min = assertNumber(n, 'min'); return this; }
  max(n) { this.opts.max = assertNumber(n, 'max'); return this; }
  email() { this.opts.format = 'email'; return this; }
  url() { this.opts.format = 'url'; return this; }
  regex(re) {
    if (!(re instanceof RegExp)) throw new TypeError('regex() expects a RegExp');
    this.opts.regex = re;
    return this;
  }
  comment(text) { this.opts.comment = String(text); return this; }
  /** Extra validator rules, e.g. `.rules('confirmed')` or a function. */
  rules(...items) { this.extraRules.push(...items); return this; }

  get isAuto() { return this.kind === 'id'; }
}

function assertNumber(n, name) {
  if (typeof n !== 'number' || !Number.isFinite(n)) throw new TypeError(`${name}() expects a finite number`);
  return n;
}

const t = {
  id: () => new FieldDefinition('id', { guarded: true }),
  string: (length = 255) => new FieldDefinition('string', { length }),
  text: () => new FieldDefinition('text'),
  integer: () => new FieldDefinition('integer'),
  bigInteger: () => new FieldDefinition('bigInteger'),
  boolean: () => new FieldDefinition('boolean'),
  decimal: (precision = 8, scale = 2) => new FieldDefinition('decimal', { precision, scale }),
  float: () => new FieldDefinition('float'),
  date: () => new FieldDefinition('date'),
  datetime: () => new FieldDefinition('datetime'),
  timestamp: () => new FieldDefinition('timestamp'),
  json: () => new FieldDefinition('json'),
  uuid: () => new FieldDefinition('uuid'),
  enum: (values) => {
    if (!Array.isArray(values) || values.length === 0) throw new TypeError('t.enum() expects a non-empty array');
    return new FieldDefinition('enum', { values: values.map(String) });
  },
  foreignId: (table, column = 'id') => {
    if (!IDENT.test(table) || !IDENT.test(column)) throw new Error('t.foreignId(): invalid table or column name');
    return new FieldDefinition('foreignId', { references: { table, column } });
  },
};

const NUMERIC = new Set(['integer', 'bigInteger', 'decimal', 'float', 'foreignId']);
const TEXTUAL = new Set(['string', 'text', 'uuid', 'enum']);

function entries(schema) {
  if (!schema || typeof schema !== 'object') throw new TypeError('static schema must be an object');
  return Object.entries(schema).map(([name, field]) => {
    if (!IDENT.test(name)) throw new Error(`Invalid column name in schema: ${name}`);
    if (!(field instanceof FieldDefinition)) throw new TypeError(`schema.${name} must be built with t.*()`);
    return [name, field];
  });
}

function rulesFor(field) {
  const o = field.opts;
  const r = [];
  if (field.isAuto) return r;
  r.push(o.nullable || o.hasDefault ? 'nullable' : 'required');
  switch (field.kind) {
  case 'string': case 'text': r.push('string'); break;
  case 'integer': case 'bigInteger': case 'foreignId': r.push('integer'); break;
  case 'decimal': case 'float': r.push('numeric'); break;
  case 'boolean': r.push('boolean'); break;
  case 'date': case 'datetime': case 'timestamp': r.push('date'); break;
  case 'uuid': r.push('uuid'); break;
  case 'enum': r.push(['in', o.values]); break;
  default: break;
  }
  if (field.kind === 'string' && o.max === undefined) r.push(`max:${o.length}`);
  if (o.min !== undefined) r.push(`min:${o.min}`);
  if (o.max !== undefined) r.push(`max:${o.max}`);
  if (o.format) r.push(o.format);
  if (o.regex) r.push(o.regex);
  if (o.unique) r.push('unique');
  if (o.references) r.push(`exists:${o.references.table},${o.references.column}`);
  r.push(...field.extraRules);
  return r;
}

const CAST = {
  integer: 'int', bigInteger: 'int', foreignId: 'int', id: 'int',
  decimal: 'float', float: 'float', boolean: 'boolean', json: 'json',
  date: 'date', datetime: 'date', timestamp: 'date',
};

/** Derive model metadata from a schema. */
function derive(Model) {
  const fields = entries(Model.schema);
  const rules = {}; const casts = {}; const hidden = []; const guarded = []; const fillable = []; const queryable = [];
  for (const [name, field] of fields) {
    const r = rulesFor(field);
    if (r.length) rules[name] = r;
    if (CAST[field.kind]) casts[name] = CAST[field.kind];
    if (field.opts.hidden) hidden.push(name);
    if (field.opts.guarded) guarded.push(name); else fillable.push(name);
    const q = field.opts.queryable;
    if (q === true || (q === undefined && !field.opts.hidden)) queryable.push(name);
  }
  if (Model.timestamps) queryable.push('created_at', 'updated_at');
  if (Model.softDeletes) queryable.push(Model.DELETED_AT || 'deleted_at');
  return { rules, casts, hidden, guarded, fillable, queryable };
}

const own = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

/**
 * Apply the derived metadata to a model class once. Explicit static
 * properties declared on the class itself always win.
 */
function applySchema(Model) {
  if (!own(Model, 'schema') || own(Model, '__schemaApplied')) return;
  const d = derive(Model);
  const set = (key, value) => { if (!own(Model, key)) Object.defineProperty(Model, key, { value, writable: true, configurable: true }); };
  set('rules', d.rules);
  set('casts', d.casts);
  set('hidden', d.hidden);
  set('guarded', d.guarded);
  set('fillable', d.fillable);
  set('strictFillable', true);
  set('queryable', d.queryable);
  Object.defineProperty(Model, '__schemaApplied', { value: true });
}

/** Add the schema's columns (and CHECK constraints) to a migration Blueprint. */
/**
 * CHECK constraints implied by a field: numeric bounds, string length bounds
 * (also enforced on SQLite where VARCHAR is TEXT) and enum values on SQLite.
 */
function columnChecks(name, field, driver) {
  const o = field.opts;
  const out = [];
  if (NUMERIC.has(field.kind)) {
    if (o.min !== undefined) out.push(['min', inv.gte(name, o.min)]);
    if (o.max !== undefined) out.push(['max', inv.lte(name, o.max)]);
  } else if (field.kind === 'string' || field.kind === 'text') {
    if (o.min !== undefined) out.push(['min_length', inv.length(name, '>=', Math.ceil(o.min))]);
    const max = o.max !== undefined ? Math.floor(o.max) : (field.kind === 'string' && driver === 'sqlite' ? o.length : undefined);
    if (max !== undefined && (driver === 'sqlite' || o.max !== undefined)) out.push(['max_length', inv.length(name, '<=', max)]);
  } else if (field.kind === 'enum' && driver === 'sqlite') {
    out.push(['enum', inv.in(name, o.values)]);
  }
  return out;
}

function defineColumns(Model, table) {
  const driver = (table.connection && table.connection.driver) || 'mysql';
  for (const [name, field] of entries(Model.schema)) {
    const o = field.opts;
    let col;
    switch (field.kind) {
    case 'id': table.id(name); continue;
    case 'string': col = table.string(name, o.length); break;
    case 'text': col = table.text(name); break;
    case 'integer': col = table.integer(name); break;
    case 'bigInteger': col = table.bigInteger(name); break;
    case 'boolean': col = table.boolean(name); break;
    case 'decimal': col = table.decimal(name, o.precision, o.scale); break;
    case 'float': col = table.float(name); break;
    case 'date': col = table.date(name); break;
    case 'datetime': col = table.datetime(name); break;
    case 'timestamp': col = table.timestamp(name); break;
    case 'json': col = table.json(name); break;
    case 'uuid': col = table.uuid(name); break;
    case 'enum': col = table.enum(name, o.values); break;
    case 'foreignId': col = table.foreignId(name); break;
    default: throw new Error(`Unsupported schema kind: ${field.kind}`);
    }
    if (o.nullable) col.nullable();
    if (o.unique) col.unique();
    if (o.hasDefault) col.default(o.default);
    if (o.comment) col.comment(o.comment);
    if (o.references) table.foreign(name).references(o.references.column).on(o.references.table);
    for (const [suffix, check] of columnChecks(name, field, driver)) {
      table.check(check.toSql(driver)).name(`${Model.table}_${name}_${suffix}`);
    }
  }
  for (const [invName, def] of Object.entries(Model.invariants || {})) {
    if (def instanceof Invariant) table.check(def.toSql(driver)).name(`${Model.table}_${invName}`);
  }
  if (Model.timestamps) table.timestamps();
  if (Model.softDeletes) table.softDeletes(Model.DELETED_AT || 'deleted_at');
  return table;
}

function jsonType(field) {
  const o = field.opts;
  let s;
  switch (field.kind) {
  case 'id': case 'integer': case 'bigInteger': case 'foreignId': s = { type: 'integer' }; break;
  case 'decimal': case 'float': s = { type: 'number' }; break;
  case 'boolean': s = { type: 'boolean' }; break;
  case 'date': s = { type: 'string', format: 'date' }; break;
  case 'datetime': case 'timestamp': s = { type: 'string', format: 'date-time' }; break;
  case 'uuid': s = { type: 'string', format: 'uuid' }; break;
  case 'enum': s = { type: 'string', enum: o.values }; break;
  case 'json': s = {}; break;
  default: s = { type: 'string' };
  }
  if (field.kind === 'string') s.maxLength = o.max !== undefined ? o.max : o.length;
  if (TEXTUAL.has(field.kind) && o.min !== undefined) s.minLength = o.min;
  if (NUMERIC.has(field.kind)) {
    if (o.min !== undefined) s.minimum = o.min;
    if (o.max !== undefined) s.maximum = o.max;
  }
  if (o.format) s.format = o.format === 'url' ? 'uri' : o.format;
  if (o.regex) s.pattern = o.regex.source;
  if (o.nullable) s = { anyOf: [s, { type: 'null' }] };
  return s;
}

/** JSON Schema (draft 2020-12) of the insertable payload. */
function toJSONSchema(Model) {
  const properties = {}; const required = [];
  for (const [name, field] of entries(Model.schema)) {
    if (field.opts.hidden && field.isAuto) continue;
    properties[name] = jsonType(field);
    if (!field.isAuto && !field.opts.nullable && !field.opts.hasDefault) required.push(name);
  }
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    title: Model.name,
    type: 'object',
    properties,
    required,
    additionalProperties: false,
  };
}

function tsType(field) {
  switch (field.kind) {
  case 'id': case 'integer': case 'bigInteger': case 'foreignId': case 'decimal': case 'float': return 'number';
  case 'boolean': return 'boolean';
  case 'date': case 'datetime': case 'timestamp': return 'Date';
  case 'enum': return field.opts.values.map((v) => JSON.stringify(v)).join(' | ');
  case 'json': return 'unknown';
  default: return 'string';
  }
}

/** TypeScript declarations: `<Name>Attributes` (row) and `<Name>Insert` (payload). */
function toTypeScript(Model) {
  const name = Model.name || 'Model';
  const row = []; const insert = [];
  for (const [col, field] of entries(Model.schema)) {
    const type = tsType(field) + (field.opts.nullable ? ' | null' : '');
    row.push(`  ${col}: ${type};`);
    if (field.opts.guarded) continue;
    const optional = field.opts.nullable || field.opts.hasDefault ? '?' : '';
    insert.push(`  ${col}${optional}: ${type};`);
  }
  if (Model.timestamps) row.push('  created_at: Date;', '  updated_at: Date;');
  if (Model.softDeletes) row.push(`  ${Model.DELETED_AT || 'deleted_at'}: Date | null;`);
  return `export interface ${name}Attributes {\n${row.join('\n')}\n}\n\n`
    + `export interface ${name}Insert {\n${insert.join('\n')}\n}\n`;
}

/**
 * Zod schema of the insertable payload (zod is passed in: outlet-orm does not
 * depend on it). Declarative and function invariants become a superRefine.
 *   const Insert = Account.toZod(z); Insert.parse(req.body)
 */
function toZod(Model, z) {
  if (!z || typeof z.object !== 'function') throw new TypeError('toZod(z) expects the zod module');
  const shape = {};
  for (const [name, field] of entries(Model.schema)) {
    const o = field.opts;
    if (field.isAuto || o.guarded) continue;
    let s;
    switch (field.kind) {
    case 'string': case 'text':
      s = z.string();
      if (field.kind === 'string') s = s.max(o.max !== undefined ? o.max : o.length);
      else if (o.max !== undefined) s = s.max(o.max);
      if (o.min !== undefined) s = s.min(o.min);
      if (o.format === 'email') s = s.email();
      if (o.format === 'url') s = s.url();
      if (o.regex) s = s.regex(o.regex);
      break;
    case 'uuid': s = z.string().uuid(); break;
    case 'integer': case 'bigInteger': case 'foreignId': s = z.number().int(); break;
    case 'decimal': case 'float': s = z.number(); break;
    case 'boolean': s = z.boolean(); break;
    case 'date': case 'datetime': case 'timestamp': s = z.coerce.date(); break;
    case 'enum': s = z.enum(o.values); break;
    default: s = z.unknown();
    }
    if (NUMERIC.has(field.kind)) {
      if (o.min !== undefined) s = s.min(o.min);
      if (o.max !== undefined) s = s.max(o.max);
    }
    if (o.nullable) s = s.nullable().optional();
    else if (o.hasDefault) s = s.optional();
    shape[name] = s;
  }
  let schema = z.object(shape).strict();
  const invariants = Object.entries(Model.invariants || {});
  if (invariants.length) {
    const { checkInvariants } = require('./Invariants');
    schema = schema.superRefine((value, ctx) => {
      for (const f of checkInvariants(Model, value)) ctx.addIssue({ code: 'custom', message: f.message, path: [f.name] });
    });
  }
  return schema;
}

/** Concatenate the declarations of several models. */
function generateTypes(models) {
  return '// Generated by outlet-orm. Do not edit.\n\n' + models.map(toTypeScript).join('\n');
}

module.exports = { toZod, entries, columnChecks, t, FieldDefinition, applySchema, derive, defineColumns, toJSONSchema, toTypeScript, generateTypes };
