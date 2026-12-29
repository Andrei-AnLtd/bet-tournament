import { Decimal as BaseDecimal } from 'decimal.js';
import type { PointsBasis } from '../config/config.js';

// By default decimal.js keeps 20 significant digits. An amount multiplied by a rate can be longer,
// and rounding up at a dollar boundary would give an extra point.
const Decimal = BaseDecimal.clone({ precision: 100 });

interface PointsInput {
  stake: string;
  winAmount: string;
  usdRate: string;
  basis: PointsBasis;
}

/** Tournament rule: 1 point for each full 1 USD. This is the only place to change it. */
export function calculatePoints({ stake, winAmount, usdRate, basis }: PointsInput): string {
  const won = basis === 'net_win' ? new Decimal(winAmount).minus(stake) : new Decimal(winAmount);
  return Decimal.max(won, 0).times(usdRate).floor().toFixed();
}
