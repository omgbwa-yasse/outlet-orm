# Relationships

Relationships supported by the ORM core:

- `hasOne`
- `hasMany`
- `belongsTo`
- `belongsToMany`
- `hasManyThrough`
- `hasOneThrough`
- `morphOne`
- `morphMany`
- `morphTo`

Example:

```js
class User extends Model {
  static table = 'users';
  static connection = db;

  posts() {
    return this.hasMany(Post, 'user_id', 'id');
  }
}

class Post extends Model {
  static table = 'posts';
  static connection = db;

  author() {
    return this.belongsTo(User, 'user_id', 'id');
  }
}

const users = await User.with('posts').get();
```

Additional capabilities:

- constrained eager loading
- nested eager loading through dot notation
- `withDefault()` on relationships
- `attach()`, `detach()`, `sync()` on `belongsToMany`
- morph map support through `Model.setMorphMap(...)`

Related test suites:

- [tests/HasManyThrough.test.js](../tests/HasManyThrough.test.js)
- [tests/Polymorphic.test.js](../tests/Polymorphic.test.js)
- [tests/NestedEager.test.js](../tests/NestedEager.test.js)

Relationship-aware query helpers (`with`, `withCount`, `whereHas`, …) are listed in [Queries](queries.md#relationship-filters-and-aggregates).

---

[← Documentation index](README.md)
