import { NextResponse } from "next/server";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import { stripe } from "@/lib/stripe";

// Reads the session cookie; never pre-render.
export const dynamic = "force-dynamic";

// One-time login link to the host's Stripe Express dashboard (payouts, fees, net).
export async function GET() {
  try {
    const supabase = await createClient();
    const { data: { user }, error: userError } = await supabase.auth.getUser();
    if (userError || !user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const svc = createServiceClient();
    const { data: host } = await svc
      .from("hosts")
      .select("stripe_account_id, stripe_details_submitted")
      .eq("id", user.id)
      .single();

    if (!host?.stripe_account_id || !host.stripe_details_submitted) {
      return NextResponse.json({ error: "Connect payouts first" }, { status: 400 });
    }

    const link = await stripe.accounts.createLoginLink(host.stripe_account_id);
    return NextResponse.json({ url: link.url });
  } catch (err) {
    console.error("[connect] login link error:", err);
    return NextResponse.json({ error: "Could not open Stripe dashboard" }, { status: 500 });
  }
}
