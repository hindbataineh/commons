import { NextRequest, NextResponse } from "next/server";
import type Stripe from "stripe";
import { createServiceClient } from "@/lib/supabase/server";
import { stripe } from "@/lib/stripe";
import { siteUrl } from "@/lib/connect";
import { ticketBreakdown } from "@/lib/fees";

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const { event_id, member_name, member_email, member_whatsapp } = body;

    if (!event_id || !member_name || !member_email) {
      return NextResponse.json({ error: "Missing required fields" }, { status: 400 });
    }

    const supabase = createServiceClient();

    const { data: event, error: eventError } = await supabase
      .from("events")
      .select("*")
      .eq("id", event_id)
      .single();

    if (eventError || !event) {
      return NextResponse.json({ error: "Event not found" }, { status: 404 });
    }
    if (event.status !== "active") {
      return NextResponse.json({ error: "Event is not active" }, { status: 400 });
    }
    if (event.price === 0) {
      return NextResponse.json({ error: "Use /api/book for free events" }, { status: 400 });
    }

    const { data: community, error: communityError } = await supabase
      .from("communities")
      .select("id, name, slug, host_id, platform_fee_bps")
      .eq("id", event.community_id)
      .single();

    if (communityError || !community) {
      return NextResponse.json({ error: "Community not found" }, { status: 404 });
    }

    const { data: host } = await supabase
      .from("hosts")
      .select("stripe_account_id, stripe_charges_enabled")
      .eq("id", community.host_id)
      .single();

    if (!host?.stripe_account_id || !host.stripe_charges_enabled) {
      return NextResponse.json({ error: "This host isn't accepting payments yet." }, { status: 400 });
    }

    // (event_id, member_email) is unique, so look at whatever row this member already has.
    const { data: existingBooking } = await supabase
      .from("bookings")
      .select("id, status")
      .eq("event_id", event_id)
      .eq("member_email", member_email)
      .maybeSingle();

    if (existingBooking && ["confirmed", "pending"].includes(existingBooking.status)) {
      return NextResponse.json({ error: "You've already booked this event" }, { status: 400 });
    }

    const { count } = await supabase
      .from("bookings")
      .select("*", { count: "exact", head: true })
      .eq("event_id", event_id)
      .eq("status", "confirmed");

    const confirmedCount = count ?? 0;
    if (confirmedCount >= event.capacity) {
      return NextResponse.json({ error: "Event is full" }, { status: 400 });
    }

    const bookingRef = "CM" + Date.now().toString(36).toUpperCase().slice(-6);

    const origin = siteUrl(req);
    const currency = event.currency.toLowerCase();

    // Commons' fee is always on the base ticket price. If the host passes on
    // processing fees, the member pays an estimated gross-up on top.
    const fees = ticketBreakdown(event.price, community.platform_fee_bps, event.pass_processing_fee);

    const lineItems: NonNullable<Stripe.Checkout.SessionCreateParams["line_items"]> = [
      {
        price_data: {
          currency,
          unit_amount: event.price,
          product_data: {
            name: event.name,
            description: `${community.name} — ${event.event_date}`,
          },
        },
        quantity: 1,
      },
    ];
    if (fees.processingFee > 0) {
      lineItems.push({
        price_data: {
          currency,
          unit_amount: fees.processingFee,
          product_data: { name: "Processing fee" },
        },
        quantity: 1,
      });
    }

    // Direct charge on the host's connected account: Stripe's processing fee is
    // debited from the host, and Commons receives application_fee_amount.
    const session = await stripe.checkout.sessions.create(
      {
        mode: "payment",
        payment_method_types: ["card"],
        customer_email: member_email,
        line_items: lineItems,
        payment_intent_data: { application_fee_amount: fees.platformFee },
        // Release the held spot if the member abandons checkout (min allowed is 30 min).
        expires_at: Math.floor(Date.now() / 1000) + 30 * 60,
        metadata: {
          event_id,
          member_name,
          member_email,
          member_whatsapp: member_whatsapp || "",
          community_id: community.id,
          host_slug: community.slug,
          event_slug: event.slug,
          booking_ref: bookingRef,
          ticket_price: String(fees.ticketPrice),
          processing_fee_charged: String(fees.processingFee),
          platform_fee_amount: String(fees.platformFee),
          platform_fee_bps: String(community.platform_fee_bps),
        },
        success_url: `${origin}/${community.slug}/${event.slug}/confirmed?name=${encodeURIComponent(member_name)}&email=${encodeURIComponent(member_email)}&ref=${bookingRef}`,
        cancel_url: `${origin}/${community.slug}/${event.slug}`,
      },
      { stripeAccount: host.stripe_account_id }
    );

    // Hold the spot with a pending booking; the webhook promotes it to confirmed.
    // Reuse the member's cancelled/waitlisted row if they have one (the
    // (event_id, member_email) constraint allows only one row per member).
    const pendingFields = {
      member_name,
      member_whatsapp: member_whatsapp || null,
      status: "pending",
      payment_status: "pending",
      stripe_checkout_session_id: session.id,
      stripe_payment_intent_id: null,
      amount_paid: 0,
      ticket_price: fees.ticketPrice,
      processing_fee_charged: fees.processingFee,
      platform_fee_amount: fees.platformFee,
      booking_ref: bookingRef,
    };

    let held = false;
    if (existingBooking) {
      const { data: updated, error } = await supabase
        .from("bookings")
        .update(pendingFields)
        .eq("id", existingBooking.id)
        .in("status", ["cancelled", "waitlisted"])
        .select("id");
      if (error) console.error("Pending booking reuse error:", error);
      held = !error && !!updated?.length;
    } else {
      const { error } = await supabase
        .from("bookings")
        .insert({ event_id, member_email, ...pendingFields });
      if (error && error.code !== "23505") console.error("Pending booking insert error:", error);
      held = !error;
    }

    if (!held) {
      // Lost a race with another checkout for this member, or the write failed.
      // Don't send them to pay for a booking we couldn't record.
      await stripe.checkout.sessions
        .expire(session.id, {}, { stripeAccount: host.stripe_account_id })
        .catch((err) => console.error("Failed to expire orphan session:", session.id, err));
      return NextResponse.json({ error: "You've already booked this event" }, { status: 400 });
    }

    return NextResponse.json({ url: session.url });
  } catch (err) {
    if (typeof err === "object" && err !== null && "code" in err && (err as { code: string }).code === "23505") {
      return NextResponse.json({ error: "You have already booked this event" }, { status: 400 });
    }
    console.error("Checkout route error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
