import { NextResponse } from "next/server";
import { createClient, createServiceClient } from "@/lib/supabase/server";

// Reads the session cookie; never pre-render.
export const dynamic = "force-dynamic";

// Sends the host to their own Stripe dashboard (payouts, fees, net).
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

    // Hosts have full Stripe accounts: login links are Express-only, so send them
    // to their own Stripe dashboard (they sign in with their Stripe credentials).
    return NextResponse.json({ url: "https://dashboard.stripe.com/" });
  } catch (err) {
    console.error("[connect] login link error:", err);
    return NextResponse.json({ error: "Could not open Stripe dashboard" }, { status: 500 });
  }
}
