const fs = require('fs');
const os = require('os');
const path = require('path');
const fc = require('fast-check');
const { z } = require('zod');
const { Model, DatabaseConnection, Schema, t, inv, sql, sqlSettings, Validator } = require('../src');
const QueryChecker = require('../src/Check/QueryChecker');
const SchemaPull = require('../src/Schema/SchemaPull');
const { diff } = require('../src/Schema/SchemaDiff');
const { parseCreateTable } = require('../bin/reverse');

const openSqlite = async () => {
  const db = new DatabaseConnection({ driver: 'sqlite', database: ':memory:' });
  await db.connect();
  return db;
};

describe('strict raw mode is on by default', () => {
  test('plain strings are refused, sql`` fragments accepted', () => {
    expect(sqlSettings.strictRaw).toBe(true);
    class U extends Model { static table = 'users'; }
    expect(() => U.query().whereRaw('id = 1')).toThrow(/default since 17\.0\.0/);
    expect(() => U.query().orderByRaw('id')).toThrow(/strict raw mode/);
    expect(() => U.query().whereRaw(sql`id = ${1}`)).not.toThrow();
  });

  test('internal schema helpers still work under strict mode', async () => {
    const db = await openSqlite();
    const schema = new Schema(db);
    await schema.create('things', (table) => { table.id(); table.string('name'); });
    expect(await schema.hasTable('things')).toBe(true);
    expect(await schema.hasColumn('things', 'name')).toBe(true);
    await db.close();
  });
});

describe('typestate at runtime', () => {
  test('isPersisted follows exists', async () => {
    const db = await openSqlite();
    class Note extends Model { static table = 'notes'; static timestamps = false; static schema = { id: t.id(), body: t.string(20) }; }
    await new Schema(db).create('notes', (table) => Note.defineColumns(table));
    Note.setConnection(db);
    const draft = Note.parse({ body: 'hi' });
    expect(draft.isPersisted()).toBe(false);
    await draft.save();
    expect(draft.isPersisted()).toBe(true);
    expect((await Note.find(draft.getAttribute('id'))).isPersisted()).toBe(true);
    await db.close();
  });
});

describe('outlet check (query recording + prepare)', () => {
  test('records data queries, prepares them, and the offline mode uses the lock file', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'outlet-check-'));
    const file = path.join(dir, 'queries.jsonl');
    const lockFile = path.join(dir, 'lock.json');
    const prev = process.env.OUTLET_RECORD_QUERIES;
    process.env.OUTLET_RECORD_QUERIES = file;
    const db = await openSqlite();
    try {
      await db.execute('CREATE TABLE rec (id INTEGER PRIMARY KEY, name TEXT)');
      await db.execute('INSERT INTO rec (name) VALUES (?)', ['a']);
      await db.execute('SELECT name FROM rec WHERE id = ?', [1]);
      await db.execute('SELECT name FROM rec WHERE id = ?', [2]); // same text: recorded once
    } finally {
      if (prev === undefined) delete process.env.OUTLET_RECORD_QUERIES; else process.env.OUTLET_RECORD_QUERIES = prev;
    }
    fs.appendFileSync(file, JSON.stringify({ driver: 'sqlite', sql: 'SELECT missing_col FROM rec' }) + '\n');
    fs.appendFileSync(file, JSON.stringify({ driver: 'mysql', sql: 'SELECT 1' }) + '\n');

    const entries = QueryChecker.readRecorded(file);
    expect(entries.map((e) => e.sql)).toEqual([
      'INSERT INTO rec (name) VALUES (?)', 'SELECT name FROM rec WHERE id = ?', 'SELECT missing_col FROM rec', 'SELECT 1',
    ]); // DDL is not recorded

    const result = await QueryChecker.checkQueries(db, entries);
    expect(result.checked).toBe(3);
    expect(result.skipped).toBe(1);
    expect(result.failures).toEqual([{ sql: 'SELECT missing_col FROM rec', error: expect.stringMatching(/no such column/) }]);

    const lock = QueryChecker.readLock(lockFile);
    for (const h of result.verified) lock.queries[h] = true;
    QueryChecker.writeLock(lockFile, lock);
    expect(QueryChecker.unverified(entries, QueryChecker.readLock(lockFile)).map((e) => e.sql))
      .toEqual(['SELECT missing_col FROM rec', 'SELECT 1']);
    await db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('Zod adapter', () => {
  class Account extends Model {
    static table = 'zaccounts';
    static schema = {
      id: t.id(),
      email: t.string(254).email(),
      age: t.integer().min(18).nullable(),
      status: t.enum(['active', 'closed']).default('active'),
      is_admin: t.boolean().guarded().default(false),
    };
    static invariants = { adult_or_unknown: inv.gte('age', 18) };
  }

  test('builds the insert schema with the same rules', () => {
    const Insert = Account.toZod(z);
    expect(Insert.safeParse({ email: 'a@b.co' }).success).toBe(true);
    expect(Insert.safeParse({ email: 'nope' }).success).toBe(false);
    expect(Insert.safeParse({ email: 'a@b.co', age: 12 }).success).toBe(false);
    expect(Insert.safeParse({ email: 'a@b.co', status: 'deleted' }).success).toBe(false);
    expect(Insert.safeParse({ email: 'a@b.co', is_admin: true }).success).toBe(false); // guarded: unknown key
    expect(() => Account.toZod()).toThrow(/expects the zod module/);
  });
});

describe('outlet schema diff', () => {
  test('creates missing tables, adds missing columns, then reports no difference', async () => {
    const db = await openSqlite();
    class Post extends Model {
      static table = 'dposts';
      static timestamps = false;
      static schema = { id: t.id(), title: t.string(80), views: t.integer().min(0).default(0) };
    }
    class Tag extends Model {
      static table = 'dtags';
      static timestamps = false;
      static schema = { id: t.id(), label: t.string(30).unique() };
    }
    await db.execute('CREATE TABLE dposts (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, legacy TEXT)');

    const first = diff([Post, Tag], await SchemaPull.fromDatabase(db, parseCreateTable), 'sqlite');
    expect(first.source).toContain("await schema.table('dposts', (table) => {");
    expect(first.source).toContain("table.integer(\"views\").default(0);");
    expect(first.source).toContain("await schema.create('dtags', (table) => {");
    expect(first.source).toContain("table.string(\"label\", 30).unique();");
    expect(first.source).toContain('TODO: dposts.legacy exists in the database but not in the schema');

    // Run the generated migration.
    const mod = { exports: {} };
    // eslint-disable-next-line no-new-func
    new Function('require', 'module', first.source)((m) => (m === 'outlet-orm' ? require('../src') : require(m)), mod);
    const Migration = mod.exports;
    const migration = new Migration(db);
    await migration.up();

    const second = diff([Post, Tag], await SchemaPull.fromDatabase(db, parseCreateTable), 'sqlite');
    expect(second.diffs.every((d) => !d.create && d.add.length === 0)).toBe(true);
    expect(second.source).toContain('dposts.legacy'); // only the manual note remains
    await migration.down();
    await db.close();
  });
});

describe('property-based checks (fast-check)', () => {
  test('the application and SQLite accept exactly the same rows for an invariant', async () => {
    const db = await openSqlite();
    const rule = inv.and(
      inv.gte('balance', inv.col('credit_limit')),
      inv.when(inv.eq('state', 'paid'), inv.notNull('paid_at'))
    );
    await db.execute(`CREATE TABLE prop (balance INTEGER, credit_limit INTEGER, state TEXT, paid_at INTEGER, CHECK (${rule.toSql('sqlite')}))`);
    const maybe = (arb) => fc.option(arb, { nil: null });
    await fc.assert(fc.asyncProperty(
      fc.record({
        balance: maybe(fc.integer({ min: -50, max: 50 })),
        credit_limit: maybe(fc.integer({ min: -50, max: 50 })),
        state: maybe(fc.constantFrom('paid', 'new')),
        paid_at: maybe(fc.integer({ min: 0, max: 10 })),
      }),
      async (row) => {
        let dbAccepts = true;
        try {
          await db.execute('INSERT INTO prop (balance, credit_limit, state, paid_at) VALUES (?, ?, ?, ?)',
            [row.balance, row.credit_limit, row.state, row.paid_at]);
        } catch (e) {
          if (!/CHECK/i.test(e.message)) throw e;
          dbAccepts = false;
        }
        return rule.test(row) === dbAccepts;
      }
    ), { numRuns: 300 });
    await db.close();
  });

  test('sql`` never splices a value into the SQL text', () => {
    fc.assert(fc.property(fc.array(fc.string({ minLength: 1 }), { minLength: 1, maxLength: 6 }), (values) => {
      const parts = ['SELECT * FROM t WHERE a IN (', ')'];
      const frag = sql(Object.assign([...parts], { raw: parts }), values);
      return frag.bindings.length === values.length
        && (frag.sql.match(/\?/g) || []).length === values.length
        && frag.sql === `SELECT * FROM t WHERE a IN (${values.map(() => '?').join(', ')})`;
    }), { numRuns: 300 });
  });

  test('the validator never throws on arbitrary input for known rules', () => {
    const rules = {
      a: 'required|string|max:5', b: 'nullable|integer|min:0', c: 'email', d: 'date',
      e: [['in', ['x', 'y']]], f: 'numeric|between:1,3', g: 'uuid', h: 'url', i: 'json',
    };
    fc.assert(fc.property(fc.dictionary(fc.constantFrom(...Object.keys(rules)), fc.anything()), (attrs) => {
      const r = Validator.validate(attrs, rules);
      return typeof r.valid === 'boolean' && (r.valid === (Object.keys(r.errors).length === 0));
    }), { numRuns: 500 });
  });
});

describe('outlet convert emits static schema', () => {
  test('generated model uses t and derives hidden fields', () => {
    const { parseCreateTable, analyzeRelations, generateModel } = require('../bin/convert');
    const SchemaPull = require('../src/Schema/SchemaPull');
    const reverse = require('../bin/reverse');
    const ddl = 'CREATE TABLE accounts (id INT AUTO_INCREMENT PRIMARY KEY, email VARCHAR(190) NOT NULL UNIQUE, api_token VARCHAR(64) NULL)';
    const info = parseCreateTable(ddl);
    info.schemaInfo = SchemaPull.parseTable(ddl, reverse.parseCreateTable);
    const { code } = generateModel(info, analyzeRelations([info]));
    expect(code).toContain('static schema = {');
    expect(code).toContain('email: t.string(190).unique()');
    expect(code).toMatch(/api_token: t\.string\(64\)\.nullable\(\)\.hidden\(\)/);
    expect(code).not.toContain('static fillable');
    expect(code).not.toContain('primaryKey');
  });
});

describe('validator robustness', () => {
  test('objects with a hostile toString fail format rules instead of throwing', () => {
    const { Validator } = require('../src');
    const evil = { toString: [], valueOf: [] };
    for (const rule of ['uuid', 'url', 'digits:3', 'digits_between:1,3', 'in:x,y', 'regex:/^.*$/', 'email', 'json', 'date']) {
      const r = Validator.validate({ a: evil }, { a: rule });
      expect(r.valid).toBe(false);
    }
  });
});
