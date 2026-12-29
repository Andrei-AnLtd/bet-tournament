import { loadCurrencyRates, parseCurrencyRates } from './currency-rates.js';

describe('parseCurrencyRates', () => {
  it('reads rates from the project file', () => {
    expect(loadCurrencyRates().get('USD')).toBe('1');
  });

  it.each([
    ['missing USD', '{"EUR":"1.08"}'],
    ['USD is not 1', '{"USD":"2"}'],
    ['zero rate', '{"USD":"1","EUR":"0.00"}'],
    ['negative rate', '{"USD":"1","EUR":"-1"}'],
    ['rate as a number: float loses precision', '{"USD":"1","EUR":1.08}'],
    ['invalid currency code', '{"USD":"1","eur":"1.08"}'],
  ])('fails on an invalid config: %s', (_name, json) => {
    expect(() => parseCurrencyRates(json)).toThrow();
  });
});
