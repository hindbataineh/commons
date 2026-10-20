"use client";

import { useState } from "react";

type Status = "none" | "incomplete" | "pending" | "active";

export default function ConnectPanel({
  status,
  linkExpired,
}: {
  status: Status;
  linkExpired: boolean;
}) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  async function go(url: string, method: "GET" | "POST") {
    setLoading(true);
    setError("");
    try {
      const res = await fetch(url, { method });
      const json = await res.json();
      if (!res.ok || !json.url) throw new Error(json.error || "Something went wrong");
      window.location.href = json.url;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong");
      setLoading(false);
    }
  }

  if (status === "active" || status === "pending") {
    return (
      <div className="bg-white border border-[#D8D2C6] rounded-xl px-6 py-5 mb-8 flex items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <p className="font-semibold text-carbon">Payouts</p>
            {status === "active" ? (
              <span className="text-xs px-2 py-0.5 rounded-full font-medium text-sea-green bg-mint">Active</span>
            ) : (
              <span className="text-xs px-2 py-0.5 rounded-full font-medium text-stone bg-[#D8D2C6]/50">
                Pending verification
              </span>
            )}
          </div>
          <p className="text-[13px] text-stone">
            {status === "active"
              ? "Ticket money goes straight to your Stripe account. Exact payouts and card fees are in Stripe."
              : "Stripe is verifying your details. You can publish paid events once they've finished."}
          </p>
          {error && <p className="text-[13px] text-red-600 mt-2">{error}</p>}
        </div>
        <button
          onClick={() => go("/api/stripe/connect/dashboard", "GET")}
          disabled={loading}
          className="shrink-0 bg-carbon text-cream rounded-lg px-4 py-2.5 text-sm font-medium hover:bg-carbon/90 transition-colors disabled:opacity-50"
        >
          {loading ? "Opening…" : "View payouts"}
        </button>
      </div>
    );
  }

  return (
    <div className="bg-white border border-[#D8D2C6] rounded-xl px-6 py-6 mb-8">
      <p className="text-lg font-semibold text-carbon mb-1">Get paid — connect your bank</p>
      <p className="text-[14px] text-stone mb-4">
        {linkExpired
          ? "Your setup link expired. Pick up where you left off."
          : status === "incomplete"
          ? "You started connecting payouts but haven't finished. Pick up where you left off."
          : "Connect a bank account through Stripe so ticket money goes straight to you. You need this to publish paid events."}
      </p>
      {error && <p className="text-[13px] text-red-600 mb-3">{error}</p>}
      <button
        onClick={() => go("/api/stripe/connect", "POST")}
        disabled={loading}
        className="bg-terracotta text-white rounded-lg px-5 py-2.5 text-sm font-medium hover:bg-terracotta/90 transition-colors disabled:opacity-50"
      >
        {loading ? "Opening Stripe…" : status === "none" ? "Connect payouts" : "Continue setup"}
      </button>
    </div>
  );
}
