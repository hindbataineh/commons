import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/server";
import { sendBookingConfirmation } from "@/lib/resend";
import { formatDate, formatTime } from "@/lib/utils";

console.log("RESEND_API_KEY exists:", !!process.env.RESEND_API_KEY);

export async function POST(req: NextRequest) {
  console.log('[email] RESEND_API_KEY present:', !!process.env.RESEND_API_KEY);
  try {
    const body = await req.json();
    const { event_id, member_name, member_email, member_whatsapp, gender, birth_year } = body;

    if (!event_id || !member_name || !member_email || !member_whatsapp || !gender || !birth_year) {
      return NextResponse.json({ error: "Missing required fields" }, { status: 400 });
    }

    const whatsappDigits = String(member_whatsapp).replace(/\D/g, "");
    if (whatsappDigits.length < 7) {
      return NextResponse.json({ error: "Invalid WhatsApp number" }, { status: 400 });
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

    const { data: community, error: communityError } = await supabase
      .from("communities")
      .select("id, name, slug")
      .eq("id", event.community_id)
      .single();

    if (communityError || !community) {
      return NextResponse.json({ error: "Community not found" }, { status: 404 });
    }

    // (event_id, member_email) is unique, so look at whatever row this member already has.
    const { data: existingBooking } = await supabase
      .from("bookings")
      .select("id, status")
      .eq("event_id", event_id)
      .eq("member_email", member_email)
      .maybeSingle();

    if (existingBooking?.status === "waitlisted") {
      return NextResponse.json({ error: "You're already on the waitlist for this event" }, { status: 400 });
    }
    if (existingBooking && existingBooking.status !== "cancelled") {
      return NextResponse.json({ error: "You've already booked this event" }, { status: 400 });
    }

    const { count } = await supabase
      .from("bookings")
      .select("*", { count: "exact", head: true })
      .eq("event_id", event_id)
      .in("status", ["confirmed", "waitlisted"]);

    const confirmedCount = count ?? 0;
    const isFull = confirmedCount >= event.capacity;
    const bookingStatus = isFull ? "waitlisted" : "confirmed";

    const bookingRef = "CM" + Date.now().toString(36).toUpperCase().slice(-6);

    const bookingFields = {
      member_name,
      member_whatsapp: member_whatsapp || null,
      status: bookingStatus,
      payment_status: "free",
      amount_paid: 0,
      booking_ref: bookingRef,
      gender,
      birth_year,
    };

    // Rebooking after a cancellation reuses the member's row; otherwise insert.
    const { data: saved, error: bookingError } = existingBooking
      ? await supabase
          .from("bookings")
          .update(bookingFields)
          .eq("id", existingBooking.id)
          .eq("status", "cancelled")
          .select("id")
      : await supabase.from("bookings").insert({ event_id, member_email, ...bookingFields }).select("id");

    if (bookingError || !saved?.length) {
      if (!bookingError || bookingError.code === "23505") {
        // Double submit — the first request already created the booking.
        return NextResponse.json({ error: "You have already booked this event" }, { status: 400 });
      }
      console.error("Booking insert error:", bookingError);
      return NextResponse.json({ error: "Failed to create booking" }, { status: 500 });
    }

    await upsertMember({
      supabase,
      communityId: community.id,
      name: member_name,
      email: member_email,
      whatsapp: member_whatsapp || null,
      eventDate: event.event_date,
      amountSpent: 0,
      gender,
      birth_year,
    });

    if (bookingStatus === "confirmed") {
      try {
        console.log('[email] attempting to send to:', member_email);
        const emailResult = await sendBookingConfirmation({
          to: member_email,
          memberName: member_name,
          eventName: event.name,
          eventDate: formatDate(event.event_date),
          eventTime: formatTime(event.event_time),
          eventLocation: event.location,
          communityName: community.name,
          bookingRef,
        });
        console.log('[email] result:', JSON.stringify(emailResult));
      } catch (emailError) {
        console.error('[email] failed:', emailError);
      }
    }

    return NextResponse.json({ success: true, status: bookingStatus, ref: bookingRef });
  } catch (err) {
    console.error("Book route error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

async function upsertMember({
  supabase,
  communityId,
  name,
  email,
  whatsapp,
  eventDate,
  amountSpent,
  gender,
  birth_year,
}: {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any;
  communityId: string;
  name: string;
  email: string;
  whatsapp: string | null;
  eventDate: string;
  amountSpent: number;
  gender: string;
  birth_year: number;
}) {
  const today = new Date().toISOString().split("T")[0];
  const shouldUpdateAttended = eventDate <= today;

  const { data: existing } = await supabase
    .from("members")
    .select("id, total_bookings, total_spent")
    .eq("community_id", communityId)
    .eq("email", email)
    .single();

  if (existing) {
    await supabase
      .from("members")
      .update({
        name,
        whatsapp: whatsapp ?? undefined,
        total_bookings: existing.total_bookings + 1,
        total_spent: existing.total_spent + amountSpent,
        gender,
        birth_year,
        ...(shouldUpdateAttended && { last_attended: eventDate }),
      })
      .eq("id", existing.id);
  } else {
    await supabase.from("members").insert({
      community_id: communityId,
      name,
      email,
      whatsapp,
      total_bookings: 1,
      total_spent: amountSpent,
      last_attended: shouldUpdateAttended ? eventDate : null,
      status: "new",
      gender,
      birth_year,
    });
  }
}
