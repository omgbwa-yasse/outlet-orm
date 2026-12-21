# CLI reference

All commands are available through the `outlet` entry point ([bin/outlet.js](../bin/outlet.js)).

| Command | Role |
| --- | --- |
| `outlet init` | initializes a project (interactive, or `--prompt "..."` with AI) |
| `outlet convert` | converts SQL `CREATE TABLE` into `static schema` models |
| `outlet reverse` | generates migrations and seeders from a database or SQL dump |
| `outlet migrate` | runs the migration manager ([below](#outlet-migrate)) |
| `outlet schema pull` | `static schema` models from a database or `--sql dump.sql` |
| `outlet schema diff` | migration from the differences between models and the database |
| `outlet types` | TypeScript interfaces from `static schema` |
| `outlet audit` | static scan for unchecked raw SQL and unprotected models |
| `outlet check` | prepares every recorded query against the database |
| `outlet mcp` | starts the MCP server on stdio |
| `outlet api import` | imports API models from specs / docs |
| `outlet api diff` | compares a spec and generated models |

Standalone binaries are also installed: `outlet-init`, `outlet-convert`, `outlet-migrate`, `outlet-reverse`, `outlet-mcp`, `outlet-api-import`, `outlet-api-diff`, `outlet-audit`, `outlet-check`, `outlet-types`.

Connection settings come from `database/config.js`, `.env` (`DB_*`), or `DATABASE_URL`.

## `outlet init`

Purpose:

- quickly initialize an outlet-orm project
- generate folders, a `.env`, a config file, migrations, and seeders
- classic interactive mode
- AI prompt mode through `--prompt`

Examples:

```bash
outlet-init
```

```bash
outlet-init --prompt "Blog with users, posts, comments" --driver sqlite
```

## `outlet convert` and `outlet reverse`

- `outlet convert` parses SQL `CREATE TABLE` (file or live database), generates `static schema` models with relationships, and detects pivot tables for `belongsToMany`.
- `outlet reverse` introspects a database or SQL dump and generates schema-builder migrations and seeders from existing data. See [tests/Reverse.test.js](../tests/Reverse.test.js).

## `outlet-migrate`

Subcommands documented by the current implementation:

| Command | Role |
| --- | --- |
| `install` | creates only the migrations table |
| `migrate` / `up` | executes pending migrations |
| `deploy` | applies pending migrations without interaction, for CI/CD |
| `resolve --applied=<name>` | marks a migration as applied |
| `resolve --rolled-back=<name>` | marks a migration as rolled back |
| `rollback --steps=N` | rolls back one or more batches |
| `reset --yes` | full rollback |
| `refresh --yes` | reset + migrate |
| `fresh --yes` | drop all + migrate |
| `status` | migration status |
| `seed` / `db:seed` | executes seeders |
| `make <name>` | scaffolds a migration |
| `make:seed <name>` | scaffolds a seeder |
| `make:transform <name>` | scaffolds a data-transformation migration |
| `restore:auto [--backup=<file>]` | restores an auto-backup |
| `backups:list [--json]` | lists auto-backups |

Important flags:

- `--pretend`
- `--allow-failed`
- `--step`
- `--steps=N` / `-s N`
- `--batch=N`
- `--seed`
- `--seeder=Name` / `--class=Name`
- `--pending`
- `--create=<table>`
- `--table=<table>`
- `--skip-auto-backup`
- `--allow-drift`
- `--backup=<file>`
- `--json`
- `--yes` / `-y`

Useful environment variables:

- `OUTLET_PRODUCTION_CONFIRM=1`
- `OUTLET_ALLOW_DRIFT=1`

---

[← Documentation index](README.md)
