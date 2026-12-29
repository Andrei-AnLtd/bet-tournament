import { readFileSync } from 'node:fs';
import { z } from 'zod';

export const CURRENCY_RATES = Symbol('CURRENCY_RATES');

/** How many USD one unit of the currency is worth. Rates are strings to keep them exact. */
export type CurrencyRates = ReadonlyMap<string, string>;

const ratesSchema = z
  .record(
    z.string().regex(/^[A-Z]{3,10}$/, 'Currency code must be 3-10 uppercase Latin letters'),
    z
      .string()
      .regex(/^\d{1,9}(\.\d{1,18})?$/, 'Rate must be a decimal number in quotes')
      .refine((rate) => /[1-9]/.test(rate), 'Rate must be greater than zero'),
  )
  .refine((rates) => Number(rates.USD) === 1, 'USD rate is required and must be 1');

export function parseCurrencyRates(json: string): CurrencyRates {
  return new Map(Object.entries(ratesSchema.parse(JSON.parse(json))));
}

export function loadCurrencyRates(path = 'config/currency-rates.json'): CurrencyRates {
  return parseCurrencyRates(readFileSync(path, 'utf8'));
}
