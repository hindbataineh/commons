import { redirect, notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/server";
import { getCommunityForHost } from "@/lib/queries";
import EventDetailClient from "./EventDetailClient";

interface Props {
  params: Promise<{ eventId: string }>;
}

export default async function EventAttendeesPage({ params }: Props) {
  const { eventId } = await params;

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const community = await getCommunityForHost(supabase, user.id);
  if (!community) redirect("/complete-profile");

  const svc = createServiceClient();

  const { data: event } = await svc
    .from("events")
    .select("id, name, event_date, event_time, location, location_url, slug, description, capacity, price, pass_processing_fee, status")
    .eq("id", eventId)
    .eq("community_id", community.id)
    .single();

  if (!event) notFound();

  const { data: host } = await svc
    .from("hosts")
    .select("stripe_charges_enabled")
    .eq("id", user.id)
    .single();

  const { data: bookings } = await svc
    .from("bookings")
    .select("id, booking_ref, member_name, member_email, member_whatsapp, status, created_at")
    .eq("event_id", eventId)
    .in("status", ["confirmed", "waitlisted"])
    .order("created_at", { ascending: true });

  return (
    <EventDetailClient
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      event={event as any}
      bookings={bookings ?? []}
      platformFeeBps={community.platform_fee_bps}
      chargesEnabled={host?.stripe_charges_enabled ?? false}
    />
  );
}
