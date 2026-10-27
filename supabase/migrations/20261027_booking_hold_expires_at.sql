-- Pending paid bookings hold a spot until their Checkout Session expires.
-- Capacity counts confirmed bookings plus pending ones whose hold hasn't ended.

ALTER TABLE bookings ADD COLUMN IF NOT EXISTS hold_expires_at timestamptz;

-- Capacity checks filter by event, status and hold end.
CREATE INDEX IF NOT EXISTS bookings_event_status_hold_idx
  ON bookings (event_id, status, hold_expires_at);

-- Existing pending rows keep hold_expires_at = NULL, so they don't hold a spot.
-- Their Checkout Sessions were created more than 30 minutes before this runs.
