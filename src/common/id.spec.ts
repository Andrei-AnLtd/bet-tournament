import { idSchema } from './id.js';

describe('idSchema', () => {
  it.each(['alice', '42', 'игрок', 'José', 'a b', 'x'.repeat(128)])('принимает: %s', (id) => {
    expect(idSchema.parse(id)).toBe(id);
  });

  it.each([
    ['пустая строка', ''],
    ['129 символов', 'x'.repeat(129)],
    ['пробелы по краям', ' alice '],
    ['нулевой байт', 'a\u0000b'],
    ['половина суррогатной пары', '\uD800'],
    ['след повреждённой кодировки', 'Jos\uFFFD'],
  ])('отклоняет: %s', (_name, id) => {
    expect(idSchema.safeParse(id).success).toBe(false);
  });
});
