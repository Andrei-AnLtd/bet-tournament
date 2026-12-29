import { idSchema } from './id.js';

describe('idSchema', () => {
  it.each(['alice', '42', 'игрок', 'José', 'a b', 'x'.repeat(128)])('accepts: %s', (id) => {
    expect(idSchema.parse(id)).toBe(id);
  });

  it.each([
    ['empty string', ''],
    ['129 characters', 'x'.repeat(129)],
    ['leading and trailing spaces', ' alice '],
    ['null byte', 'a\u0000b'],
    ['half of a surrogate pair', '\uD800'],
    ['trace of a broken encoding', 'Jos\uFFFD'],
  ])('rejects: %s', (_name, id) => {
    expect(idSchema.safeParse(id).success).toBe(false);
  });
});
