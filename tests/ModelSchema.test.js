const { Model, DatabaseConnection, Schema, t, generateTypes, ValidationError } = require('../src');

class Owner extends Model {
  static table = 'owners';
  static timestamps = false;
  static schema = { id: t.id(), name: t.string(50) };
}

class Account extends Model {
  static table = 'accounts';
  static timestamps = false;
  static schema = {
    id: t.id(),
    email: t.string(254).email().unique(),
    balance: t.decimal(12, 2).min(0).default(0),
    status: t.enum(['active', 'closed']).default('active'),
    owner_id: t.foreignId('owners').nullable(),
    slug: t.string(40).regex(/^[a-z0-9-]+$/).nullable(),
    password: t.string().hidden(),
    is_admin: t.boolean().guarded().default(false),
  };
}

describe('schema derivation', () => {
  beforeAll(() => { Account.query(); });

  test('derives rules, casts, hidden, guarded, fillable, queryable', () => {
    expect(Account.rules.email).toEqual(['required', 'string', 'max:254', 'email', 'unique']);
    expect(Account.rules.balance).toEqual(['nullable', 'numeric', 'min:0']);
    expect(Account.rules.status).toEqual(['nullable', ['in', ['active', 'closed']]]);
    expect(Account.rules.owner_id).toContain('exists:owners,id');
    expect(Account.rules.id).toBeUndefined();
    expect(Account.casts).toMatchObject({ id: 'int', balance: 'float', owner_id: 'int', is_admin: 'boolean' });
    expect(Account.hidden).toEqual(['password']);
    expect(Account.guarded).toEqual(['id', 'is_admin']);
    expect(Account.fillable).not.toContain('is_admin');
    expect(Account.strictFillable).toBe(true);
    expect(Account.queryable).not.toContain('password');
  });

  test('explicit static properties win over the schema', () => {
    class Custom extends Model {
      static table = 'c';
      static schema = { id: t.id(), name: t.string() };
      static rules = { name: 'required|max:3' };
    }
    Custom.query();
    expect(Custom.rules).toEqual({ name: 'required|max:3' });
    expect(Custom.casts).toEqual({ id: 'int' });
  });

  test('invalid definitions throw', () => {
    expect(() => t.enum([])).toThrow();
    expect(() => t.foreignId('x; drop')).toThrow();
    expect(() => t.string().min('3')).toThrow();
  });
});

describe('parse / safeParse', () => {
  test('parse keeps fillable attributes and validates', () => {
    const a = Account.parse({ email: 'a@b.co', password: 'secret', is_admin: true, slug: 'ok-1' });
    expect(a.getAttribute('is_admin')).toBeUndefined();
    expect(() => Account.parse({ email: 'nope', password: 'x' })).toThrow(ValidationError);
  });

  test('safeParse returns a result object', () => {
    const r = Account.safeParse({ email: 'a@b.co', password: 'x', status: 'deleted', slug: 'BAD SLUG' });
    expect(r.ok).toBe(false);
    expect(Object.keys(r.error.errors).sort()).toEqual(['slug', 'status']);
    expect(Account.safeParse({ email: 'a@b.co', password: 'x' }).ok).toBe(true);
  });
});

describe('generated artifacts', () => {
  test('JSON Schema', () => {
    const s = Account.toJSONSchema();
    expect(s.required).toEqual(['email', 'password']);
    expect(s.properties.email).toEqual({ type: 'string', maxLength: 254, format: 'email' });
    expect(s.properties.balance).toEqual({ type: 'number', minimum: 0 });
    expect(s.properties.status).toEqual({ type: 'string', enum: ['active', 'closed'] });
    expect(s.properties.owner_id).toEqual({ anyOf: [{ type: 'integer' }, { type: 'null' }] });
    expect(s.additionalProperties).toBe(false);
  });

  test('TypeScript declarations', () => {
    const ts = generateTypes([Account]);
    expect(ts).toContain('export interface AccountAttributes {');
    expect(ts).toContain('  status: "active" | "closed";');
    expect(ts).toContain('  owner_id: number | null;');
    expect(ts).toMatch(/export interface AccountInsert \{[^}]*email: string;/);
    expect(ts).toMatch(/AccountInsert \{[^}]*balance\?: number;/);
    expect(ts).not.toMatch(/AccountInsert \{[^}]*is_admin/);
  });
});

describe('migration + database (sqlite)', () => {
  let db;
  beforeAll(async () => {
    db = new DatabaseConnection({ driver: 'sqlite', database: ':memory:' });
    await db.connect();
    const schema = new Schema(db);
    await schema.create('owners', (table) => Owner.defineColumns(table));
    await schema.create('accounts', (table) => Account.defineColumns(table));
    Owner.setConnection(db);
    Account.setConnection(db);
  });
  afterAll(async () => { await db.close(); });

  test('the database enforces the CHECK derived from min()', async () => {
    await expect(db.execute("INSERT INTO accounts (email, password, balance) VALUES ('x@y.co', 'p', -5)"))
      .rejects.toThrow(/CHECK/i);
  });

  test('create() validates against the schema, unique and exists included', async () => {
    const owner = await Owner.create({ name: 'Ada' });
    const a = await Account.create({ email: 'ada@b.co', password: 'p', owner_id: owner.getAttribute('id') });
    expect(a.exists).toBe(true);
    await expect(Account.create({ email: 'ada@b.co', password: 'p' })).rejects.toThrow(ValidationError);
    await expect(Account.create({ email: 'bob@b.co', password: 'p', owner_id: 999 })).rejects.toThrow(ValidationError);
    await expect(Account.create({ email: 'neg@b.co', password: 'p', balance: -1 })).rejects.toThrow(ValidationError);
  });

  test('queries on hidden columns are refused', () => {
    expect(() => Account.query().orderBy('password').buildQuery()).toThrow(/not queryable/);
  });
});
