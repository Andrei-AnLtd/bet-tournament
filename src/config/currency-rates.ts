import { readFileSync } from 'node:fs';
import { z } from 'zod';

export const CURRENCY_RATES = Symbol('CURRENCY_RATES');

/** Сколько USD стоит одна единица валюты. Курсы хранятся строками, чтобы не терять точность. */
export type CurrencyRates = ReadonlyMap<string, string>;

const ratesSchema = z
  .record(
    z
      .string()
      .regex(/^[A-Z]{3,10}$/, 'Код валюты: 3-10 заглавных латинских букв'),
    z
      .string()
      .regex(/^\d{1,9}(\.\d{1,18})?$/, 'Курс: десятичное число в кавычках')
      .refine((rate) => /[1-9]/.test(rate), 'Курс должен быть больше нуля'),
  )
  .refine((rates) => Number(rates.USD) === 1, 'Курс USD обязателен и равен 1');

export function parseCurrencyRates(json: string): CurrencyRates {
  return new Map(Object.entries(ratesSchema.parse(JSON.parse(json))));
}

export function loadCurrencyRates(
  path = 'config/currency-rates.json',
): CurrencyRates {
  return parseCurrencyRates(readFileSync(path, 'utf8'));
}
