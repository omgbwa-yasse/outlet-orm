# outlet-orm

[![npm](https://img.shields.io/npm/v/outlet-orm.svg)](https://www.npmjs.com/package/outlet-orm)
[![CI](https://github.com/omgbwa-yasse/outlet-orm/actions/workflows/ci.yml/badge.svg)](https://github.com/omgbwa-yasse/outlet-orm/actions/workflows/ci.yml)
[![license](https://img.shields.io/npm/l/outlet-orm.svg)](LICENSE)

An Active Record ORM for Node.js (MySQL, PostgreSQL, SQLite) where one model schema drives validation, migrations, database constraints and TypeScript types, and where unsafe SQL is refused by default.

```js
class Account extends Model {
  static schema = {
    id: t.id(),
    email: t.string(254).email().unique(),
    balance: t.decimal(12, 2).min(0),          // checked by the app AND by a CHECK constraint
    password: t.string().min(8).hidden(),      // never serialized, never filterable
  };
}

const r = Account.safeParse(req.body);                          // parse, don't validate
await Account.query().whereRaw(sql`LOWER(email) = ${input}`).get(); // values are always bound
```

## Contents

- [Why outlet-orm](#why-outlet-orm)
- [Installation](#installation)
- [Quick start](#quick-start)
- [Safe by default](#safe-by-default)
- [What else is in the box](#what-else-is-in-the-box)
- [Documentation](#documentation)
- [Upgrading to 17.0](#upgrading-to-170)
- [Contributing and security](#contributing-and-security)

## Why outlet-orm

- **One source of truth.** `static schema` derives validation rules, casts, hidden and guarded attributes, the fillable and queryable whitelists, migration columns, `CHECK` constraints, JSON Schema, Zod and TypeScript types.
- **Rules enforced twice.** Business invariants written with `inv` run in `save()` and are emitted as database `CHECK` constraints with the same SQL `NULL` semantics, so the app and the database never disagree.
- **Unsafe SQL is refused.** `*Raw` methods only accept the `sql` tag; `outlet audit` scans the code and `outlet check` prepares every query against the real database in CI.
- **Typed end to end.** Generated interfaces make unknown columns compile errors, and `find()` returns `Persisted<T> | null`.
- **Batteries included.** Relationships and eager loading, migrations with drift detection and auto-backups, seeders, views and triggers, a REST/GraphQL client layer, AI helpers and an MCP server.

## Installation

```bash
npm install outlet-orm
npm install sqlite3    # or mysql2, or pg: drivers are optional peer dependencies
```

Requires Node.js 20.17 or later. The package is CommonJS and ships its own TypeScript declarations.

Starting a new project? `npx outlet init` scaffolds the configuration, folders and an example model.

## Quick start

### 1. Connect

```js
const { DatabaseConnection, Model, Schema, t, inv, sql } = require('outlet-orm');

const db = new DatabaseConnection({ driver: 'sqlite', database: 'app.db' });
Model.setConnection(db);
```

Settings can also come from `.env` (`DB_DRIVER`, `DB_HOST`, `DB_DATABASE`, …), `DATABASE_URL`, or `database/config.js`.

### 2. Declare a model

```js
class User extends Model {
  static table = 'users';
  static schema = {
    id: t.id(),
    name: t.string(100).min(2),
    email: t.string(254).email().unique(),
    password: t.string().min(8).hidden(),
    role: t.enum(['user', 'admin']).guarded().default('user'),
    email_verified_at: t.datetime().nullable(),
  };
  static invariants = {
    admin_is_verified: inv.when(inv.eq('role', 'admin'), inv.notNull('email_verified_at')),
  };

  posts() {
    return this.hasMany(Post, 'user_id');
  }
}
```

### 3. Create the table from the model

Usually inside a migration:

```js
await new Schema(db).create('users', (table) => User.defineColumns(table));
```

### 4. Use it

```js
const r = User.safeParse(req.body);           // role is guarded: ignored here
if (!r.ok) return res.status(422).json(r.error.errors);
const user = await r.value.save();

const recent = await User
  .where('role', 'user')
  .with('posts')
  .orderBy('id', 'desc')
  .limit(20)
  .get();
```

## Safe by default

| Risk | Protection |
| --- | --- |
| SQL injection | `*Raw` methods refuse plain strings; the `sql` tag binds every value |
| Invalid data | `save()` checks rules and invariants; the same rules exist as `CHECK` constraints |
| Mass assignment | only declared, non-guarded attributes are fillable |
| Data leaks | `.hidden()` fields are never serialized nor accepted in `where` / `orderBy` |
| Unbounded queries | `limit()` / `offset()` accept non-negative integers only, capped by `maxLimit` |
| Broken queries | `outlet check` prepares every recorded query against the database in CI |
| Regressions | `outlet audit --strict` flags raw SQL built from strings and unprotected models |

Recommended CI steps and details: [docs/safety.md](docs/safety.md).

## What else is in the box

| Area | Highlights | Guide |
| --- | --- | --- |
| Queries | fluent builder, aggregates, `whereHas`, `withCount`, pagination, chunking, cursors | [Queries](docs/queries.md) |
| Relationships | `hasOne`, `hasMany`, `belongsTo`, `belongsToMany`, `*Through`, polymorphic, nested eager loading | [Relationships](docs/relationships.md) |
| Transactions | concurrency-safe `transaction()`, savepoints, isolation levels, `afterCommit` | [Connections](docs/connections.md) |
| Migrations | schema builder, migrations from models, `schema diff` / `pull`, drift detection, seeders | [Migrations](docs/migrations.md) |
| Backups | full / partial / journal backups, encryption, scheduling, auto-backup before destructive commands | [Migrations](docs/migrations.md#backups-and-destructive-migration-safety) |
| API layer | the same model style over REST / GraphQL, cache, offline queue, realtime, spec import | [API layer](docs/api-layer.md) |
| AI and MCP | multi-provider chat, NL→SQL, AI seeding, an MCP server for agents | [AI and MCP](docs/ai-and-mcp.md) |
| CLI | `init`, `convert`, `reverse`, `migrate`, `schema`, `types`, `audit`, `check`, `mcp`, `api` | [CLI reference](docs/cli.md) |

## Documentation

The full guides are in [docs/](docs/README.md):

- [Models](docs/models.md): schema, invariants, parsing input, validation, casts, events, soft deletes
- [Queries](docs/queries.md): builder, raw SQL with `sql`, standalone queries, query log
- [Relationships](docs/relationships.md)
- [Connections and transactions](docs/connections.md)
- [Migrations, seeders, and backups](docs/migrations.md)
- [Safety and verification](docs/safety.md)
- [TypeScript](docs/typescript.md)
- [API layer](docs/api-layer.md)
- [AI and MCP](docs/ai-and-mcp.md)
- [CLI reference](docs/cli.md)

Runnable examples are in [examples/](examples), and the test suites in [tests/](tests) document every behavior precisely.

## Upgrading to 17.0

- Plain strings in `whereRaw`, `selectRaw`, `havingRaw`, `orderByRaw` and `orWhereRaw` are refused: wrap them in ``sql`...` ``. `outlet audit src` lists the call sites, and `OUTLET_STRICT_RAW=0` disables the check while you migrate.
- TypeScript only: query methods return `Persisted<T>` and `parse*` returns `Unsaved<T>`.

All notes: [docs/upgrading.md](docs/upgrading.md) and [CHANGELOG.md](CHANGELOG.md).

## Contributing and security

- Development: `npm test`, `npm run lint`, `npm run test:types`. See [CONTRIBUTING.md](CONTRIBUTING.md).
- Vulnerabilities: please follow [SECURITY.md](SECURITY.md).
- License: [MIT](LICENSE).
