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
      // Accounts v2 with the full Stripe dashboard: Stripe collects fees from the
      // host and Stripe carries losses. Commons never pays Stripe fees.
      const account = await stripe.v2.core.accounts.create({
        contact_email: host.email,
        dashboard: "full",
        identity: { country: "AE" },
        defaults: {
          responsibilities: { fees_collector: "stripe", losses_collector: "stripe" },
        },
        configuration: {
          merchant: { capabilities: { card_payments: { requested: true } } },
          recipient: { capabilities: { stripe_balance: { stripe_transfers: { requested: true } } } },
        },
        include: ["defaults"],
        metadata: { host_id: host.id },
      });

      const responsibilities = account.defaults?.responsibilities;
      console.log("[connect] account created", account.id, account.dashboard, JSON.stringify(responsibilities));

      if (responsibilities?.fees_collector !== "stripe") {
        console.error("[connect] unexpected fees collector", account.id, responsibilities);
        return NextResponse.json(
          {
            error: `Stripe created account ${account.id} with fees collector "${responsibilities?.fees_collector}" instead of "stripe". Not continuing — contact support.`,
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
    const link = await stripe.v2.core.accountLinks.create({
      account: accountId,
      use_case: {
        type: "account_onboarding",
        account_onboarding: {
          configurations: ["merchant", "recipient"],
          refresh_url: `${base}/dashboard/payments?connect=refresh`,
          return_url: `${base}/dashboard/payments?connect=return`,
        },
      },
    });

    return NextResponse.json({ url: link.url });
  } catch (err) {
    console.error("[connect] onboarding error:", err);
    const message = err instanceof Error ? err.message : "Internal server error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
