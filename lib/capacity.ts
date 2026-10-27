import type { createServiceClient } from "@/lib/supabase/server";

type Client = ReturnType<typeof createServiceClient>;

/** How long a pending paid booking holds a spot (and its Checkout Session stays open). */
export const HOLD_MINUTES = 30;

/**
 * PostgREST filter for bookings that take a spot: confirmed, or pending with a
 * hold that hasn't ended. Pending rows with no hold_expires_at don't count.
 */
export function takesSpotFilter(now = new Date()) {
  return `status.eq.confirmed,and(status.eq.pending,hold_expires_at.gt."${now.toISOString()}")`;
}

/** Spots taken on an event. `excludeBookingId` leaves out the caller's own hold. */
export async function spotsTaken(
  supabase: Client,
  eventId: string,
  opts: { excludeBookingId?: string } = {}
): Promise<number> {
  let query = supabase
    .from("bookings")
    .select("id", { count: "exact", head: true })
    .eq("event_id", eventId)
    .or(takesSpotFilter());
  if (opts.excludeBookingId) query = query.neq("id", opts.excludeBookingId);
  const { count, error } = await query;
  if (error) throw error;
  return count ?? 0;
}
