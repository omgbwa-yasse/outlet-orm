# Quick start

From an empty folder to a validated, queryable model in four steps. This example uses SQLite so it runs without a server.

```bash
npm install outlet-orm sqlite3
```

## 1. Connect

```js
const { DatabaseConnection, Model, Schema, t, inv, sql } = require('outlet-orm');

const db = new DatabaseConnection({ driver: 'sqlite', database: 'app.db' });
Model.setConnection(db);
```

## 2. Declare a model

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

From this single declaration outlet-orm derives the validation rules, casts, the hidden and guarded fields, the fillable and queryable whitelists, and the table definition.

## 3. Create the table

Usually inside a migration (`npx outlet migrate make create_users_table`):

```js
await new Schema(db).create('users', (table) => User.defineColumns(table));
```

`defineColumns` adds the columns, the unique index, and `CHECK` constraints for the bounds and the `admin_is_verified` invariant.

## 4. Use it

```js
// parse untrusted input: role is guarded, so it is ignored here
const r = User.safeParse(req.body);
if (!r.ok) return res.status(422).json(r.error.errors);
const user = await r.value.save();

// query
const recent = await User
  .where('role', 'user')
  .with('posts')
  .orderBy('id', 'desc')
  .limit(20)
  .get();

// raw SQL only through the sql tag: values are always bound
const found = await User.query().whereRaw(sql`LOWER(email) = ${email}`).first();

JSON.stringify(user); // password is never included
```

## What you get for free

| You wrote | outlet-orm enforces |
| --- | --- |
| `t.string(254).email().unique()` | email format and length on save, `VARCHAR(254)` + unique index |
| `.hidden()` | never serialized, refused in `where` / `orderBy` |
| `.guarded()` | never filled from `create()`, `fill()` or `safeParse()` |
| `inv.when(...)` | checked by `save()` and by a `CHECK` constraint |

## Next steps

- [Models](models.md): every field type, modifier and invariant
- [Queries](queries.md): the full query builder
- [Safety and verification](safety.md): `outlet audit` and `outlet check` in CI
- [TypeScript](typescript.md): typed columns and `Persisted<T>`
