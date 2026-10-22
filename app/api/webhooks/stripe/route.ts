import { NextRequest, NextResponse } from "next/server";
import { stripe } from "@/lib/stripe";
import { createServiceClient } from "@/lib/supabase/server";
import { sendBookingConfirmation } from "@/lib/resend";
import { syncHostFromAccount } from "@/lib/connect";
import { formatDate, formatTime } from "@/lib/utils";
import Stripe from "stripe";

// Receives both Stripe webhook endpoints:
//  - platform endpoint (STRIPE_WEBHOOK_SECRET): account.updated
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
      await syncHostFromAccount(event.data.object as Stripe.Account);
      return NextResponse.json({ received: true });
    default:
      return NextResponse.json({ received: true });
  }
}

function intMeta(value: string | undefined) {
  const n = parseInt(value ?? "", 10);
  return Number.isFinite(n) ? n : 0;
}

async function handleCheckoutCompleted(session: Stripe.Checkout.Session, account: string | undefined) {
  const meta = session.metadata ?? {};
  const { event_id, member_name, member_email, member_whatsapp, community_id, booking_ref } = meta;

  if (!event_id || !member_name || !member_email) {
    // Not one of our sessions (or malformed) — retrying won't help, so acknowledge it.
    console.error("[webhook] missing metadata on checkout session:", session.id, account);
    return NextResponse.json({ received: true });
  }

  if (session.payment_status !== "paid") {
    console.log("[webhook] session completed but not paid yet:", session.id, session.payment_status);
    return NextResponse.json({ received: true });
  }

  const supabase = createServiceClient();

  const paidFields = {
    status: "confirmed",
    payment_status: "paid",
    stripe_checkout_session_id: session.id,
    stripe_payment_intent_id: (session.payment_intent as string | null) ?? null,
    amount_paid: session.amount_total ?? 0,
    ticket_price: intMeta(meta.ticket_price),
    processing_fee_charged: intMeta(meta.processing_fee_charged),
    platform_fee_amount: intMeta(meta.platform_fee_amount),
  };

  // Find the pending booking checkout created. Fall back to this member's row
  // for the event — (event_id, member_email) is unique, so there's at most one.
  const { data: bySession } = await supabase
    .from("bookings")
    .select("id, status, stripe_checkout_session_id")
    .eq("stripe_checkout_session_id", session.id)
    .maybeSingle();

  let existing = bySession;
  if (!existing) {
    const { data: byMember } = await supabase
      .from("bookings")
      .select("id, status, stripe_checkout_session_id")
      .eq("event_id", event_id)
      .eq("member_email", member_email)
      .maybeSingle();
    existing = byMember;
  }

  if (existing?.status === "confirmed") {
    if (existing.stripe_checkout_session_id && existing.stripe_checkout_session_id !== session.id) {
      // Member already had a confirmed booking from a different payment.
      console.error("[webhook] DUPLICATE PAYMENT — refund needed", {
        session: session.id,
        payment_intent: session.payment_intent,
        account,
        booking: existing.id,
      });
    }
    // Already processed (Stripe redelivers events) — 200 so Stripe stops retrying.
    return NextResponse.json({ received: true });
  }

  let bookingSaved = false;

  if (existing) {
    // Only flip rows that aren't confirmed yet, so a concurrent retry can't double-send.
    const { data: updated, error: updateError } = await supabase
      .from("bookings")
      .update(paidFields)
      .eq("id", existing.id)
      .neq("status", "confirmed")
      .select("id");
    if (updateError) {
      console.error("[webhook] booking update error:", session.id, updateError);
      return NextResponse.json({ error: "Booking update failed" }, { status: 500 });
    }
    if (!updated || updated.length === 0) {
      return NextResponse.json({ received: true });
    }
    bookingSaved = true;
  } else {
    const { error: insertError } = await supabase.from("bookings").insert({
      event_id,
      member_name,
      member_email,
      member_whatsapp: member_whatsapp || null,
      booking_ref: booking_ref || null,
      ...paidFields,
    });
    if (insertError) {
      if (insertError.code === "23505") {
        // A concurrent delivery got there first — treat as already processed.
        console.warn("[webhook] booking already exists:", session.id, insertError.message);
        return NextResponse.json({ received: true });
      }
      console.error("[webhook] booking insert error:", session.id, insertError);
      return NextResponse.json({ error: "Booking insert failed" }, { status: 500 });
    }
    bookingSaved = true;
  }

  if (!bookingSaved) return NextResponse.json({ received: true });

  // Fetch event + community for the member record and email
  const [{ data: eventRow }, { data: community }] = await Promise.all([
    supabase.from("events").select("name, event_date, event_time, location").eq("id", event_id).single(),
    supabase.from("communities").select("name").eq("id", community_id).single(),
  ]);

  // Upsert member
  if (community_id) {
    const { data: existingMember } = await supabase
      .from("members")
      .select("id, total_bookings, total_spent")
      .eq("community_id", community_id)
      .eq("email", member_email)
      .maybeSingle();

    if (existingMember) {
      await supabase
        .from("members")
        .update({
          name: member_name,
          total_bookings: existingMember.total_bookings + 1,
          total_spent: existingMember.total_spent + (session.amount_total ?? 0),
          last_attended: eventRow?.event_date ?? null,
        })
        .eq("id", existingMember.id);
    } else {
      await supabase.from("members").insert({
        community_id,
        name: member_name,
        email: member_email,
        whatsapp: member_whatsapp || null,
        total_bookings: 1,
        total_spent: session.amount_total ?? 0,
        last_attended: eventRow?.event_date ?? null,
        status: "new",
      });
    }
  }

  if (!eventRow || !community) {
    console.error("[webhook] skipping email — missing data", {
      event_id,
      community_id,
      hasEvent: !!eventRow,
      hasCommunity: !!community,
    });
  } else {
    try {
      const emailResult = await sendBookingConfirmation({
        to: member_email,
        memberName: member_name,
        eventName: eventRow.name,
        eventDate: formatDate(eventRow.event_date),
        eventTime: formatTime(eventRow.event_time),
        eventLocation: eventRow.location,
        communityName: community.name,
        bookingRef: booking_ref || undefined,
      });
      console.log("[webhook] email result:", session.id, JSON.stringify(emailResult));
    } catch (emailError) {
      console.error("[webhook] email error:", session.id, emailError);
    }
  }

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
