import type { Operator } from './transaction.js';

const E164 = /^\+[1-9]\d{7,14}$/;

/** Normalizes "+237 6 70 00 00 00" or "00237670000000" to "+237670000000". Returns null if invalid. */
export function normalizePhone(input: string): string | null {
  let phone = input.replace(/[\s.\-()]/g, '');
  if (phone.startsWith('00')) phone = `+${phone.slice(2)}`;
  return E164.test(phone) ? phone : null;
}

/**
 * Guesses the operator from the number when the country uses fixed prefixes.
 * Currently covers Cameroon (+237) and Côte d'Ivoire (+225); contributions for other countries are welcome.
 */
export function detectOperator(phone: string): Operator | null {
  if (phone.startsWith('+237') && phone.length === 13) {
    const n = phone.slice(4);
    const p2 = Number(n.slice(0, 2));
    const p3 = Number(n.slice(0, 3));
    if (p2 === 67 || (p3 >= 650 && p3 <= 654) || (p3 >= 680 && p3 <= 684)) return 'mtn_momo';
    if (p2 === 69 || (p3 >= 655 && p3 <= 659) || (p3 >= 685 && p3 <= 689)) return 'orange_money';
  }
  // Côte d'Ivoire (+225 + 10 digits) — source: ARTCI 10-digit numbering plan (https://www.artci.ci/, in force since 31 Jan 2021): 01 = Moov, 05 = MTN, 07 = Orange.
  if (phone.startsWith('+225') && phone.length === 14) {
    const p2 = phone.slice(4, 6);
    if (p2 === '01') return 'moov_money';
    if (p2 === '05') return 'mtn_momo';
    if (p2 === '07') return 'orange_money';
  }
  return null;
}
