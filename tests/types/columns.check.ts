// Type-level test: run `npm run test:types`.
import { Model, QueryBuilder } from 'outlet-orm';

interface UserAttributes { id: number; email: string; name: string }
class User extends Model<UserAttributes> {}

declare const q: QueryBuilder<User>;
q.where('email', 'a').orderBy('name').select('id', 'posts.title', 'email as e', '*');
q.whereIn('id', [1, 2]).groupBy('name');

// @ts-expect-error unknown column
q.where('emial', 'a');
// @ts-expect-error unknown column
q.orderBy('passwrd');

declare const loose: QueryBuilder<Model>;
loose.where('anything', 1);
