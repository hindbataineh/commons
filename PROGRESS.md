# Commons — Build Progress

## Session 1 (complete)

### Public booking flow
- `/[hostSlug]` — community page listing all upcoming active events
- `/[hostSlug]/[eventSlug]` — public booking page (no auth required)
  - Capacity fill bar, price badge (AED or FREE)
  - Booking form for available events; waitlist form when full
- `/[hostSlug]/[eventSlug]/confirmed` — confirmation page with event summary

### API routes
- `POST /api/book` — handles free event bookings + waitlist; upserts member record; sends confirmation email
- `POST /api/checkout` — creates Stripe Checkout session for paid events
- `POST /api/webhooks/stripe` — handles `checkout.session.completed`; creates booking + member records; sends email

### Foundation
- Supabase schema: `hosts`, `communities`, `events`, `bookings`, `members`
- RLS policies on all tables
- Seed data: `john-runclub` with two events (paid + free)
- `lib/supabase/client.ts`, `lib/supabase/server.ts`, `lib/stripe.ts`, `lib/resend.ts`
- `lib/utils.ts` — `formatPrice`, `formatDate`, `formatShortDate`, `formatTime`
- `types/database.ts` — full typed Database generic (Supabase v2.105 compatible)
- Shared UI: `Button`, `Card`, `Input`
- Tailwind config with brand tokens; DM Sans + Cormorant Garamond from Google Fonts

---

## Session 2 (complete)

### Auth
- `middleware.ts` — protects `/dashboard` and `/onboarding`; redirects unauthenticated users to `/login`
- `/login` — magic link login page (charcoal background, terracotta button)
- `/auth/callback` — exchanges code for session; creates `hosts` row on first login (id = auth UUID); routes to `/onboarding` or `/dashboard` based on `onboarding_complete`

### Onboarding
- `/onboarding` — 3-step client-side flow with progress indicator
  - Step 1: Community name, type, location, description, Instagram; slug auto-generated with editable preview
  - Step 2: First event (name, date, time, location, price in AED → stored as fils, capacity, recurrence)
  - Step 3: Review summary + "Launch my community" — inserts community + event, sets `onboarding_complete = true`, redirects to `/dashboard`

### Dashboard layout
- `app/dashboard/layout.tsx` — server component; fetches host + community; renders sidebar + content
- `components/dashboard/Sidebar.tsx` — client component; `usePathname` for active state; charcoal fixed sidebar

### Dashboard pages (all server components where possible)
- `/dashboard` — overview: 4 stat cards, quiet-member alert banner, next 3 events with fill bars, booking link panel with copy button, recent members table
- `/dashboard/events` — all events (upcoming first, then past); booked/capacity, revenue, status per event; link to public booking page
- `/dashboard/events/new` — client form; inserts event via browser Supabase client; redirects to events list
- `/dashboard/members` — 4 stat cards; full members table with status tags (At risk / VIP / Regular / New) computed from raw data
- `/dashboard/payments` — 3 stat cards (revenue this month, total revenue, avg per booking); transaction table with payment status badges
- `/dashboard/alerts` — 3 alert sections: quiet members (14+ days inactive), waitlist demand per event, new members this month

### Data layer
- `lib/queries.ts` — all dashboard Supabase queries as named functions; no N+1 queries; stats computed in memory from batched fetches
  - `getCommunityForHost`, `getDashboardOverview`, `getAllEventsWithStats`, `getAllMembers`, `computeMemberPageStats`, `getMemberStatusTag`, `getPaymentsData`, `getAlertsData`

---

## Known issues / limitations

1. **Single community per host** — the schema supports multiple communities but the dashboard assumes one. Queries use `.single()` on communities. Multi-community support would need routing changes.

2. **Seed host can't log in** — the seed host row (`john@test.com`, id `a0000000-...`) has no corresponding Supabase Auth user. The public booking pages work, but `/dashboard` can't be accessed as this host. New hosts who sign up via magic link get their own row with id = auth UUID.

3. **No email confirmation on paid bookings in dev** — Resend calls fire from the webhook, which requires `stripe listen` with both `--forward-to` and `--forward-connect-to` (see README) running locally.

4. **No event editing** — events can be created but not edited or cancelled from the dashboard. The status field is in the DB but there's no UI to change it.

5. **Member status not persisted** — status tags (VIP, Regular, At risk, New) are computed in the UI from `total_bookings` and `last_attended`. The `status` column on the `members` table is never written by the dashboard.

6. **No pagination** — all queries fetch all rows. Will need pagination on members and transactions tables once volume grows.

---

## Session 3 — suggested scope

1. ~~**Stripe Connect onboarding**~~ — done, see Pricing phase 1 below
2. **Event editing + cancellation** — edit event details, cancel with optional member notification email
3. **Reminder emails** — cron job or Supabase Edge Function to send day-before reminders; flip `reminder_sent = true`
4. **Host public profile page** (`/[hostSlug]`) — currently shows events but has no host branding; add cover photo, bio, social links
5. **Booking management** — host can view booking list per event, cancel individual bookings, manually add bookings
6. **Multi-community** — if a host has more than one community, add a switcher in the sidebar

---

## Pricing phase 1 — Stripe Connect + platform fee (2026-10-20)

Model: free for hosts; Commons takes a platform fee on paid tickets (default 5%). Memberships / paid host plans are out of scope.

### Database (`supabase/migrations/20261020_connect_and_fees.sql`)
- `hosts.stripe_charges_enabled / stripe_payouts_enabled / stripe_details_submitted`
- `communities.platform_fee_bps` (default 500; set to 0 for founding hosts)
- `events.pass_processing_fee` (false = host absorbs card fees)
- `bookings.stripe_checkout_session_id` (unique when set), `ticket_price`, `processing_fee_charged`, `platform_fee_amount`
- Backfills old pending rows that stored the session id in `stripe_payment_intent_id`
- Replaces any `events.status` check constraint with one that allows `draft`

### Fees (`lib/fees.ts`)
- `platformFee(price, bps)` — always on the base ticket price
- `grossUpForProcessing(price)` — Stripe UAE domestic rate 2.9% + AED 1 (checked 2026-10-20). International cards (+1%) and FX (+1%) aren't covered, so pass-on may slightly undercharge on foreign cards
- `npm test` runs `lib/fees.test.ts` (Node's built-in test runner)

### Connect onboarding
- `POST /api/stripe/connect` — creates an Accounts v2 connected account (full dashboard, `fees_collector: stripe`, `losses_collector: stripe`, merchant `card_payments` + recipient `stripe_transfers`); refuses to continue if Stripe returns any other fees collector; returns a v2 Account Link
- `GET /api/stripe/connect/dashboard` — sends the host to dashboard.stripe.com (login links are Express-only)
- Host status synced from the v2 account on every payments page load, and by thin events at `/api/webhooks/stripe/thin`
- `/dashboard/payments` — "Get paid" card → status (pending verification / active) + "View payouts"; syncs flags on `?connect=return`

### Paid events gated on payouts
- `/api/create-event` and `/api/update-event` save paid events as `draft` if the host can't take payments; `update-event` with `publish: true` publishes a draft
- Event page shows a Draft banner with "Connect payouts" or "Publish event"
- `/api/checkout` returns 400 "This host isn't accepting payments yet."

### Checkout + webhook
- Checkout Session is a direct charge (`{ stripeAccount }`) with `application_fee_amount`; processing fee shown as its own line item when passed on; sessions expire after 30 min
- Webhook accepts the platform and Connect signing secrets; updates the pending booking by session id instead of inserting a second row; idempotent; email only after the booking is saved; handles `checkout.session.expired` (releases the spot) and `account.updated`

### Host transparency
- Payments page: "Ticket sales (gross)", "Commons fees", per-row Member paid / Commons fee; exact net lives in the host's Stripe dashboard
- Event forms: "Who pays card processing fees?" toggle with live preview
- Public pages: "AED 100 + processing fee" when passed on

### Not verified yet
- Migration must be applied in Supabase before deploying this code
- End-to-end Stripe test-mode run (both fee settings) still to do
