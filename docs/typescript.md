# TypeScript

Declarations ship in [types/index.d.ts](../types/index.d.ts).

## Typed attributes and columns

```bash
outlet types ./models --out types/models.d.ts   # interfaces from static schema
```

```ts
import { Model } from 'outlet-orm';
import type { UserAttributes } from './types/models';

class User extends Model<UserAttributes> {
  static readonly table = 'users';
}

User.query().where('emial', 'x');   // compile error: unknown column
```

`generateTypes([User])` does the same from code. Qualified names (`posts.title`), aliases (`email as e`) and `*` remain accepted.

## Persisted and unsaved instances

```ts
const u = await User.find(1);        // Persisted<User> | null
const draft = User.parse(input);     // Unsaved<User>
const saved = await draft.save();    // persisted
if (model.isPersisted()) model.id;   // narrowing
```

`find`, `findOrFail`, `first`, `get`, `all`, `create`, `firstOrCreate` and `updateOrCreate` return `Persisted<T>`; `parse`, `parseAsync` and `safeParse` return `Unsaved<T>`. Assigning an unsaved instance where a saved one is expected is a compile error.

## Examples

- [examples/typescript-example.ts](../examples/typescript-example.ts)
- [examples/typescript-migration.ts](../examples/typescript-migration.ts)
- [examples/typescript-typed-model.ts](../examples/typescript-typed-model.ts)

Type tests live in `tests/types` (`npm run test:types`).

---

[← Documentation index](README.md)
