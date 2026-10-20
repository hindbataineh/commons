-- Stripe Connect + platform fee (pricing phase 1)

ALTER TABLE hosts ADD COLUMN IF NOT EXISTS stripe_charges_enabled boolean NOT NULL DEFAULT false;
ALTER TABLE hosts ADD COLUMN IF NOT EXISTS stripe_payouts_enabled boolean NOT NULL DEFAULT false;
ALTER TABLE hosts ADD COLUMN IF NOT EXISTS stripe_details_submitted boolean NOT NULL DEFAULT false;

-- Basis points: 500 = 5.00%. Per-community so founding hosts can be set to 0.
ALTER TABLE communities ADD COLUMN IF NOT EXISTS platform_fee_bps integer NOT NULL DEFAULT 500;

-- false = host absorbs Stripe processing fees
ALTER TABLE events ADD COLUMN IF NOT EXISTS pass_processing_fee boolean NOT NULL DEFAULT false;

-- All amounts in fils, same as amount_paid
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS stripe_checkout_session_id text;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS ticket_price integer NOT NULL DEFAULT 0;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS processing_fee_charged integer NOT NULL DEFAULT 0;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS platform_fee_amount integer NOT NULL DEFAULT 0;

CREATE UNIQUE INDEX IF NOT EXISTS bookings_stripe_checkout_session_id_key
  ON bookings (stripe_checkout_session_id)
  WHERE stripe_checkout_session_id IS NOT NULL;

-- Backfill: older pending bookings stored the Checkout Session id in stripe_payment_intent_id
UPDATE bookings
SET stripe_checkout_session_id = stripe_payment_intent_id,
    stripe_payment_intent_id = NULL
WHERE stripe_payment_intent_id LIKE 'cs\_%'
  AND stripe_checkout_session_id IS NULL;

-- Paid events from hosts without payouts are saved as 'draft'. Drop any CHECK
-- constraint on events.status that would reject it, and replace it.
DO $$
DECLARE c record;
BEGIN
  FOR c IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'public.events'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%status%'
  LOOP
    EXECUTE format('ALTER TABLE public.events DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;

ALTER TABLE events ADD CONSTRAINT events_status_check
  CHECK (status IN ('draft', 'active', 'cancelled', 'completed'));
