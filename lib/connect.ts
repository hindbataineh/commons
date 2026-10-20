import type Stripe from "stripe";
import { createServiceClient } from "@/lib/supabase/server";

export function siteUrl(req?: Request): string {
  if (process.env.NEXT_PUBLIC_SITE_URL) return process.env.NEXT_PUBLIC_SITE_URL.replace(/\/$/, "");
  const origin = req?.headers.get("origin");
  if (origin) return origin;
  const host = req?.headers.get("x-forwarded-host") ?? req?.headers.get("host");
  if (host) return `${host.startsWith("localhost") ? "http" : "https"}://${host}`;
  throw new Error("NEXT_PUBLIC_SITE_URL is not set");
}

export function connectFlags(account: Stripe.Account) {
  return {
    stripe_charges_enabled: account.charges_enabled ?? false,
    stripe_payouts_enabled: account.payouts_enabled ?? false,
    stripe_details_submitted: account.details_submitted ?? false,
  };
}

/** Copy the connected account's status onto the host row with that account id. */
export async function syncHostFromAccount(account: Stripe.Account) {
  const svc = createServiceClient();
  const { error } = await svc
    .from("hosts")
    .update(connectFlags(account))
    .eq("stripe_account_id", account.id);
  if (error) console.error("[connect] host sync error:", account.id, error);
  return !error;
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
