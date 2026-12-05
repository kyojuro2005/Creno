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
  AFN: 8.5, ALL: 6.5, AMD: 1.54, AOA: 0.66, ARS: 0.6, AUD: 390, AWG: 335, AZN: 353,
  BAM: 335, BBD: 300, BDT: 5, BGN: 335, BHD: 1590, BIF: 0.21, BMD: 600, BND: 448,
  BOB: 86, BRL: 103, BSD: 600, BTN: 7.1, BWP: 44, BYN: 183, BZD: 300,
  CAD: 435, CDF: 0.21, CHF: 685, CLP: 0.62, CNY: 83, COP: 0.14, CRC: 1.18, CUP: 25, CVE: 5.95, CZK: 26,
  DJF: 3.38, DKK: 88, DOP: 10, DZD: 4.5,
  EGP: 12.2, ERN: 40, ETB: 5, EUR: 655.957,
  FJD: 265,
  GBP: 765, GEL: 220, GHS: 40, GMD: 8.5, GNF: 0.071, GTQ: 77, GYD: 2.87,
  HKD: 77, HNL: 24, HTG: 4.55, HUF: 1.6,
  IDR: 0.038, ILS: 164, INR: 7.1, IQD: 0.46, IRR: 0.014, ISK: 4.3,
  JMD: 3.8, JOD: 846, JPY: 3.95,
  KES: 4.65, KGS: 6.9, KHR: 0.15, KMF: 1.33, KRW: 0.43, KWD: 1950, KZT: 1.2,
  LAK: 0.027, LBP: 0.0067, LKR: 2, LRD: 3.1, LSL: 33, LYD: 124,
  MAD: 60, MDL: 33.5, MGA: 0.13, MKD: 10.6, MMK: 0.29, MNT: 0.17, MOP: 75, MRU: 15.1, MUR: 13, MVR: 39, MWK: 0.35, MXN: 30, MYR: 135, MZN: 9.4,
  NAD: 33, NGN: 0.39, NIO: 16.3, NOK: 55, NPR: 4.4, NZD: 355,
  OMR: 1558,
  PAB: 600, PEN: 160, PGK: 151, PHP: 10.3, PKR: 2.15, PLN: 152, PYG: 0.078,
  QAR: 165,
  RON: 132, RSD: 5.6, RUB: 6, RWF: 0.44,
  SAR: 160, SBD: 71, SCR: 43, SDG: 1, SEK: 56, SGD: 448, SLE: 26.5, SOS: 1.05, SRD: 17, SSP: 0.2, STD: 26.8, SYP: 0.046, SZL: 33,
  THB: 17.5, TJS: 55, TMT: 171, TND: 193, TOP: 255, TRY: 17.4, TTD: 88, TWD: 18.5, TZS: 0.23,
  UAH: 14.5, UGX: 0.16, USD: 600, UYU: 14.3, UZS: 0.047,
  VES: 13, VND: 0.024, VUV: 5,
  WST: 215,
  XAF: 1, XCD: 222, XOF: 1, XPF: 5.5,
  YER: 2.4,
  ZAR: 33, ZMW: 22.5,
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
