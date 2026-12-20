/**
 * Integration tests against real MySQL / PostgreSQL servers.
 * Skipped unless configured:
 *   OUTLET_TEST_MYSQL=host:port:user:password   (e.g. 127.0.0.1:3306:root:)
 *   OUTLET_TEST_PG=host:port:user:password:database
 * The MySQL test creates and drops a database named outlet_it_<random>.
 */
const { Model, DatabaseConnection, Schema, t, inv, ValidationError } = require('../src');
const SchemaPull = require('../src/Schema/SchemaPull');
const { parseCreateTable } = require('../bin/reverse');

function defineModels(suffix) {
  class Customer extends Model {
    static table = `it_customers_${suffix}`;
    static timestamps = false;
    static schema = { id: t.id(), email: t.string(120).email().unique(), name: t.string(40).min(2) };
  }
  class Order extends Model {
    static table = `it_orders_${suffix}`;
    static timestamps = false;
    static schema = {
      id: t.id(),
      customer_id: t.foreignId(Customer.table),
      total: t.decimal(10, 2).min(0),
      state: t.enum(['new', 'paid']).default('new'),
      placed_at: t.datetime(),
      due_at: t.datetime(),
      paid_at: t.datetime().nullable(),
    };
    static invariants = {
      due_after_placed: inv.gt('due_at', inv.col('placed_at')),
      paid_has_date: inv.when(inv.eq('state', 'paid'), inv.notNull('paid_at')),
    };
  }
  return { Customer, Order };
}

async function exercise(db, suffix) {
  const { Customer, Order } = defineModels(suffix);
  const schema = new Schema(db);
  await schema.create(Customer.table, (table) => Customer.defineColumns(table));
  await schema.create(Order.table, (table) => Order.defineColumns(table));
  Customer.setConnection(db);
  Order.setConnection(db);

  const c = await Customer.create({ email: 'ada@example.com', name: 'Ada' });
  await expect(Customer.create({ email: 'ada@example.com', name: 'Ada' })).rejects.toBeInstanceOf(ValidationError);

  const placed = new Date('2026-01-01T10:00:00Z');
  const due = new Date('2026-01-10T10:00:00Z');
  const base = { customer_id: c.getAttribute('id'), total: 10, placed_at: placed, due_at: due };
  await expect(Order.create(base)).resolves.toBeDefined();                      // Jest-realm dates bound correctly
  await expect(Order.create({ ...base, due_at: placed })).rejects.toBeInstanceOf(ValidationError);
  await expect(Order.create({ ...base, customer_id: 999999 })).rejects.toBeInstanceOf(ValidationError);

  // The database enforces the same rules on its own.
  const q = (cols) => db.execute(
    `INSERT INTO ${Order.table} (customer_id, total, state, placed_at, due_at) VALUES (?, ?, ?, ?, ?)`
      .replace(/\?/g, () => (db.driver === 'postgres' ? `$${++cols.i}` : '?')),
    cols.values
  );
  await expect(q({ i: 0, values: [c.getAttribute('id'), -1, 'new', placed, due] })).rejects.toThrow(/check/i);
  await expect(q({ i: 0, values: [c.getAttribute('id'), 1, 'paid', placed, due] })).rejects.toThrow(/check/i);
  await expect(q({ i: 0, values: [c.getAttribute('id'), 1, 'new', due, placed] })).rejects.toThrow(/check/i);

  // schema pull reads the tables back.
  const infos = await SchemaPull.fromDatabase(db, parseCreateTable);
  const src = SchemaPull.fileSource(infos.filter((i) => i.tableName.endsWith(suffix)));
  expect(src).toContain(`customer_id: t.foreignId("${Customer.table}"),`);
  expect(src).toMatch(/total: t\.decimal\(10, ?2\)/);
  expect(src).toMatch(/email: t\.string\(120\)\.unique\(\)/);
  expect(src).toContain('id: t.id(),');
  expect(src).toMatch(/total: t\.decimal\(10, ?2\)\.min\(0\)/);
  expect(src).toMatch(/paid_at: t\.(datetime|timestamp)\(\)\.nullable\(\),/);
  return { Customer, Order };
}

const mysqlCfg = process.env.OUTLET_TEST_MYSQL;
(mysqlCfg ? describe : describe.skip)('real MySQL', () => {
  const [host, port, user, password = ''] = (mysqlCfg || '').split(':');
  const database = `outlet_it_${Math.random().toString(36).slice(2, 8)}`;
  let db;

  beforeAll(async () => {
    const mysql = require('mysql2/promise');
    const admin = await mysql.createConnection({ host, port: Number(port), user, password });
    await admin.query(`CREATE DATABASE \`${database}\``);
    await admin.end();
    db = new DatabaseConnection({ driver: 'mysql', host, port: Number(port), user, password, database });
    await db.connect();
  }, 30000);

  afterAll(async () => {
    if (db) await db.close();
    const mysql = require('mysql2/promise');
    const admin = await mysql.createConnection({ host, port: Number(port), user, password });
    await admin.query(`DROP DATABASE IF EXISTS \`${database}\``);
    await admin.end();
  });

  test('schema, CHECK constraints, invariants, dates and schema pull', async () => {
    await exercise(db, 'my');
  }, 30000);
});

const pgCfg = process.env.OUTLET_TEST_PG;
(pgCfg ? describe : describe.skip)('real PostgreSQL', () => {
  const [host, port, user, password, database] = (pgCfg || '').split(':');
  let db;
  const suffix = `pg${Math.random().toString(36).slice(2, 6)}`;

  beforeAll(async () => {
    db = new DatabaseConnection({ driver: 'postgres', host, port: Number(port), user, password, database });
    await db.connect();
  });

  afterAll(async () => {
    if (!db) return;
    await db.execute(`DROP TABLE IF EXISTS it_orders_${suffix}`);
    await db.execute(`DROP TABLE IF EXISTS it_customers_${suffix}`);
    await db.close();
  });

  test('schema, CHECK constraints, invariants, dates and schema pull', async () => {
    await exercise(db, suffix);
  }, 30000);
});
