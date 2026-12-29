import { Decimal as BaseDecimal } from 'decimal.js';
import type { PointsBasis } from '../config/config.js';

// По умолчанию decimal.js хранит 20 значащих цифр. Произведение суммы на курс бывает длиннее,
// и округление вверх на границе доллара дало бы лишнее очко.
const Decimal = BaseDecimal.clone({ precision: 100 });

interface PointsInput {
  stake: string;
  winAmount: string;
  usdRate: string;
  basis: PointsBasis;
}

/** Правило турнира: 1 очко за каждый полный 1 USD. Меняется только здесь. */
export function calculatePoints({
  stake,
  winAmount,
  usdRate,
  basis,
}: PointsInput): string {
  const won =
    basis === 'net_win'
      ? new Decimal(winAmount).minus(stake)
      : new Decimal(winAmount);
  return Decimal.max(won, 0).times(usdRate).floor().toFixed();
}
