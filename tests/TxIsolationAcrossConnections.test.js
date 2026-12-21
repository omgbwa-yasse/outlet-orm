const { DatabaseConnection } = require('../src');

test('an open transaction on one connection does not leak into another', async () => {
  const a = new DatabaseConnection({ driver: 'sqlite', database: ':memory:' });
  const b = new DatabaseConnection({ driver: 'sqlite', database: ':memory:' });
  await a.connect();
  await b.connect();
  await a.beginTransaction();
  expect(() => b.setIsolationLevel('SERIALIZABLE')).not.toThrow();
  expect(b._activeTxContext()).toBeNull();
  await a.rollback();
  await a.close();
  await b.close();
});
