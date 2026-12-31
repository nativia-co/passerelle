/**
 * Reference normalisation used by the matcher. It is deliberately conservative: two references
 * are equal only after removing punctuation, case and Unicode composition differences. Similar
 * references are reported as fuzzy, never silently treated as exact.
 */
export function normalizeReference(value: string | null | undefined): string {
  if (typeof value !== 'string') return '';
  return value.normalize('NFKC').trim().toUpperCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

/** Levenshtein distance, two rows, so long references stay cheap. */
export function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      const substitution = previous[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1);
      current[j] = Math.min(previous[j]! + 1, current[j - 1]! + 1, substitution);
    }
    previous = current;
  }
  return previous[b.length]!;
}

/** 1 for equal strings, down to 0. Two empty strings are not similar: there is nothing to match. */
export function referenceSimilarity(a: string, b: string): number {
  const left = normalizeReference(a);
  const right = normalizeReference(b);
  if (!left || !right) return 0;
  if (left === right) return 1;
  return 1 - levenshtein(left, right) / Math.max(left.length, right.length);
}

/** Last 8 digits of a phone number, the part that survives `+237 6 70...`, `00237...` and `670...`. */
export function phoneTail(phone: string | null | undefined): string {
  const digits = (phone ?? '').replace(/\D/g, '');
  return digits.length >= 8 ? digits.slice(-8) : '';
}

/**
 * Comparable references of a transaction: its operator reference, merchant reference and id.
 * Anything a statement may legitimately put in a "reference" column is here.
 */
export function transactionReferences(tx: {
  id: string;
  operator_reference: string | null;
  reference: string | null;
}): string[] {
  return [tx.operator_reference, tx.reference, tx.id].filter((v): v is string => typeof v === 'string' && normalizeReference(v).length > 0);
}
