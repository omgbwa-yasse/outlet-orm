# Upgrading

## To 17.0

- **Strict raw SQL is the default.** `whereRaw('...')`, `selectRaw`, `havingRaw`, `orderByRaw`, `orWhereRaw` refuse plain strings: wrap them in ``sql`...` `` (constants too). While migrating, set `OUTLET_STRICT_RAW=0` or `sqlSettings.strictRaw = false`; `outlet audit src` lists the call sites.
- **Typestate return types (TypeScript only).** `find`, `first`, `get`, `all`, `create`, `firstOrCreate`, `updateOrCreate` return `Persisted<T>`; `parse` / `safeParse` return `Unsaved<T>`. Code that assigned an unsaved instance where a saved one is expected now fails to compile; call `save()` or check `isPersisted()`.
- `parse`, `parseAsync` and `safeParse` are typed with `this`, so they work on `Model<Attributes>` subclasses.

Full details per version: [CHANGELOG.md](../CHANGELOG.md).

---

[← Documentation index](README.md)
