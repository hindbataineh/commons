import { NextRequest, NextResponse } from "next/server";
import type Stripe from "stripe";
import { createServiceClient } from "@/lib/supabase/server";
import { stripe } from "@/lib/stripe";
import { siteUrl } from "@/lib/connect";
import { ticketBreakdown } from "@/lib/fees";
import { confirmPaidBooking } from "@/lib/bookings";

function isMissing(err: unknown) {
  return typeof err === "object" && err !== null && (err as { code?: string }).code === "resource_missing";
}

/**
 * Retrieve a booking's Checkout Session from Stripe. Sessions live on the host's
 * connected account; ones created before Stripe Connect live on the platform.
 * Returns null if Stripe has no such session. Other Stripe errors are thrown.
 */
async function findSession(id: string, connectedAccount: string) {
  try {
    const session = await stripe.checkout.sessions.retrieve(id, {}, { stripeAccount: connectedAccount });
    return { session, account: connectedAccount as string | undefined };
  } catch (err) {
    if (!isMissing(err)) throw err;
  }
  try {
    const session = await stripe.checkout.sessions.retrieve(id);
    return { session, account: undefined };
  } catch (err) {
    if (!isMissing(err)) throw err;
  }
  return null;
}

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

    const origin = siteUrl(req);
    const confirmedUrl = (name: string, email: string, ref: string) =>
      `${origin}/${community.slug}/${event.slug}/confirmed?name=${encodeURIComponent(name)}&email=${encodeURIComponent(email)}&ref=${ref}`;

    // Commons' fee is always on the base ticket price. If the host passes on
    // processing fees, the member pays an estimated gross-up on top.
    const fees = ticketBreakdown(event.price, community.platform_fee_bps, event.pass_processing_fee);

    // (event_id, member_email) is unique, so look at whatever row this member already has.
    const { data: existingBooking } = await supabase
      .from("bookings")
      .select("id, status, stripe_checkout_session_id, booking_ref")
      .eq("event_id", event_id)
      .eq("member_email", member_email)
      .maybeSingle();

    if (existingBooking?.status === "confirmed") {
      return NextResponse.json({ error: "You've already booked this event" }, { status: 400 });
    }

    // Unpaid pending booking from an earlier attempt: ask Stripe what happened to
    // its session rather than relying on the checkout.session.expired webhook.
    if (existingBooking?.status === "pending" && existingBooking.stripe_checkout_session_id) {
      const found = await findSession(existingBooking.stripe_checkout_session_id, host.stripe_account_id);
      const previous = found?.session;

      if (previous?.status === "complete") {
        if (previous.payment_status === "unpaid") {
          return NextResponse.json(
            { error: "Your payment is still processing. We'll email you as soon as it's confirmed." },
            { status: 409 }
          );
        }
        // Paid, but our webhook hasn't landed yet. Confirm now; the webhook will
        // then find the booking confirmed and do nothing (no second email).
        const result = await confirmPaidBooking(previous, found?.account);
        if (result === "error") {
          return NextResponse.json({ error: "Internal server error" }, { status: 500 });
        }
        const meta = previous.metadata ?? {};
        return NextResponse.json({
          url: confirmedUrl(
            meta.member_name || member_name,
            meta.member_email || member_email,
            meta.booking_ref || existingBooking.booking_ref || ""
          ),
        });
      }

      if (previous?.status === "open") {
        // Send them back to the same Checkout, unless it's stale: created before
        // Stripe Connect (platform account) or the price has changed since.
        if (found?.account && previous.amount_total === fees.total && previous.url) {
          return NextResponse.json({ url: previous.url });
        }
        await stripe.checkout.sessions
          .expire(previous.id, {}, found?.account ? { stripeAccount: found.account } : undefined)
          .catch((err) => console.error("Failed to expire stale session:", previous.id, err));
      }

      // Expired (or gone): fall through and reuse this row with a new session.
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

    const bookingRef = existingBooking?.booking_ref || "CM" + Date.now().toString(36).toUpperCase().slice(-6);
    const currency = event.currency.toLowerCase();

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
        success_url: confirmedUrl(member_name, member_email, bookingRef),
        cancel_url: `${origin}/${community.slug}/${event.slug}`,
      },
      { stripeAccount: host.stripe_account_id }
    );

    // Hold the spot with a pending booking; the webhook promotes it to confirmed.
    // Reuse the member's existing row if they have one (the (event_id,
    // member_email) constraint allows only one row per member).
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
      let update = supabase.from("bookings").update(pendingFields).eq("id", existingBooking.id);
      if (existingBooking.status === "pending") {
        // Only swap in the new session if nobody else has since the row was read.
        const previousId = existingBooking.stripe_checkout_session_id;
        update = update.eq("status", "pending");
        update = previousId
          ? update.eq("stripe_checkout_session_id", previousId)
          : update.is("stripe_checkout_session_id", null);
      } else {
        update = update.in("status", ["cancelled", "waitlisted"]);
      }
      const { data: updated, error } = await update.select("id");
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
      return NextResponse.json(
        { error: "Checkout is already in progress for this email. Please try again in a moment." },
        { status: 409 }
      );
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
