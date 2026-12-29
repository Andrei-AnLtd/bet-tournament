import { calculatePoints } from './points.js';

const points = (winAmount: string, usdRate = '1') =>
  calculatePoints({ stake: '10', winAmount, usdRate, basis: 'win_amount' });

describe('calculatePoints', () => {
  it.each([
    ['25', '25'],
    ['10.99', '10'],
    ['0.99', '0'],
    ['1', '1'],
    ['0', '0'],
  ])('gives points for full dollars: %s USD', (winAmount, expected) => {
    expect(points(winAmount)).toBe(expected);
  });

  it('rounds after the conversion, not before it', () => {
    expect(points('10.99', '1.08')).toBe('11'); // 11.8692
  });

  it('does not lose a point because of float: 100 * 0.29 = 28.999999999999996', () => {
    expect(100 * 0.29).toBeLessThan(29);
    expect(points('100', '0.29')).toBe('29');
  });

  it('does not round up at a dollar boundary with long fractions', () => {
    expect(points('999999999999.999999999999999999', '1')).toBe('999999999999');
    expect(points('0.999999999999999999', '1.000000000000000001')).toBe('0');
  });

  describe('net_win', () => {
    const net = (stake: string, winAmount: string) =>
      calculatePoints({ stake, winAmount, usdRate: '1', basis: 'net_win' });

    it('counts only the profit', () => {
      expect(net('1000', '1010')).toBe('10');
    });

    it('gives no points for a refunded stake and never goes below zero', () => {
      expect(net('100', '100')).toBe('0');
      expect(net('100', '40')).toBe('0');
    });
  });
});
