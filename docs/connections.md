# Connections and transactions

[src/DatabaseConnection.js](../src/DatabaseConnection.js) handles connection pooling, query execution, transactions, and the query log.

- [Configuration](#configuration)
- [Transactions](#transactions)
- [Views, triggers, procedures, and functions](#views-triggers-procedures-and-functions)

## Configuration

```js
const { DatabaseConnection } = require('outlet-orm');

const db = new DatabaseConnection({
  driver: 'sqlite',
  database: ':memory:'
});

await db.connect();
```

The core layer supports these drivers:

- `mysql`
- `postgres` / `postgresql`
- `sqlite`

Configuration can come from:

- `new DatabaseConnection({...})` directly
- `.env` (`DB_DRIVER`, `DB_HOST`, `DB_DATABASE`, `DB_FILE`, `DATABASE_URL`, and others)
- `database/config.js` for the migration CLI

Production options:

- **TLS**: pass `ssl`, `ca`, `cert`, `key`, `rejectUnauthorized`, or set `DB_SSL=true` (`DB_SSL_REJECT_UNAUTHORIZED=false` only for controlled environments).
- An explicit empty `password: ''` is used as is; it does not fall back to `DB_PASSWORD`.
- Drivers (`mysql2`, `pg`, `sqlite3`) are loaded on first connection; a missing or broken driver is reported then.

## Transactions

```js
await db.transaction(async () => {
  const user = await User.create({ name: 'Ada' });
  await db.transaction(async () => { /* nested: runs in a savepoint */ });
  db.afterCommit(() => sendWelcomeEmail(user));
});
```

`db.transaction()` is concurrency-safe (each transaction is bound to its async context and to its connection) and supports nesting through savepoints. Prefer it over manual `beginTransaction()` in request handlers.

`DatabaseConnection` and `Transaction` cover:

- `beginTransaction()`
- `commit()`
- `rollback()`
- `transaction(callback)`
- `afterCommit(callback)`
- `savepoint(name)`
- `rollbackTo(name)`
- `releaseSavepoint(name)`
- `setIsolationLevel(level)`

Exported constants:

- `IsolationLevel.READ_UNCOMMITTED`
- `IsolationLevel.READ_COMMITTED`
- `IsolationLevel.REPEATABLE_READ`
- `IsolationLevel.SERIALIZABLE`

When a capability is not supported, the package exposes `UnsupportedCapabilityError`.

## Views, triggers, procedures, and functions

Public exports:

- `View`
- `Trigger`
- `Procedure`
- `Function`
- `Transaction`
- `useSchema(schemaOrDb)`

Capabilities exposed through `Schema` and the related builders:

- `createView`, `createOrReplaceView`, `dropView`, `dropViewIfExists`, `hasView`, `getViews`
- `createTrigger`, `dropTrigger`, `dropTriggerIfExists`, `hasTrigger`, `getTriggers`
- `createProcedure`, `dropProcedure`, `dropProcedureIfExists`, `hasProcedure`
- `createFunction`, `dropFunction`, `dropFunctionIfExists`, `hasFunction`

Example: [examples/migrations/create_views_and_triggers.js](../examples/migrations/create_views_and_triggers.js).

---

[← Documentation index](README.md)
