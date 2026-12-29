import { loadCurrencyRates, parseCurrencyRates } from './currency-rates.js';

describe('parseCurrencyRates', () => {
  it('читает курсы из файла проекта', () => {
    expect(loadCurrencyRates().get('USD')).toBe('1');
  });

  it.each([
    ['нет USD', '{"EUR":"1.08"}'],
    ['USD не равен 1', '{"USD":"2"}'],
    ['нулевой курс', '{"USD":"1","EUR":"0.00"}'],
    ['отрицательный курс', '{"USD":"1","EUR":"-1"}'],
    ['курс числом: float теряет точность', '{"USD":"1","EUR":1.08}'],
    ['неверный код валюты', '{"USD":"1","eur":"1.08"}'],
  ])('не запускается с ошибкой в конфиге: %s', (_name, json) => {
    expect(() => parseCurrencyRates(json)).toThrow();
  });
});
