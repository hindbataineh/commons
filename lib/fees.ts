// Fee maths for paid tickets. All amounts are in fils (1/100 AED).
//
// Stripe UAE domestic card rate, checked 2026-10-20. International cards cost
// +1% and currency conversion +1%, so the pass-on estimate (domestic rate) may
// undercharge slightly when a member pays with a foreign card.
export const PROCESSING_FEE_PERCENT = 0.029;
export const PROCESSING_FEE_FIXED_FILS = 100;

export const DEFAULT_PLATFORM_FEE_BPS = 500;

/** Commons' fee, always calculated on the base ticket price. */
export function platformFee(price: number, bps: number): number {
  if (price <= 0 || bps <= 0) return 0;
  return Math.round((price * bps) / 10_000);
}

/** Price to charge so that after Stripe's estimated fee the host still nets `price`. */
export function grossUpForProcessing(price: number): number {
  if (price <= 0) return 0;
  return Math.ceil((price + PROCESSING_FEE_FIXED_FILS) / (1 - PROCESSING_FEE_PERCENT));
}

/** What the member pays for one ticket, and how it splits. */
export function ticketBreakdown(price: number, bps: number, passProcessingFee: boolean) {
  const total = passProcessingFee ? grossUpForProcessing(price) : price;
  return {
    ticketPrice: price,
    processingFee: total - price,
    total,
    platformFee: platformFee(price, bps),
  };
}
