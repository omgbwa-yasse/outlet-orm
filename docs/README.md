# outlet-orm documentation

| Guide | Contents |
| --- | --- |
| [Getting started](getting-started.md) | why outlet-orm, installation, creating a project, connecting |
| [Quick start](quick-start.md) | a validated, queryable model in four steps |
| [Models](models.md) | Active Record, declarative `static schema`, invariants, parsing input, validation, casts, events, soft deletes |
| [Queries](queries.md) | QueryBuilder, raw SQL with the `sql` tag, aggregates, standalone queries, query log |
| [Relationships](relationships.md) | `hasOne` … `morphTo`, eager loading, pivots |
| [Connections and transactions](connections.md) | configuration, TLS, transactions, savepoints, isolation levels, views / triggers / procedures |
| [Migrations, seeders, and backups](migrations.md) | schema builder, migrations from models, `schema diff` / `pull`, seeders, backups |
| [Safety and verification](safety.md) | secure defaults, `outlet audit`, `outlet check`, recommended CI |
| [TypeScript](typescript.md) | typed columns, `Persisted<T>` / `Unsaved<T>`, `outlet types` |
| [API layer](api-layer.md) | REST / GraphQL models over HTTP, cache, offline, spec import and diff |
| [AI and MCP](ai-and-mcp.md) | providers, NL→SQL, AI seeding, MCP server |
| [CLI reference](cli.md) | every `outlet` command and `outlet migrate` flag |
| [Upgrading](upgrading.md) | breaking changes and migration notes |

The test suites in [tests](../tests) are the most precise behavior map of the package; examples live in [examples](../examples).
