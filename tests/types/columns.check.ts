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

// Typestate
import { Persisted, Unsaved } from 'outlet-orm';
async function typestate() {
  const found = await User.find(1);
  if (found) {
    const p: Persisted<User> = found;
    const asUser: User = p; // still a plain User
    void asUser;
  }
  const parsed = User.parse({ email: 'a@b.co' });
  const u: Unsaved<User> = parsed;
  // @ts-expect-error an unsaved instance is not persisted
  const wrong: Persisted<User> = parsed;
  void u; void wrong;
  const saved = await parsed.save();
  const ok: Persisted<User> = saved;
  void ok;
  const any = new User();
  if (any.isPersisted()) {
    const narrowed: Persisted<User> = any;
    void narrowed;
  }
}
void typestate;
