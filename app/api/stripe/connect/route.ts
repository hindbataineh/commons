import { NextRequest, NextResponse } from "next/server";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import { stripe } from "@/lib/stripe";
import { siteUrl } from "@/lib/connect";

// Starts (or resumes) Stripe Connect onboarding for the signed-in host.
export async function POST(req: NextRequest) {
  try {
    const supabase = await createClient();
    const { data: { user }, error: userError } = await supabase.auth.getUser();
    if (userError || !user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const svc = createServiceClient();
    const { data: host } = await svc
      .from("hosts")
      .select("id, email, stripe_account_id")
      .eq("id", user.id)
      .single();
    if (!host) return NextResponse.json({ error: "Host not found" }, { status: 404 });

    let accountId = host.stripe_account_id;

    if (!accountId) {
      // Controller properties, never `type: "express"`: legacy Express makes the
      // platform liable for losses and bills Stripe fees to the platform.
      const account = await stripe.accounts.create({
        country: "AE",
        email: host.email,
        controller: {
          stripe_dashboard: { type: "express" },
          fees: { payer: "account" },
          losses: { payments: "stripe" },
          requirement_collection: "stripe",
        },
        capabilities: {
          card_payments: { requested: true },
          transfers: { requested: true },
        },
        metadata: { host_id: host.id },
      });

      console.log("[connect] account created", account.id, JSON.stringify(account.controller));

      if (account.controller?.fees?.payer !== "account") {
        console.error("[connect] unexpected fee payer", account.id, account.controller);
        return NextResponse.json(
          {
            error: `Stripe created account ${account.id} with fee payer "${account.controller?.fees?.payer}" instead of "account". Not continuing — contact support.`,
          },
          { status: 500 }
        );
      }

      const { error: saveError } = await svc
        .from("hosts")
        .update({ stripe_account_id: account.id })
        .eq("id", host.id);
      if (saveError) {
        console.error("[connect] failed to save account id", account.id, saveError);
        return NextResponse.json({ error: "Failed to save Stripe account" }, { status: 500 });
      }
      accountId = account.id;
    }

    const base = siteUrl(req);
    const link = await stripe.accountLinks.create({
      account: accountId,
      type: "account_onboarding",
      refresh_url: `${base}/dashboard/payments?connect=refresh`,
      return_url: `${base}/dashboard/payments?connect=return`,
    });

    return NextResponse.json({ url: link.url });
  } catch (err) {
    console.error("[connect] onboarding error:", err);
    const message = err instanceof Error ? err.message : "Internal server error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
