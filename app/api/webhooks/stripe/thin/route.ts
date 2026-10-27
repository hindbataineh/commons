import { NextRequest, NextResponse } from "next/server";
import { stripe } from "@/lib/stripe";
import { syncHostFromAccount } from "@/lib/connect";

// Thin (v2) events for host accounts. Hosts are Accounts v2 connected accounts,
// whose v2 events come from "Your account" scope on their own event destination
// (STRIPE_THIN_WEBHOOK_SECRET). Thin events carry no account snapshot, so we
// re-read the account and sync the host flags.
export async function POST(req: NextRequest) {
  const body = await req.text();
  const sig = req.headers.get("stripe-signature");
  const secret = process.env.STRIPE_THIN_WEBHOOK_SECRET;

  let notification;
  try {
    if (!sig) throw new Error("Missing stripe-signature header");
    if (!secret) throw new Error("STRIPE_THIN_WEBHOOK_SECRET is not set");
    notification = stripe.parseEventNotification(body, sig, secret);
  } catch (err) {
    console.error("Thin webhook signature verification failed:", err);
    return NextResponse.json({ error: "Invalid signature" }, { status: 400 });
  }

  let accountId: string | undefined;
  switch (notification.type) {
    case "v2.core.account[requirements].updated":
    case "v2.core.account[configuration.merchant].capability_status_updated":
    case "v2.core.account[configuration.recipient].capability_status_updated":
      accountId = notification.related_object.id;
      break;
    case "v2.core.account_link.returned": {
      const event = await notification.fetchEvent();
      accountId = event.data.account_id;
      break;
    }
    default:
      return NextResponse.json({ received: true });
  }

  try {
    await syncHostFromAccount(accountId);
  } catch (err) {
    console.error("[thin webhook] account sync error:", notification.type, accountId, err);
    return NextResponse.json({ error: "Account sync failed" }, { status: 500 });
  }
  return NextResponse.json({ received: true });
}
