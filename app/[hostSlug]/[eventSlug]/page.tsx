import { notFound } from "next/navigation";
import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/server";
import { formatDate, formatPrice, formatTime } from "@/lib/utils";
import BookingForm from "./BookingForm";

interface Props {
  params: Promise<{ hostSlug: string; eventSlug: string }>;
}

export default async function EventPage({ params }: Props) {
  const { hostSlug, eventSlug } = await params;
  const supabase = await createClient();

  const { data: community } = await supabase
    .from("communities")
    .select("id, name, location, slug")
    .eq("slug", hostSlug)
    .single();

  if (!community) notFound();

  const { data: event } = await supabase
    .from("events")
    .select("*")
    .eq("community_id", community.id)
    .eq("slug", eventSlug)
    .single();

  if (!event || event.status !== "active") notFound();

  const svc = createServiceClient();
  const { count: bookedCount } = await svc
    .from("bookings")
    .select("*", { count: "exact", head: true })
    .eq("event_id", event.id)
    .in("status", ["confirmed", "pending"]);

  const confirmedCount = bookedCount ?? 0;
  const spotsLeft = event.capacity - confirmedCount;
  const isFull = spotsLeft <= 0;
  const fillPercent = Math.min(100, Math.round((confirmedCount / event.capacity) * 100));

  const titleCase = (str: string) =>
    str.replace(/\w\S*/g, (txt) => txt.charAt(0).toUpperCase() + txt.slice(1).toLowerCase());

  return (
    <main className="min-h-screen bg-linen px-4 py-10 md:py-16">
      <div className="max-w-lg mx-auto">
        {/* Community name — links back to community page */}
        <Link href={`/${hostSlug}`} className="text-sm text-stone mb-6 inline-flex items-center gap-1 hover:text-sea-green hover:underline transition-colors">
          ← {titleCase(community.name)}
        </Link>

        {/* Event name */}
        <h1 className="font-semibold text-[34px] tracking-tight leading-tight text-carbon mb-6">
          {titleCase(event.name)}
        </h1>

        {/* Meta row */}
        <div className="flex flex-col gap-2 mb-6 text-sm text-stone">
          <div className="flex items-center gap-2">
            <svg className="w-4 h-4 shrink-0 text-sea-green" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M6.75 3v2.25M17.25 3v2.25M3 18.75V7.5a2.25 2.25 0 012.25-2.25h13.5A2.25 2.25 0 0121 7.5v11.25m-18 0A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75m-18 0v-7.5A2.25 2.25 0 015.25 9h13.5A2.25 2.25 0 0121 11.25v7.5" />
            </svg>
            <span>{formatDate(event.event_date)} at {formatTime(event.event_time)}</span>
          </div>
          <div className="flex items-center gap-2">
            <svg className="w-4 h-4 shrink-0 text-sea-green" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M15 10.5a3 3 0 11-6 0 3 3 0 016 0z" />
              <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 10.5c0 7.142-7.5 11.25-7.5 11.25S4.5 17.642 4.5 10.5a7.5 7.5 0 1115 0z" />
            </svg>
            {/* eslint-disable-next-line @typescript-eslint/no-explicit-any */}
            {(event as any).location_url ? (
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              <a href={(event as any).location_url} target="_blank" rel="noopener noreferrer" className="text-sea-green underline hover:opacity-80 transition-opacity">
                {event.location}
              </a>
            ) : (
              <span>{event.location}</span>
            )}
          </div>
        </div>

        {/* Price badge */}
        <div className="mb-6">
          {event.price === 0 ? (
            <span className="inline-block bg-gold text-carbon text-xs font-semibold px-3 py-1 rounded-full">
              FREE
            </span>
          ) : (
            <span className="inline-block bg-gold text-carbon text-sm font-semibold px-3 py-1.5 rounded-full">
              {formatPrice(event.price, event.currency)}
              {event.pass_processing_fee && " + processing fee"}
            </span>
          )}
        </div>

        {/* Description */}
        {event.description && (
          <p className="text-[15px] text-stone leading-relaxed mb-8">
            {event.description}
          </p>
        )}

        {/* Capacity bar — only shown when ≥70% full or sold out */}
        {(fillPercent >= 70 || isFull) && (
          <div className="mb-8">
            <div className="flex justify-between text-xs text-stone mb-2">
              <span>{confirmedCount} going</span>
              <span>{isFull ? "Full" : `${spotsLeft} spot${spotsLeft === 1 ? "" : "s"} left`}</span>
            </div>
            <div className="h-1.5 bg-[#D8D2C6] rounded-full overflow-hidden">
              <div
                className="h-full bg-carbon rounded-full transition-all"
                style={{ width: `${fillPercent}%` }}
              />
            </div>
          </div>
        )}

        {/* Booking form */}
        <div className="border-t border-[#D8D2C6] pt-8">
          <h2 className="text-[20px] font-semibold text-carbon mb-6">
            {isFull ? "Join the waitlist" : "Reserve your spot"}
          </h2>
          <BookingForm
            eventId={event.id}
            hostSlug={hostSlug}
            eventSlug={eventSlug}
            isFree={event.price === 0}
            isFull={isFull}
            priceLabel={
              event.price === 0
                ? undefined
                : `${formatPrice(event.price, event.currency)}${event.pass_processing_fee ? " + processing fee" : ""}`
            }
          />
          {isFull && event.price > 0 && (
            <p className="text-xs text-center text-stone mt-3">
              You won&rsquo;t be charged now. If a spot opens, we&rsquo;ll notify you by email before any payment is taken.
            </p>
          )}
        </div>

        {/* Powered by Commons */}
        <p className="text-[11px] text-stone text-center mt-12">Powered by Commons</p>
      </div>
    </main>
  );
}
