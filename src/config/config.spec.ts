import { configSchema } from './config.js';

const required = {
  DATABASE_URL: 'postgres://user:password@localhost:5432/db',
  RABBITMQ_URL: 'amqp://localhost:5672',
};

describe('configSchema', () => {
  it('по умолчанию начисляет за всю выплату', () => {
    expect(configSchema.parse(required)).toMatchObject({ PORT: 3000, POINTS_BASIS: 'win_amount' });
  });

  it('позволяет выбрать net_win', () => {
    const config = configSchema.parse({ ...required, POINTS_BASIS: 'net_win' });
    expect(config.POINTS_BASIS).toBe('net_win');
  });

  it.each([
    ['нет адреса базы', { DATABASE_URL: undefined }],
    ['нет адреса RabbitMQ', { RABBITMQ_URL: undefined }],
    ['чужой протокол', { DATABASE_URL: 'http://localhost' }],
    ['неизвестное правило начисления', { POINTS_BASIS: 'stake' }],
    ['неверный порт', { PORT: 'abc' }],
  ])('не принимает: %s', (_name, changes) => {
    expect(configSchema.safeParse({ ...required, ...changes }).success).toBe(false);
  });
});
