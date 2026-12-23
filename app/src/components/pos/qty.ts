/**
 * Reads a quantity, weight or percentage typed at the till. A comma is always the decimal point here
 * ("1,5" = 1.5): nobody types thousands separators for a quantity. Returns NaN when it is not a number.
 */
export function parseQty(input: string): number {
  const clean = input.replace(/[٠-٩]/g, (c) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(c))).replace(/[\s\u00a0\u202f]/g, '').replace(/[٫,]/g, '.')
  if (!/^(\d+\.?\d*|\.\d+)$/.test(clean)) return NaN
  return parseFloat(clean)
}

/** A quantity as it is shown on the ticket: up to three decimals, no trailing zeros. */
export const showQty = (n: number) => String(Number(n.toFixed(3)))
