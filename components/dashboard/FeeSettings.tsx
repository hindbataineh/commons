"use client";

import Link from "next/link";
import { ticketBreakdown } from "@/lib/fees";
import { formatRevenue } from "@/lib/utils";

/** "Who pays card processing fees?" toggle plus a live preview of what members pay. */
export default function FeeSettings({
  priceAed,
  passProcessingFee,
  onChange,
  platformFeeBps,
  chargesEnabled,
}: {
  priceAed: string;
  passProcessingFee: boolean;
  onChange: (pass: boolean) => void;
  platformFeeBps: number | null;
  chargesEnabled: boolean | null;
}) {
  const priceFils = Math.round(Math.max(0, parseFloat(priceAed || "0") || 0) * 100);
  if (priceFils === 0) return null;

  const fees = platformFeeBps === null ? null : ticketBreakdown(priceFils, platformFeeBps, passProcessingFee);
  const commonsFee = fees && (fees.platformFee > 0 ? `Commons fee ${formatRevenue(fees.platformFee)}.` : "No Commons fee.");

  const option = (pass: boolean, label: string) => (
    <button
      type="button"
      onClick={() => onChange(pass)}
      className={`flex-1 rounded-lg border px-3 py-2 text-sm transition-colors ${
        passProcessingFee === pass
          ? "border-charcoal bg-charcoal text-cream"
          : "border-sand bg-white text-charcoal hover:bg-sand/30"
      }`}
    >
      {label}
    </button>
  );

  return (
    <div className="flex flex-col gap-2">
      <label className="text-sm font-medium text-charcoal">Who pays card processing fees?</label>
      <div className="flex gap-2">
        {option(false, "I'll absorb them")}
        {option(true, "Add to ticket price")}
      </div>
      {fees && (
        <p className="text-xs text-muted leading-relaxed">
          {passProcessingFee
            ? `Members pay ~${formatRevenue(fees.total)} (${formatRevenue(fees.ticketPrice)} + processing fee). ${commonsFee}`
            : `Members pay ${formatRevenue(fees.total)}. ${commonsFee} Card processing fees come out of your payout.`}
        </p>
      )}
      {chargesEnabled === false && (
        <p className="text-xs text-red-600">
          Connect payouts to publish paid events. You can save this as a draft now —{" "}
          <Link href="/dashboard/payments" className="underline">
            connect payouts
          </Link>
          .
        </p>
      )}
    </div>
  );
}
