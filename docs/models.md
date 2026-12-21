# Models

Models are Active Record classes built on [src/Model.js](../src/Model.js). Since 17.0 the recommended way to describe one is a single declarative `static schema`; the older hand-written properties (`fillable`, `rules`, `casts`, `hidden`) remain supported and still win when both are set.

- [Defining a model](#defining-a-model)
- [Declarative schema](#declarative-schema)
- [Invariants](#invariants)
- [Parsing untrusted input](#parsing-untrusted-input)
- [Validation rules](#validation-rules)
- [Working with instances](#working-with-instances)
- [Visibility and casts](#visibility-and-casts)
- [Events, observers, and scopes](#events-observers-and-scopes)
- [Soft deletes](#soft-deletes)

## Defining a model

```js
const { Model, t, inv } = require('outlet-orm');

class User extends Model {
  static table = 'users';
  static connection = db;            // or Model.setConnection(db) at bootstrap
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

Other static properties: `primaryKey` (default `id`), `timestamps` (default `true`), `appends`, `softDeletes`, `DELETED_AT`, `queryable`, `maxLimit`, `validateOnSave` (default `true`).

## Declarative schema

`static schema` derives `rules`, `casts`, `hidden`, `guarded`, `fillable` (with `strictFillable`), `queryable`, the migration columns (with `CHECK` constraints for numeric `min`/`max`), a JSON Schema and TypeScript types. Explicit static properties on the class still win.

```js
const { Model, t, generateTypes } = require('outlet-orm');

class Account extends Model {
  static table = 'accounts';
  static schema = {
    id: t.id(),
    email: t.string(254).email().unique(),
    balance: t.decimal(12, 2).min(0).default(0),   // validator rule + CHECK (balance >= 0)
    status: t.enum(['active', 'closed']).default('active'),
    owner_id: t.foreignId('users').nullable(),     // exists:users,id + foreign key
    password: t.string().hidden(),                 // hidden and not queryable
    is_admin: t.boolean().guarded().default(false),
  };
}

// migration
await schema.create('accounts', (table) => Account.defineColumns(table));

// untrusted input
const r = Account.safeParse(req.body);             // { ok, value } | { ok: false, error }
const account = await Account.parseAsync(req.body); // also checks unique / exists

Account.toJSONSchema();                             // JSON Schema 2020-12
fs.writeFileSync('types/models.d.ts', generateTypes([Account]));
```

Field types: `t.id`, `string(n)`, `text`, `integer`, `bigInteger`, `boolean`, `decimal(p, s)`, `float`, `date`, `datetime`, `timestamp`, `json`, `uuid`, `enum([...])`, `foreignId(table)`.
Modifiers: `nullable`, `unique`, `default`, `min`, `max`, `email`, `url`, `regex`, `hidden`, `guarded`, `queryable`, `rules`, `comment`.

Other generated artifacts: `Model.toZod(z)` (a strict Zod object, invariants included), `Model.toTypeScript()`, and the `outlet types` command (see [TypeScript](typescript.md)).

## Invariants

```js
const { inv } = require('outlet-orm');

class Booking extends Model {
  static schema = { /* ... */ };
  static invariants = {
    ordered:         inv.lt('starts_at', inv.col('ends_at')),
    closed_has_date: inv.when(inv.eq('status', 'closed'), inv.notNull('closed_at')),
    app_only:        (m) => m.code !== 'TEST',   // functions: app only, reported by `outlet audit`
  };
}
```

`inv.*()` invariants run in `validate()`/`save()` (error key = invariant name) and `Model.defineColumns(table)` emits each one as a `CHECK` constraint. They follow SQL `NULL` semantics, so the app and the database agree. `defineColumns` also emits `CHECK`s for numeric `min`/`max`, string length bounds, and, on SQLite (where `VARCHAR`/`ENUM` are plain `TEXT`), for `string(n)` and enum values.

Invariant builders: `eq`, `ne`, `lt`, `lte`, `gt`, `gte`, `between`, `in`, `notNull`, `isNull`, `length`, `and`, `or`, `not`, `when`, and `inv.col(name)` to compare two columns.

## Parsing untrusted input

Parse at the boundary instead of creating models from raw request bodies:

```js
const r = User.safeParse(req.body);           // never throws
if (!r.ok) return res.status(422).json(r.error.errors);

const user = User.parse(req.body);            // throws ValidationError
const checked = await User.parseAsync(req.body); // also runs unique / exists
await checked.save();
```

The parsed value only contains declared, fillable attributes. In TypeScript, `parse*` returns `Unsaved<T>`.

## Validation rules

The model layer also covers:

- accessors / mutators
- validation rules through `static rules`, run automatically by `save()` / `create()` (`static validateOnSave = false` to opt out)
- `validate()`, `validateOrFail()`, `validateAsync()`, `validateOrFailAsync()`
- `fillable` guarding on insert / update

```js
const { Model, Validator, ValidationError } = require('outlet-orm');

class User extends Model {
  static table = 'users';
  static rules = {
    email: 'required|email|max:254|unique',
    role_id: 'nullable|integer|exists:roles,id',
    slug: ['required', /^[a-z0-9-]+$/],
  };
  static validationMessages = { 'email.unique': 'This email is already taken' };
}

Validator.extend('even', (value) => (Number(value) % 2 === 0 ? null : 'must be even'));

try {
  await User.create(input);
} catch (e) {
  if (e instanceof ValidationError) console.log(e.errors, e.failures); // failures carry rule codes
}
```

Rules: `required`, `nullable`, `sometimes`, `bail`, `string`, `integer`, `numeric`, `boolean`, `array`, `object`, `email`, `url`, `uuid`, `date` (ISO 8601), `json`, `min`, `max`, `between`, `size`, `digits`, `digits_between`, `in`, `not_in`, `regex`, `confirmed`, `unique[:column]`, `exists:table[,column]`. An unknown rule throws. `ApiValidator` uses the same engine for the rules it does not define itself.

## Working with instances

Main model capabilities:

- static CRUD: `all()`, `find()`, `findOrFail()`, `create()`, `insert()`, `update()`, `delete()`
- lookup helpers: `first()`, `firstOrCreate()`, `firstOrNew()`, `updateOrCreate()`, `upsert()`
- pagination: `paginate(page, perPage)`
- streaming: `cursor(chunkSize)`
- serialization: `toJSON()`, `only()`, `except()`
- lifecycle: `save()`, `destroy()`, `fresh()`, `refresh()`, `replicate()`
- change tracking: `getDirty()`, `isDirty()`, `wasChanged()`, `getChanges()`

Useful detail: instances are wrapped in a `Proxy`, which enables property-style access:

```js
const user = await User.find(1);

console.log(user.name);
user.name = 'Grace';
await user.save();
```

Instances are wrapped in a `Proxy` (covered by [tests/PropertyAccess.test.js](../tests/PropertyAccess.test.js)). `isPersisted()` tells whether the instance exists in the database.

## Visibility and casts

### Visibility and serialization

- `static hidden`
- `withHidden()`
- `withoutHidden(show)`
- `makeVisible()`
- `makeHidden()`
- `static appends`

Also demonstrated in [examples/hidden-attributes-demo.js](../examples/hidden-attributes-demo.js).

### Casts

Supported cast types:

- `int` / `integer`
- `float` / `double`
- `string`
- `bool` / `boolean`
- `array`
- `json`
- `date`
- `datetime`
- `timestamp`


## Events, observers, and scopes

Supported events:

- `creating`, `created`
- `updating`, `updated`
- `saving`, `saved`
- `deleting`, `deleted`
- `restoring`, `restored`

You can use:

- `Model.on(event, callback)`
- helper methods such as `creating(...)`, `saved(...)`, and others
- `Model.observe(MyObserver)`
- global scopes via `addGlobalScope()` / `withoutGlobalScope()` / `withoutGlobalScopes()`
- local scopes verified by [tests/NewEvolutions.test.js](../tests/NewEvolutions.test.js)

## Soft deletes

Soft-delete features:

- `static softDeletes = true`
- `static DELETED_AT`
- `withTrashed()`
- `onlyTrashed()`
- `trashed()`
- `restore()`
- `forceDelete()`

The schema builder also exposes `softDeletes()` to add `deleted_at`.

---

[← Documentation index](README.md)
