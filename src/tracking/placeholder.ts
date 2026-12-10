/** Shortest digit run judged as a pattern; shorter runs repeat by chance. */
const MIN_RUN = 6;

/** Words that only appear in sample, test or form-filler numbers. */
const SAMPLE_WORDS = /EXAMPLE|SAMPLE|DUMMY|XXXXX/u;

function sameDigit(digits: string): boolean {
  return /^(\d)\1*$/u.test(digits);
}

function straightRun(digits: string): boolean {
  const step = (Number(digits[1]) - Number(digits[0]) + 10) % 10;
  if (step !== 1 && step !== 9) return false;
  for (let i = 1; i < digits.length; i += 1) {
    if ((Number(digits[i]) - Number(digits[i - 1]) + 10) % 10 !== step) return false;
  }
  return true;
}

function patterned(digits: string): boolean {
  return digits.length >= MIN_RUN && (sameDigit(digits) || straightRun(digits));
}

/**
 * True for a number nobody ships with: its digits are one repeated digit or a straight run
 * (`123456789`, `987654321`, wrapping past 9), also when a check digit follows the run, or it
 * holds a sample word. Carriers answer such numbers with old test scans, so detection skips them.
 */
export function isPlaceholder(trackingNumber: string): boolean {
  const upper = trackingNumber.toUpperCase();
  if (SAMPLE_WORDS.test(upper)) return true;
  const digits = upper.replace(/\D/gu, "");
  return patterned(digits) || patterned(digits.slice(0, -1));
}
