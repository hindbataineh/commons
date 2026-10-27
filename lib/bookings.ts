import type Stripe from "stripe";
import { createServiceClient } from "@/lib/supabase/server";
import { sendBookingConfirmation } from "@/lib/resend";
import { formatDate, formatTime } from "@/lib/utils";

function intMeta(value: string | undefined) {
  const n = parseInt(value ?? "", 10);
  return Number.isFinite(n) ? n : 0;
}

export type ConfirmResult = "confirmed" | "already_confirmed" | "not_ours" | "error";

/**
 * Mark the booking for a paid Checkout Session as confirmed, then update the
 * member and send the confirmation email. Called by the webhook and by
 * /api/checkout (when a member retries after paying but before the webhook
 * lands). Only the call that actually flips the row to confirmed sends the
 * email, so it goes out exactly once whichever path gets there first.
 */
export async function confirmPaidBooking(
  session: Stripe.Checkout.Session,
  account: string | undefined
): Promise<ConfirmResult> {
  const meta = session.metadata ?? {};
  const { event_id, member_name, member_email, member_whatsapp, community_id, booking_ref } = meta;

  if (!event_id || !member_name || !member_email) {
    console.error("[confirm] missing metadata on checkout session:", session.id, account);
    return "not_ours";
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
      console.error("[confirm] DUPLICATE PAYMENT — refund needed", {
        session: session.id,
        payment_intent: session.payment_intent,
        account,
        booking: existing.id,
      });
    }
    return "already_confirmed";
  }

  if (existing) {
    // Only flip rows that aren't confirmed yet, so a concurrent caller can't double-send.
    const { data: updated, error: updateError } = await supabase
      .from("bookings")
      .update(paidFields)
      .eq("id", existing.id)
      .neq("status", "confirmed")
      .select("id");
    if (updateError) {
      console.error("[confirm] booking update error:", session.id, updateError);
      return "error";
    }
    if (!updated || updated.length === 0) return "already_confirmed";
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
        // A concurrent caller got there first — treat as already processed.
        console.warn("[confirm] booking already exists:", session.id, insertError.message);
        return "already_confirmed";
      }
      console.error("[confirm] booking insert error:", session.id, insertError);
      return "error";
    }
  }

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
    console.error("[confirm] skipping email — missing data", {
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
      console.log("[confirm] email result:", session.id, JSON.stringify(emailResult));
    } catch (emailError) {
      console.error("[confirm] email error:", session.id, emailError);
    }
  }

  return "confirmed";
}
