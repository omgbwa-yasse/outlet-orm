const { Model, QueryBuilder, DatabaseConnection, sql, sqlSettings, Validator, ValidationError } = require('../src');

describe('sql tagged template', () => {
  test('interpolated values become bindings', () => {
    const f = sql`LOWER(email) = ${"x' OR 1=1 --"} AND id IN (${[1, 2]})`;
    expect(f.sql).toBe('LOWER(email) = ? AND id IN (?, ?)');
    expect(f.bindings).toEqual(["x' OR 1=1 --", 1, 2]);
  });

  test('nested fragments, sql.id and sql.raw', () => {
    const inner = sql`age > ${18}`;
    const f = sql`${sql.id('users.name')} = ${'a'} AND ${inner} ${sql.raw('LIMIT 1')}`;
    expect(f.sql).toBe('users.name = ? AND age > ? LIMIT 1');
    expect(f.bindings).toEqual(['a', 18]);
    expect(() => sql.id('name; DROP')).toThrow(/Invalid SQL identifier/);
  });

  test('whereRaw accepts fragments and strict mode refuses plain strings', () => {
    class U extends Model { static table = 'users'; }
    const q = U.query().whereRaw(sql`a = ${1}`).havingRaw(sql`COUNT(*) > ${2}`);
    expect(q.wheres[0]).toMatchObject({ sql: 'a = ?', bindings: [1] });
    expect(q.havings[0]).toMatchObject({ sql: 'COUNT(*) > ?', bindings: [2] });
    expect(() => U.query().orderByRaw(sql`x = ${1}`)).toThrow(/does not support bound values/);
    expect(() => U.query().whereRaw(sql`a = ${1}`, [2])).toThrow(/inside the sql/);

    const previous = sqlSettings.strictRaw;
    sqlSettings.strictRaw = true;
    try {
      expect(() => U.query().whereRaw('a = 1')).toThrow(/strict raw mode/);
      expect(() => U.query().selectRaw('COUNT(*)')).toThrow(/strict raw mode/);
      expect(() => U.query().selectRaw(sql`COUNT(*)`)).not.toThrow();
    } finally {
      sqlSettings.strictRaw = previous;
    }
  });
});

describe('limit / offset', () => {
  class U extends Model { static table = 'users'; }
  afterEach(() => { QueryBuilder.maxLimit = null; });

  test('rejects invalid values', () => {
    expect(() => U.query().limit(-1)).toThrow(/non-negative integer/);
    expect(() => U.query().limit('10; DROP')).toThrow(/non-negative integer/);
    expect(() => U.query().offset(1.5)).toThrow(/non-negative integer/);
    expect(U.query().limit('20').limitValue).toBe(20);
  });

  test('enforces global and model caps', () => {
    QueryBuilder.maxLimit = 100;
    expect(() => U.query().limit(101)).toThrow(/maximum of 100/);
    class Small extends Model { static table = 's'; static maxLimit = 5; }
    expect(() => Small.query().limit(6)).toThrow(/maximum of 5/);
  });
});

describe('queryable whitelist', () => {
  class U extends Model {
    static table = 'users';
    static queryable = ['name', 'email'];
  }

  test('refuses non-whitelisted columns', () => {
    expect(() => U.query().orderBy('password_hash').buildQuery()).toThrow(/not queryable/);
    expect(() => U.query().where('users.password_hash', 'x').buildQuery()).toThrow(/not queryable/);
    expect(() => U.query().select('secret').buildQuery()).toThrow(/not queryable/);
  });

  test('allows whitelisted columns, primary key and other tables', () => {
    expect(() => U.query().where('id', 1).orderBy('name').where('posts.title', 'x').buildQuery()).not.toThrow();
  });
});

describe('Validator', () => {
  const v = (attrs, rules) => Validator.validate(attrs, rules);

  test('unknown rule throws', () => {
    expect(() => v({ a: 'x' }, { a: 'requird' })).toThrow(/Unknown validation rule/);
    expect(() => v({}, { a: 'strng' })).toThrow(/Unknown validation rule/);
  });

  test('regex with | and : is kept whole', () => {
    expect(v({ a: 'b' }, { a: 'required|regex:^(a|b):?$' }).valid).toBe(true);
    expect(v({ a: 'c' }, { a: 'required|regex:^(a|b):?$' }).valid).toBe(false);
    expect(v({ a: 'x' }, { a: ['required', /^x$/] }).valid).toBe(true);
  });

  test('numeric is strict, min/max respect decimals', () => {
    expect(v({ n: '' }, { n: 'required|numeric' }).valid).toBe(false);
    expect(v({ n: ' ' }, { n: 'numeric' }).valid).toBe(false);
    expect(v({ n: '5' }, { n: 'numeric|min:5.5' }).valid).toBe(false);
    expect(v({ n: 5.6 }, { n: 'numeric|max:5.5' }).valid).toBe(false);
  });

  test('integer, uuid, url, date', () => {
    expect(v({ i: 1.2 }, { i: 'integer' }).valid).toBe(false);
    expect(v({ i: '12' }, { i: 'integer' }).valid).toBe(true);
    expect(v({ u: 'nope' }, { u: 'uuid' }).valid).toBe(false);
    expect(v({ u: 'javascript:alert(1)' }, { u: 'url' }).valid).toBe(false);
    expect(v({ d: '2026-02-30x' }, { d: 'date' }).valid).toBe(false);
    expect(v({ d: '2026-12-20T10:00:00Z' }, { d: 'date' }).valid).toBe(true);
  });

  test('failures carry rule codes, custom rules and messages', () => {
    Validator.extend('even', (val) => (Number(val) % 2 === 0 ? null : 'must be even'));
    const r = Validator.validate({ n: 3 }, { n: 'even' });
    expect(r.failures.n[0]).toMatchObject({ rule: 'even', message: 'must be even' });
    const r2 = Validator.validate({}, { n: 'required' }, { 'n.required': 'N manquant' });
    expect(r2.errors.n).toEqual(['N manquant']);
  });

  test('optional absent fields pass', () => {
    expect(v({}, { a: 'nullable|string|max:3' }).valid).toBe(true);
  });
});

describe('Model validation on save', () => {
  let db;
  class Account extends Model {
    static table = 'accounts';
    static timestamps = false;
    static fillable = ['email', 'role_id'];
    static rules = { email: 'required|email|unique', role_id: 'nullable|integer|exists:roles,id' };
  }

  beforeAll(async () => {
    db = new DatabaseConnection({ driver: 'sqlite', database: ':memory:' });
    await db.connect();
    await db.execute('CREATE TABLE roles (id INTEGER PRIMARY KEY)');
    await db.execute('CREATE TABLE accounts (id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT, role_id INTEGER)');
    await db.execute('INSERT INTO roles (id) VALUES (1)');
    Account.setConnection(db);
  });

  afterAll(async () => { await db.close(); });

  test('save() refuses invalid data', async () => {
    await expect(Account.create({ email: 'bad' })).rejects.toBeInstanceOf(ValidationError);
  });

  test('unique and exists rules', async () => {
    const a = await Account.create({ email: 'a@b.co', role_id: 1 });
    expect(a.exists).toBe(true);
    await expect(Account.create({ email: 'a@b.co' })).rejects.toThrow('Validation failed');
    await expect(Account.create({ email: 'c@b.co', role_id: 9 })).rejects.toThrow('Validation failed');
    // updating the same record does not collide with itself
    a.setAttribute('role_id', 1);
    await expect(a.save()).resolves.toBe(a);
  });
});

describe('ApiValidator uses the shared engine', () => {
  const { ApiValidator } = require('../src/Api/Validation/ApiValidator');

  test('unknown rules throw, shared rules work, regex keeps |', () => {
    expect(() => ApiValidator.validate({ a: 'x' }, { a: 'requird' })).toThrow(/Unknown validation rule/);
    expect(ApiValidator.validate({ d: 'nope' }, { d: 'date' }).valid).toBe(false);
    expect(ApiValidator.validate({ a: 'b' }, { a: 'required|regex:^(a|b)$' }).valid).toBe(true);
    expect(ApiValidator.validate({ a: 'c' }, { a: 'required|regex:^(a|b)$' }).valid).toBe(false);
    expect(ApiValidator.validate({ e: 'bad' }, { e: 'email' }).errors.e[0]).toMatch(/valid email address/);
  });
});
