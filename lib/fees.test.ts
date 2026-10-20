import { test } from "node:test";
import assert from "node:assert/strict";
import {
  PROCESSING_FEE_FIXED_FILS,
  PROCESSING_FEE_PERCENT,
  grossUpForProcessing,
  platformFee,
  ticketBreakdown,
} from "./fees.ts";

test("platformFee: 5% of AED 100 is AED 5", () => {
  assert.equal(platformFee(10_000, 500), 500);
});

test("platformFee: zero for founding hosts (0 bps) and free tickets", () => {
  assert.equal(platformFee(10_000, 0), 0);
  assert.equal(platformFee(0, 500), 0);
});

test("platformFee: rounds to the nearest fil", () => {
  assert.equal(platformFee(1_999, 500), 100); // 99.95 → 100
  assert.equal(platformFee(1_001, 250), 25); // 25.025 → 25
});

test("grossUpForProcessing: AED 100 → AED 104.12", () => {
  // (10000 + 100) / 0.971 = 10401.65 → ceil 10402
  assert.equal(grossUpForProcessing(10_000), 10_402);
});

test("grossUpForProcessing: host nets at least the ticket price after Stripe's fee", () => {
  for (const price of [500, 1_000, 2_500, 7_500, 10_000, 25_000, 99_999]) {
    const charged = grossUpForProcessing(price);
    const stripeFee = Math.round(charged * PROCESSING_FEE_PERCENT) + PROCESSING_FEE_FIXED_FILS;
    assert.ok(charged - stripeFee >= price, `price ${price}: charged ${charged}, fee ${stripeFee}`);
    assert.ok(charged - stripeFee <= price + 1, `price ${price}: overcharged`);
  }
});

test("grossUpForProcessing: free stays free", () => {
  assert.equal(grossUpForProcessing(0), 0);
});

test("ticketBreakdown: absorb vs pass on", () => {
  assert.deepEqual(ticketBreakdown(10_000, 500, false), {
    ticketPrice: 10_000,
    processingFee: 0,
    total: 10_000,
    platformFee: 500,
  });
  assert.deepEqual(ticketBreakdown(10_000, 500, true), {
    ticketPrice: 10_000,
    processingFee: 402,
    total: 10_402,
    platformFee: 500,
  });
});
