import { NextRequest, NextResponse } from "next/server";
import { stripe } from "@/lib/stripe";
import { createServiceClient } from "@/lib/supabase/server";
import { syncHostFromAccount } from "@/lib/connect";
import { confirmPaidBooking } from "@/lib/bookings";
import Stripe from "stripe";

// Receives both Stripe webhook endpoints:
//  - platform endpoint (STRIPE_WEBHOOK_SECRET)
//  - Connect endpoint (STRIPE_CONNECT_WEBHOOK_SECRET): events on connected accounts.
//    Checkout runs as a direct charge on the host's account, so
//    checkout.session.* arrive here with event.account set. Any Stripe API call
//    made for them must pass { stripeAccount: event.account }.
function verify(body: string, sig: string): Stripe.Event {
  const secrets = [process.env.STRIPE_WEBHOOK_SECRET, process.env.STRIPE_CONNECT_WEBHOOK_SECRET].filter(
    (s): s is string => !!s
  );
  let lastError: unknown;
  for (const secret of secrets) {
    try {
      return stripe.webhooks.constructEvent(body, sig, secret);
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError ?? new Error("No webhook secret configured");
}

export async function POST(req: NextRequest) {
  const body = await req.text();
  const sig = req.headers.get("stripe-signature");

  let event: Stripe.Event;
  try {
    if (!sig) throw new Error("Missing stripe-signature header");
    event = verify(body, sig);
  } catch (err) {
    console.error("Webhook signature verification failed:", err);
    return NextResponse.json({ error: "Invalid signature" }, { status: 400 });
  }

  switch (event.type) {
    case "checkout.session.completed":
      return handleCheckoutCompleted(event.data.object as Stripe.Checkout.Session, event.account);
    case "checkout.session.expired":
      return handleCheckoutExpired(event.data.object as Stripe.Checkout.Session);
    case "account.updated":
      // v2 host accounts still send v1 account.updated; the thin events at
      // /api/webhooks/stripe/thin are the main signal. Re-read via v2 either way.
      try {
        await syncHostFromAccount((event.data.object as Stripe.Account).id);
      } catch (err) {
        console.error("[webhook] account sync error:", err);
        return NextResponse.json({ error: "Account sync failed" }, { status: 500 });
      }
      return NextResponse.json({ received: true });
    default:
      return NextResponse.json({ received: true });
  }
}

async function handleCheckoutCompleted(session: Stripe.Checkout.Session, account: string | undefined) {
  if (session.payment_status !== "paid") {
    console.log("[webhook] session completed but not paid yet:", session.id, session.payment_status);
    return NextResponse.json({ received: true });
  }

  // Checkout may already have confirmed this booking (member retried after paying);
  // then this is a no-op and no second email goes out.
  const result = await confirmPaidBooking(session, account);
  if (result === "error") {
    return NextResponse.json({ error: "Booking update failed" }, { status: 500 });
  }
  // confirmed / already_confirmed / not_ours — 200 so Stripe stops retrying.
  return NextResponse.json({ received: true });
}

// Member abandoned checkout — release the held spot.
async function handleCheckoutExpired(session: Stripe.Checkout.Session) {
  const supabase = createServiceClient();
  const { error } = await supabase
    .from("bookings")
    .update({ status: "cancelled", payment_status: "expired" })
    .eq("stripe_checkout_session_id", session.id)
    .eq("status", "pending");
  if (error) {
    console.error("[webhook] expire booking error:", session.id, error);
    return NextResponse.json({ error: "Booking update failed" }, { status: 500 });
  }
  return NextResponse.json({ received: true });
}
