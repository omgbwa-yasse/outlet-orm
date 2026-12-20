const fs = require('fs');
const os = require('os');
const path = require('path');
const { Model, DatabaseConnection, Schema, t, inv, ValidationError } = require('../src');
const { audit } = require('../src/Audit/Auditor');
const SchemaPull = require('../src/Schema/SchemaPull');
const { parseCreateTable } = require('../bin/reverse');

describe('inv (declarative invariants)', () => {
  test('comparisons follow SQL NULL semantics', () => {
    const i = inv.gte('balance', 0);
    expect(i.test({ balance: 5 })).toBe(true);
    expect(i.test({ balance: -1 })).toBe(false);
    expect(i.test({})).toBe(true);
    expect(i.toSql('sqlite')).toBe('balance >= 0');
  });

  test('column references, dates and implication', () => {
    const dates = inv.lt('starts_at', inv.col('ends_at'));
    expect(dates.test({ starts_at: '2026-01-02', ends_at: '2026-01-01' })).toBe(false);
    expect(dates.test({ starts_at: new Date('2026-01-01'), ends_at: new Date('2026-01-02') })).toBe(true);
    const closed = inv.when(inv.eq('status', 'closed'), inv.notNull('closed_at'));
    expect(closed.test({ status: 'closed' })).toBe(false);
    expect(closed.test({ status: 'open' })).toBe(true);
    expect(closed.test({})).toBe(true);
    expect(closed.toSql('pg')).toBe("(NOT (status = 'closed')) OR (closed_at IS NOT NULL)");
  });

  test('values are escaped and identifiers checked', () => {
    expect(inv.eq('name', "O'Brien").toSql()).toBe("name = 'O''Brien'");
    expect(() => inv.eq('a; DROP', 1)).toThrow(/Invalid invariant column/);
    expect(() => inv.eq('a', { x: 1 })).toThrow();
    expect(inv.length('code', '<=', 3).toSql('mysql')).toBe('CHAR_LENGTH(code) <= 3');
  });
});

describe('invariants on models and in the database (sqlite)', () => {
  let db;
  class Booking extends Model {
    static table = 'bookings';
    static timestamps = false;
    static schema = {
      id: t.id(),
      code: t.string(8).min(3),
      kind: t.enum(['a', 'b']),
      status: t.enum(['open', 'closed']).default('open'),
      starts_at: t.date(),
      ends_at: t.date(),
      closed_at: t.date().nullable(),
    };
    static invariants = {
      ordered: inv.lt('starts_at', inv.col('ends_at')),
      closed_has_date: inv.when(inv.eq('status', 'closed'), inv.notNull('closed_at')),
      app_only: (m) => m.code !== 'NOPE',
    };
  }
  const valid = { code: 'abc', kind: 'a', starts_at: '2026-01-01', ends_at: '2026-01-05' };

  beforeAll(async () => {
    db = new DatabaseConnection({ driver: 'sqlite', database: ':memory:' });
    await db.connect();
    await new Schema(db).create('bookings', (table) => Booking.defineColumns(table));
    Booking.setConnection(db);
  });
  afterAll(async () => { await db.close(); });

  test('the application refuses violations with the invariant name', () => {
    const r = Booking.safeParse({ ...valid, ends_at: '2025-12-31' });
    expect(r.ok).toBe(false);
    expect(r.error.errors.ordered[0]).toMatch(/invariant "ordered" violated/);
    expect(Booking.safeParse({ ...valid, status: 'closed' }).error.errors).toHaveProperty('closed_has_date');
    expect(Booking.safeParse({ ...valid, code: 'NOPE' }).error.errors).toHaveProperty('app_only');
    expect(Booking.safeParse(valid).ok).toBe(true);
  });

  test('the database enforces the same invariants and SQLite text limits', async () => {
    const insert = (cols) => db.execute(
      `INSERT INTO bookings (${Object.keys(cols).join(', ')}) VALUES (${Object.keys(cols).map(() => '?').join(', ')})`,
      Object.values(cols)
    );
    await expect(insert({ ...valid, ends_at: '2025-01-01' })).rejects.toThrow(/CHECK/i);
    await expect(insert({ ...valid, status: 'closed' })).rejects.toThrow(/CHECK/i);
    await expect(insert({ ...valid, kind: 'zzz' })).rejects.toThrow(/CHECK/i);       // enum on SQLite
    await expect(insert({ ...valid, code: 'x'.repeat(9) })).rejects.toThrow(/CHECK/i); // varchar(8) on SQLite
    await expect(insert({ ...valid, code: 'ab' })).rejects.toThrow(/CHECK/i);          // min length
    await expect(insert(valid)).resolves.toBeDefined();
  });

  // Dates are not used here: under Jest, Date objects come from another realm and
  // sqlite3 binds them as text. Plain node binds them as numbers.
  test('save() goes through invariants', async () => {
    class Wallet extends Model {
      static table = 'wallets';
      static timestamps = false;
      static schema = { id: t.id(), balance: t.integer(), credit_limit: t.integer() };
      static invariants = { within_limit: inv.gte('balance', inv.col('credit_limit')) };
    }
    await new Schema(db).create('wallets', (table) => Wallet.defineColumns(table));
    Wallet.setConnection(db);
    await expect(Wallet.create({ balance: -50, credit_limit: -10 })).rejects.toBeInstanceOf(ValidationError);
    await expect(Wallet.create({ balance: 5, credit_limit: -10 })).resolves.toBeDefined();
    await expect(db.execute('INSERT INTO wallets (balance, credit_limit) VALUES (-50, -10)')).rejects.toThrow(/CHECK/i);
  });
});

describe('outlet audit', () => {
  let dir;
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'outlet-audit-'));
    fs.writeFileSync(path.join(dir, 'app.js'), [
      "User.query().whereRaw(`email = '${input}'`);",
      "User.query().whereRaw('a = 1');",
      'User.query().orderByRaw(userSort);',
      "User.query().whereRaw('id = ' + id);",
      'User.query().whereRaw(sql`email = ${input}`);',
      '// outlet-audit-ignore',
      "User.query().whereRaw(`x = ${trusted}`);",
      'const e = new RawExpression(`${col} + 1`);',
      'class Loose extends Model { static table = "l"; password = 1; }',
      'class Safe extends Model { static schema = { id: t.id() }; static invariants = { a: (m) => true }; }',
    ].join('\n'));
    fs.mkdirSync(path.join(dir, 'node_modules'));
    fs.writeFileSync(path.join(dir, 'node_modules', 'x.js'), "q.whereRaw(`${a}`)");
  });
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  test('finds unchecked raw SQL and unprotected models', () => {
    const { findings, files } = audit(dir);
    expect(files).toBe(1);
    const codes = findings.map((f) => `${f.code}:${f.line}`);
    expect(codes).toEqual(expect.arrayContaining([
      'raw-interpolation:1', 'raw-string:2', 'raw-dynamic:3', 'raw-concatenation:4',
      'raw-expression-interpolation:8', 'model-mass-assignment:9', 'model-no-validation:9',
      'model-sensitive-not-hidden:9', 'invariant-app-only:10',
    ]));
    expect(codes.some((c) => c.endsWith(':5'))).toBe(false); // sql`` tag
    expect(codes.some((c) => c.endsWith(':7'))).toBe(false); // ignored
    expect(findings[0].severity).toBe('high');
  });
});

describe('outlet schema pull', () => {
  const sql = `
    CREATE TABLE users (
      id INT AUTO_INCREMENT PRIMARY KEY,
      email VARCHAR(190) NOT NULL UNIQUE,
      password_hash VARCHAR(255) NOT NULL,
      status ENUM('active','banned') NOT NULL DEFAULT 'active',
      is_admin TINYINT(1) NOT NULL DEFAULT 0,
      balance DECIMAL(10,2) DEFAULT 0,
      created_at TIMESTAMP NULL, updated_at TIMESTAMP NULL
    );
    CREATE TABLE posts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      title TEXT,
      FOREIGN KEY (user_id) REFERENCES users(id)
    );`;

  test('generates models from SQL', () => {
    const src = SchemaPull.fileSource(SchemaPull.fromSql(sql, parseCreateTable));
    expect(src).toContain('class User extends Model {');
    expect(src).toContain('static timestamps = true;');
    expect(src).toContain('email: t.string(190).unique(),');
    expect(src).toContain('password_hash: t.string(255).hidden(),');
    expect(src).toContain('status: t.enum(["active","banned"]).default("active"),');
    expect(src).toContain('is_admin: t.boolean().default(false),');
    expect(src).toContain('balance: t.decimal(10, 2).nullable().default(0),');
    expect(src).toContain('user_id: t.foreignId("users"),');
    expect(src).not.toContain('created_at:');
  });

  test('the generated code loads and round-trips through a sqlite database', async () => {
    const db = new DatabaseConnection({ driver: 'sqlite', database: ':memory:' });
    await db.connect();
    await db.execute('CREATE TABLE teams (id INTEGER PRIMARY KEY AUTOINCREMENT, name VARCHAR(40) NOT NULL)');
    await db.execute('CREATE TABLE members (id INTEGER PRIMARY KEY AUTOINCREMENT, team_id INTEGER NOT NULL REFERENCES teams(id), api_token TEXT, FOREIGN KEY (team_id) REFERENCES teams(id))');
    const infos = await SchemaPull.fromDatabase(db, parseCreateTable);
    await db.close();
    const src = SchemaPull.fileSource(infos);
    const mod = { exports: {} };
    // eslint-disable-next-line no-new-func
    new Function('require', 'module', src)((m) => (m === 'outlet-orm' ? require('../src') : require(m)), mod);
    const { Team, Member } = mod.exports;
    Team.query();
    Member.query();
    expect(Team.rules.name).toEqual(['required', 'string', 'max:40']);
    expect(Member.rules.team_id).toContain('exists:teams,id');
    expect(Member.hidden).toEqual(['api_token']);
  });
});
