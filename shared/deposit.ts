import Decimal from "decimal.js";

const D = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });
// 5% is a cautious starting point because home building deposits are often capped by state law.
export const DEFAULT_QUOTE_TERMS =
  "Payment terms: 5% deposit required before commencement. Balance due within 14 days of completion. This quote is valid for 30 days from the date of issue.";

const PERCENT = String.raw`(?<![\d.])(\d{1,3}(?:\.\d{1,2})?)\s*%`;

/**
 * Reads the deposit percentage the customer agreed to from the issued terms.
 * Returns null when it is missing or ambiguous: never guess an amount to bill.
 */
export function agreedDepositPercent(terms: string | null | undefined): number | null {
  if (!terms) return null;
  const found = new Set<number>();
  for (const pattern of [`${PERCENT}\\s+(?:upfront\\s+|initial\\s+)?deposit`, `deposit\\s*(?:of|is|:)?\\s*${PERCENT}`]) {
    for (const match of Array.from(terms.matchAll(new RegExp(pattern, "gi")))) found.add(Number(match[1]));
  }
  if (found.size !== 1) return null;
  const [percent] = Array.from(found);
  return percent > 0 && percent <= 100 ? percent : null;
}

/** Deposit in dollars from a GST-inclusive quote total. GST is 1/11 of the deposit. */
export function depositAmounts(totalIncGst: string | number, percent: number) {
  const total = new D(totalIncGst).mul(percent).div(100).toDecimalPlaces(2);
  return { total: total.toFixed(2), gst: total.div(11).toDecimalPlaces(2).toFixed(2) };
}
