# Getting started

outlet-orm is an Active Record ORM for Node.js (MySQL, PostgreSQL, SQLite) where one model schema drives validation, migrations, database constraints and TypeScript types, and where unsafe SQL is refused by default.

- [Why outlet-orm](#why-outlet-orm)
- [Requirements](#requirements)
- [Installation](#installation)
- [Create a project](#create-a-project)
- [Connect to a database](#connect-to-a-database)
- [Next steps](#next-steps)

## Why outlet-orm

- **One source of truth.** `static schema` derives validation rules, casts, hidden and guarded attributes, the fillable and queryable whitelists, migration columns, `CHECK` constraints, JSON Schema, Zod and TypeScript types.
- **Rules enforced twice.** Business invariants written with `inv` run in `save()` and are emitted as database `CHECK` constraints with the same SQL `NULL` semantics.
- **Unsafe SQL is refused.** `*Raw` methods only accept the `sql` tag; `outlet audit` scans the code and `outlet check` prepares every query against the real database in CI.
- **Typed end to end.** Generated interfaces make unknown columns compile errors, and `find()` returns `Persisted<T> | null`.
- **Batteries included.** Relationships, migrations with drift detection and auto-backups, seeders, views and triggers, a REST/GraphQL client layer, AI helpers and an MCP server.

## Requirements

- Node.js 20.17 or later
- one of MySQL, PostgreSQL or SQLite
- CommonJS (`require`); TypeScript declarations are included

## Installation

```bash
npm install outlet-orm
```

Then install the driver for your database. Drivers are optional peer dependencies, loaded on first connection:

```bash
npm install sqlite3   # SQLite
npm install mysql2    # MySQL / MariaDB
npm install pg        # PostgreSQL
```

`graphql-ws` is only needed for GraphQL subscriptions in the API layer.

## Create a project

`outlet init` scaffolds the configuration, a `.env`, the migration and seed folders, and an example `static schema` model:

```bash
npx outlet init
npx outlet init --prompt "Blog with users, posts and comments" --driver sqlite
```

Already have a database? Generate models from it:

```bash
npx outlet schema pull --out models/generated.js
```

## Connect to a database

```js
const { DatabaseConnection, Model } = require('outlet-orm');

const db = new DatabaseConnection({
  driver: 'mysql',            // 'mysql' | 'postgres' | 'sqlite'
  host: 'localhost',
  database: 'app',
  user: 'app',
  password: process.env.DB_PASSWORD,
});

Model.setConnection(db);
```

Settings can also come from `.env` (`DB_DRIVER`, `DB_HOST`, `DB_PORT`, `DB_DATABASE`, `DB_USER`, `DB_PASSWORD`, `DB_FILE`), from `DATABASE_URL`, or from `database/config.js` for the CLI. TLS and other production options are described in [Connections and transactions](connections.md).

## Next steps

1. Follow the [quick start](quick-start.md) to declare a model, create its table and query it.
2. Read [Models](models.md) for the schema builder, invariants and input parsing.
3. Set up [Safety and verification](safety.md) in your CI.
