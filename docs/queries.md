# Queries

`QueryBuilder` ([src/QueryBuilder.js](../src/QueryBuilder.js)) is returned by `Model.query()`, by static shortcuts such as `User.where(...)`, and by `db.from(table)` without a model.

- [Building queries](#building-queries)
- [Raw SQL with the `sql` tag](#raw-sql-with-the-sql-tag)
- [Relationship filters and aggregates](#relationship-filters-and-aggregates)
- [Retrieval and mutation](#retrieval-and-mutation)
- [Helpers](#helpers)
- [Standalone queries without a model](#standalone-queries-without-a-model)
- [Query log](#query-log)

## Building queries

Common methods:

- `select(...columns)`
- `columns([...])`
- `distinct()`
- `where(column, value)`
- `where(column, operator, value)`
- `orWhere(...)`
- `whereIn()`, `whereNotIn()`
- `whereNull()`, `whereNotNull()`
- `whereBetween()`, `whereNotBetween()`
- `whereLike()`
- `orderBy()`
- `limit()`, `offset()`, `skip()`, `take()`
- `groupBy()`
- `having()`, `havingRaw()`
- `join()`, `leftJoin()`, `rightJoin()`, `crossJoin()`
- `union()`, `unionAll()`

`limit()` and `offset()` accept only non-negative integers; cap them with `QueryBuilder.maxLimit` or `static maxLimit`. With `static queryable`, any other column is refused (see [Safety](safety.md)).

## Raw SQL with the `sql` tag

Every `*Raw` method (`whereRaw`, `orWhereRaw`, `havingRaw`, `orderByRaw`, `selectRaw`) takes a fragment built with the `sql` tag. Interpolated values always become bound parameters:

```js
const { sql } = require('outlet-orm');

User.query().whereRaw(sql`LOWER(email) = ${input}`);
User.query().orderByRaw(sql`${sql.id(column)} DESC`);   // checked identifier
User.query().selectRaw(sql`COUNT(*) AS total`);
const ids = sql.join([1, 2, 3].map((id) => sql`${id}`), sql`, `);
```

`sql.id(name)` inserts a validated identifier and `sql.raw(text)` inserts trusted constant text. Since 17.0, plain strings are refused; `OUTLET_STRICT_RAW=0` (or `sqlSettings.strictRaw = false`) disables the check while migrating old code.

## Relationship filters and aggregates

- `with(...)`
- `withCount(...)`
- `withSum(relation, column)`
- `withAvg(relation, column)`
- `withMin(relation, column)`
- `withMax(relation, column)`
- `whereHas(relation, callback)`
- `has(relation, count)`
- `whereDoesntHave(relation)`

## Retrieval and mutation

- `get()`
- `first()`
- `firstOrFail()`
- `paginate()`
- `count()`
- `exists()` / `doesntExist()`
- `insert()` / `insertGetId()`
- `update()`
- `updateAndFetch()`
- `delete()`
- `increment()` / `decrement()`

## Helpers

- `pluck(column)`
- `pluck(column, keyColumn)`
- `value(column)`
- `sum()`, `avg()`, `min()`, `max()`
- `chunk(size, callback)`
- `when(condition, callback, fallback)`
- `tap(callback)`
- `toSQL()`
- `dd()`
- `clone()`

Example:

```js
const rows = await User
  .where('status', 'active')
  .whereBetween('created_at', ['2026-01-01', '2026-12-31'])
  .withCount('posts')
  .withMax('posts', 'created_at')
  .orderBy('posts_count', 'desc')
  .get();
```

Further behaviors are covered by [tests/NewParityFeatures.test.js](../tests/NewParityFeatures.test.js), [tests/NewFeatures.test.js](../tests/NewFeatures.test.js), [tests/NewEvolutions.test.js](../tests/NewEvolutions.test.js), and [tests/QueryBuilderStandalone.test.js](../tests/QueryBuilderStandalone.test.js).

## Standalone queries without a model

Standalone example without a model:

```js
await db.from('users')
  .where('status', 'pending')
  .update({ status: 'active' });

const exists = await db.from('users')
  .where('email', 'ada@example.com')
  .exists();
```

Useful low-level functions:

- `select()`
- `insert()` / `insertMany()`
- `update()`
- `delete()`
- `count()`
- `aggregate()`
- `executeRawQuery()`
- `execute()`
- `increment()` / `decrement()`

## Query log

Query logging can be enabled globally:

```js
DatabaseConnection.enableQueryLog();
// ...
const log = DatabaseConnection.getQueryLog();
DatabaseConnection.flushQueryLog();
```

The journal backup flow relies on this mechanism.

---

[← Documentation index](README.md)
