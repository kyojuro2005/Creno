import { serve } from "https://deno.land/std@0.168.0/http/server.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const BASE_XOF: Record<string, { xof: number; days: number; label: string }> = {
  mensuel_10k: { xof: 10000, days: 30, label: "Flexibilité Mensuelle" },
  trimestriel_25k: { xof: 25000, days: 90, label: "Formule Trimestrielle" },
  annuel_80k: { xof: 80000, days: 365, label: "Sérénité Annuelle" },
};

const XOF_PER_UNIT: Record<string, number> = {
  XOF: 1,
  XAF: 1,
  EUR: 655.957,
  USD: 600,
  GBP: 765,
  CAD: 435,
  GHS: 40,
  NGN: 0.39,
  GNF: 0.071,
};

function computeCeilingAmount(xofAmount: number, currency: string): string {
  const rate = XOF_PER_UNIT[currency] || 1;
  const converted = Math.ceil(xofAmount / rate);
  return `${converted}.00`;
}

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const apiKey = Deno.env.get("SASPAY_API_KEY") || "";
    if (!apiKey) {
      return new Response(
        JSON.stringify({ success: false, error: "SASPAY_API_KEY manquante dans les secrets Supabase." }),
        { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const baseUrl = Deno.env.get("SASPAY_BASE_URL") ||
      (apiKey.startsWith("sk_test_") ? "https://sandbox-api.saspay.me/api/v1" : "https://api.saspay.me/api/v1");

    const body = await req.json();
    const { userId, email, fullName, phone, planCode, currency, returnOrigin } = body || {};

    const planMeta = BASE_XOF[planCode];
    if (!userId || !email || !planMeta) {
      return new Response(
        JSON.stringify({ success: false, error: "Paramètres invalides (plan ou utilisateur manquant)." }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const upperCurr = String(currency || "XOF").toUpperCase();
    const chosenCurrency = XOF_PER_UNIT[upperCurr] ? upperCurr : "XOF";
    const decimalAmount = computeCeilingAmount(planMeta.xof, chosenCurrency);
    const originUrl = (returnOrigin || req.headers.get("origin") || "https://creno2-0.onrender.com").replace(/\/$/, "");

    const sessionPayload = {
      amount: decimalAmount,
      currency: chosenCurrency,
      description: `Abonnement Créno - ${planMeta.label}`,
      customer_email: email,
      customer_name: fullName || email.split("@")[0],
      customer_phone: phone || "",
      return_url: `${originUrl}/?saspay_return=1&plan=${encodeURIComponent(planCode)}`,
      metadata: {
        user_id: userId,
        plan_code: planCode,
      },
    };

    const sasRes = await fetch(`${baseUrl}/checkout-sessions/`, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(sessionPayload),
    });

    const sasData = await sasRes.json().catch(() => ({}));
    const payload = sasData?.data || sasData;
    const checkoutUrl = payload?.checkout_url || sasData?.checkout_url;
    const sessionId = payload?.id || sasData?.id;

    if (!sasRes.ok || !checkoutUrl) {
      return new Response(
        JSON.stringify({
          success: false,
          code: sasRes.status,
          error: sasData?.detail || sasData?.message || sasData?.error || payload?.message || JSON.stringify(sasData) || "Impossible de créer la session SasPay.",
        }),
        { status: sasRes.status || 502, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    return new Response(
      JSON.stringify({
        success: true,
        sessionId,
        checkoutUrl,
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
