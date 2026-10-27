import { stripe } from "@/lib/stripe";
import { createServiceClient } from "@/lib/supabase/server";

export function siteUrl(req?: Request): string {
  if (process.env.NEXT_PUBLIC_SITE_URL) return process.env.NEXT_PUBLIC_SITE_URL.replace(/\/$/, "");
  const origin = req?.headers.get("origin");
  if (origin) return origin;
  const host = req?.headers.get("x-forwarded-host") ?? req?.headers.get("host");
  if (host) return `${host.startsWith("localhost") ? "http" : "https"}://${host}`;
  throw new Error("NEXT_PUBLIC_SITE_URL is not set");
}

// Hosts are Accounts v2 connected accounts. Read them with these includes so
// the capability statuses and requirements are in the response.
const ACCOUNT_INCLUDE = ["configuration.merchant", "configuration.recipient", "requirements"] as const;

export type ConnectAccount = Awaited<ReturnType<typeof stripe.v2.core.accounts.retrieve>>;

export function retrieveConnectAccount(accountId: string) {
  return stripe.v2.core.accounts.retrieve(accountId, { include: [...ACCOUNT_INCLUDE] });
}

/**
 * Map a v2 account onto the host flags.
 *  - charges: merchant card_payments capability is active
 *  - payouts: stripe_balance.payouts is active (merchant, or recipient)
 *  - details submitted: nothing the host still has to provide now (no
 *    currently_due / past_due requirement awaiting the user). Stripe may
 *    still be verifying, which shows as "pending" in the dashboard.
 */
export function connectFlags(account: ConnectAccount) {
  const merchant = account.configuration?.merchant?.capabilities;
  const recipient = account.configuration?.recipient?.capabilities;
  const chargesEnabled = merchant?.card_payments?.status === "active";
  const payoutsEnabled =
    merchant?.stripe_balance?.payouts?.status === "active" ||
    recipient?.stripe_balance?.payouts?.status === "active";
  const outstanding = (account.requirements?.entries ?? []).some(
    (entry) =>
      entry.awaiting_action_from === "user" &&
      (entry.minimum_deadline.status === "currently_due" || entry.minimum_deadline.status === "past_due")
  );
  return {
    stripe_charges_enabled: chargesEnabled,
    stripe_payouts_enabled: payoutsEnabled,
    stripe_details_submitted: chargesEnabled || (!!account.requirements && !outstanding),
  };
}

/** Fetch the v2 account and copy its status onto the host row with that account id. */
export async function syncHostFromAccount(accountId: string) {
  const account = await retrieveConnectAccount(accountId);
  const flags = connectFlags(account);
  const svc = createServiceClient();
  const { error } = await svc.from("hosts").update(flags).eq("stripe_account_id", account.id);
  if (error) console.error("[connect] host sync error:", account.id, error);
  return flags;
}

/** Can this community's host take card payments right now? */
export async function hostCanAcceptPayments(communityId: string) {
  const svc = createServiceClient();
  const { data: community } = await svc
    .from("communities")
    .select("host_id")
    .eq("id", communityId)
    .single();
  if (!community) return false;
  const { data: host } = await svc
    .from("hosts")
    .select("stripe_account_id, stripe_charges_enabled")
    .eq("id", community.host_id)
    .single();
  return !!host?.stripe_account_id && !!host.stripe_charges_enabled;
}
