import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

const PLAN_DAYS: Record<string, number> = {
  mensuel_10k: 30,
  trimestriel_25k: 90,
  annuel_80k: 365,
};

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const apiKey = Deno.env.get("SASPAY_API_KEY") || "";
    if (!apiKey) {
      return new Response(
        JSON.stringify({ success: false, error: "SASPAY_API_KEY manquante." }),
        { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const baseUrl = Deno.env.get("SASPAY_BASE_URL") ||
      (apiKey.startsWith("sk_test_") ? "https://sandbox-api.saspay.me/api/v1" : "https://api.saspay.me/api/v1");

    const url = new URL(req.url);
    const sessionId = url.searchParams.get("session_id") || "";
    const userId = url.searchParams.get("user_id") || "";
    const planCode = url.searchParams.get("plan") || "";

    if (!sessionId) {
      return new Response(
        JSON.stringify({ success: false, error: "session_id manquant." }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const statusRes = await fetch(`${baseUrl}/checkout-sessions/${encodeURIComponent(sessionId)}/status/`, {
      headers: { "Authorization": `Bearer ${apiKey}` },
    });
    const statusDataRaw = await statusRes.json().catch(() => ({}));
    const statusData = statusDataRaw?.data || statusDataRaw;

    if (!statusRes.ok) {
      return new Response(
        JSON.stringify({ success: false, error: "Impossible de vérifier la session SasPay." }),
        { status: statusRes.status || 502, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const txId = statusData?.transaction_id || statusData?.transaction;
    if (!txId) {
      return new Response(
        JSON.stringify({ success: true, verified: false, status: statusData?.status || "PENDING" }),
        { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // Vérification officielle : GET /payments/{payment_id}/verify/ doit renvoyer SUCCESS
    const verifyRes = await fetch(`${baseUrl}/payments/${encodeURIComponent(txId)}/verify/`, {
      headers: { "Authorization": `Bearer ${apiKey}` },
    });
    const verifyDataRaw = await verifyRes.json().catch(() => ({}));
    const verifyData = verifyDataRaw?.data || verifyDataRaw;

    if (verifyRes.ok && verifyData?.status === "SUCCESS") {
      const days = PLAN_DAYS[planCode];
      if (userId && days) {
        const supabaseAdmin = createClient(
          Deno.env.get("SUPABASE_URL") || "",
          Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || ""
        );
        const now = new Date();
        const endsAt = new Date(now.getTime() + days * 24 * 3600 * 1000);
        await supabaseAdmin
          .from("profiles")
          .update({
            status: "actif",
            subscription_plan: planCode,
            subscription_status: "actif",
            subscription_started_at: now.toISOString(),
            subscription_ends_at: endsAt.toISOString(),
            updated_at: now.toISOString(),
          })
          .eq("id", userId);
      }

      return new Response(
        JSON.stringify({ success: true, verified: true, status: "SUCCESS", transactionId: txId }),
        { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    return new Response(
      JSON.stringify({
        success: true,
        verified: false,
        status: verifyData?.status || statusData?.status || "PENDING",
      }),
      { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  } catch (err) {
    return new Response(
      JSON.stringify({ success: false, error: err instanceof Error ? err.message : "Erreur interne." }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
});
