import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/server";

export async function POST(req: NextRequest) {
  try {
    const supabase = await createClient();
    const { data: { user }, error: userError } = await supabase.auth.getUser();
    if (userError || !user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const svc = createServiceClient();
    const { data: community } = await svc
      .from("communities")
      .select("id")
      .eq("host_id", user.id)
      .single();
    if (!community) return NextResponse.json({ error: "Community not found" }, { status: 404 });

    const body = await req.json();
    const { eventId, name, date, time, location, locationUrl, description, capacity, priceAed, passProcessingFee, publish } = body;

    if (!eventId) {
      return NextResponse.json({ error: "Missing required fields" }, { status: 400 });
    }

    const { data: existing } = await svc
      .from("events")
      .select("status, price")
      .eq("id", eventId)
      .eq("community_id", community.id)
      .single();
    if (!existing) return NextResponse.json({ error: "Event not found" }, { status: 404 });

    const { data: host } = await svc
      .from("hosts")
      .select("stripe_charges_enabled")
      .eq("id", user.id)
      .single();
    const canTakePayments = !!host?.stripe_charges_enabled;

    // Publish a draft event
    if (publish === true) {
      if (existing.status !== "draft") {
        return NextResponse.json({ error: "Only draft events can be published" }, { status: 400 });
      }
      if (existing.price > 0 && !canTakePayments) {
        return NextResponse.json({ error: "Connect payouts to publish paid events" }, { status: 400 });
      }
      const { error } = await svc.from("events").update({ status: "active" }).eq("id", eventId);
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      return NextResponse.json({ success: true, status: "active" });
    }

    if (!name || !date || !time || !location) {
      return NextResponse.json({ error: "Missing required fields" }, { status: 400 });
    }

    const priceFils = Math.round(Math.max(0, parseFloat(priceAed || "0")) * 100);

    // A live event that becomes paid goes back to draft until payouts are connected.
    const needsPayouts = priceFils > 0 && !canTakePayments;
    const status = existing.status === "active" && needsPayouts ? "draft" : existing.status;

    const { error: updateError } = await svc
      .from("events")
      .update({
        name,
        event_date: date,
        event_time: time,
        location,
        location_url: locationUrl || null,
        description: description || null,
        capacity: parseInt(capacity, 10) || 20,
        price: priceFils,
        pass_processing_fee: priceFils > 0 && passProcessingFee === true,
        status,
      })
      .eq("id", eventId)
      .eq("community_id", community.id);

    if (updateError) {
      console.error("Event update error:", updateError);
      return NextResponse.json({ error: updateError.message }, { status: 500 });
    }

    return NextResponse.json({
      success: true,
      status,
      ...(needsPayouts && { notice: "Connect payouts to publish paid events" }),
    });
  } catch (err) {
    console.error("update-event error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
