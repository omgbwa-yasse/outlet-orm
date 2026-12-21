# Migrations, seeders, and backups

- [Schema builder](#schema-builder)
- [Writing a migration](#writing-a-migration)
- [Migrations from models](#migrations-from-models)
- [Migration base class](#migration-base-class)
- [MigrationManager](#migrationmanager)
- [Seeders](#seeders)
- [Backups and destructive-migration safety](#backups-and-destructive-migration-safety)

## Schema builder

The schema builder is provided by `Schema` and `Blueprint`.

Primary operations:

- `schema.create(name, callback)`
- `schema.table(name, callback)`
- `schema.rename(from, to)`
- `schema.drop(name)`
- `schema.dropIfExists(name)`
- `schema.hasTable(name)`
- `schema.hasColumn(table, column)`
- `schema.hasIndex(table, indexName)` / `indexExists(...)`

`Blueprint` notably covers:

- numeric, text, date, JSON, UUID, and binary columns
- `timestamps()` with multiple overloads
- `softDeletes()`
- indexes, unique indexes, full text
- foreign keys
- check constraints

## Writing a migration

```js
const { Migration } = require('outlet-orm');

class CreateUsersTable extends Migration {
  async up() {
    const schema = this.getSchema();

    await schema.create('users', (table) => {
      table.id();
      table.string('name');
      table.string('email').unique();
      table.timestamps();
      table.softDeletes();
    });
  }

  async down() {
    await this.getSchema().dropIfExists('users');
  }
}

module.exports = CreateUsersTable;
```

The `outlet migrate` commands are listed in the [CLI reference](cli.md#outlet-migrate).

## Migrations from models

With `static schema` models, the model is the source of truth:

```js
await schema.create('users', (table) => User.defineColumns(table));
```

`defineColumns` adds the columns, foreign keys, and `CHECK` constraints for numeric and length bounds and for `inv` invariants. To keep an existing database in sync:

```bash
outlet schema diff ./models --out database/migrations/20261221_sync.js
```

This compares each model with the live database and writes a migration that creates missing tables and adds missing columns. Extra columns and nullability changes are listed as `TODO` comments and are never dropped automatically.

The reverse direction, models from an existing database:

```bash
outlet schema pull                      # database from database/config.js or DB_* env vars
outlet schema pull --sql dump.sql --out models/generated.js
```

Generates models with `static schema` (types, nullability, unique, defaults, foreign keys, enums; sensitive names such as `password` or `token` become `.hidden()`). Review the output before use.

## Migration base class

The `Migration` base class also provides:

- `getSchema()`
- `query(table)` / `table(table)` for a standalone `QueryBuilder` inside migrations
- `log()`, `info()`, `warn()` for structured logging
- `shouldRun()` to skip a migration
- `withinTransaction` to wrap `up()` / `down()` in a transaction
- data-preservation helpers: `transformData()`, `backupData()`, `restoreData()`

## MigrationManager

`MigrationManager` handles:

- installation of the migrations table
- execution of pending migrations
- rollback by batch
- reset / refresh / fresh
- non-interactive deploy for CI/CD
- `resolve --applied` and `resolve --rolled-back`
- drift detection through checksums
- detection of migrations missing from disk
- `_migrations` tracking columns: `started_at`, `finished_at`, `rolled_back_at`, and others
- advisory locks for deploy / resolve on MySQL and PostgreSQL

## Seeders

The package provides:

- `Seeder`
- `SeederManager`
- `make:seed` scaffolding
- `seed` / `db:seed`
- class targeting through `--seeder` / `--class`


## Backups and destructive-migration safety

The backup subsystem is integrated into the destructive migration lifecycle.

### Backup capabilities

- full `full` backup
- partial `partial` backup
- query-log-based SQL journal `journal`
- `sql` or `json` format
- encryption through `BackupEncryption`
- scheduling through `BackupScheduler`
- command sockets through `BackupSocketServer` and `BackupSocketClient`

### Safety for destructive migrations

Features built into the package:

- auto-backup before `fresh`, `reset`, `refresh`, and `rollback`
- retention of auto-backups per command
- automated restore through `restore:auto`
- restore history
- production protection through `OUTLET_PRODUCTION_CONFIRM=1` and explicit database-name confirmation
- `--skip-auto-backup` is ignored in production
- normalized exit codes

These behaviors are verified by:

- [tests/Backup.test.js](../tests/Backup.test.js)
- [tests/BackupEncryption.test.js](../tests/BackupEncryption.test.js)
- [tests/BackupSocket.test.js](../tests/BackupSocket.test.js)
- [tests/MigrationDataPreservation.test.js](../tests/MigrationDataPreservation.test.js)
- [tests/MigrationDeployOptions.test.js](../tests/MigrationDeployOptions.test.js)
- [tests/MigrationExtraOptions.test.js](../tests/MigrationExtraOptions.test.js)

Security: restores are confined to `backupPath`; set `encrypt: true` and `encryptionPassword` (or `OUTLET_BACKUP_ENCRYPT=1`) for data at rest. The backup daemon binds to `127.0.0.1`; a non-loopback host requires `authToken` (or `OUTLET_BACKUP_TOKEN`), and `allowRestore: false` disables remote restores.

---

[← Documentation index](README.md)
