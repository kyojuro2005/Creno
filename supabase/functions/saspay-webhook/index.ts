import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const PLAN_DAYS: Record<string, number> = {
  mensuel_10k: 30,
  trimestriel_25k: 90,
  annuel_80k: 365,
};

function timingSafeEqualStr(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

serve(async (req) => {
  if (req.method !== "POST") {
    return new Response("Method Not Allowed", { status: 405 });
  }

  try {
    const rawBody = await req.text();
    const signatureHeader = (req.headers.get("x-webhook-signature") || "").toLowerCase();
    const timestampHeader = req.headers.get("x-webhook-timestamp") || "";
    const webhookSecret = Deno.env.get("SASPAY_WEBHOOK_SECRET") || "";
    const apiKey = Deno.env.get("SASPAY_API_KEY") || "";

    if (!webhookSecret || !signatureHeader || !timestampHeader) {
      return new Response(JSON.stringify({ error: "En-têtes ou secret webhook manquant." }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      });
    }

    const nowSec = Math.floor(Date.now() / 1000);
    const tsNum = Number(timestampHeader);
    if (isNaN(tsNum) || Math.abs(nowSec - tsNum) > 300) {
      return new Response(JSON.stringify({ error: "Horodatage expiré (> 300s)." }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      });
    }

    const enc = new TextEncoder();
    const key = await crypto.subtle.importKey(
      "raw",
      enc.encode(webhookSecret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"]
    );
    const sigBuf = await crypto.subtle.sign("HMAC", key, enc.encode(`${timestampHeader}.${rawBody}`));
    const expectedSig = Array.from(new Uint8Array(sigBuf))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");

    if (!timingSafeEqualStr(expectedSig, signatureHeader)) {
      return new Response(JSON.stringify({ error: "Signature webhook invalide." }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      });
    }

    const eventBody = JSON.parse(rawBody || "{}");
    if (eventBody.event === "transaction.success" && eventBody.data?.id && apiKey) {
      const txId = eventBody.data.id;
      const baseUrl = Deno.env.get("SASPAY_BASE_URL") ||
        (apiKey.startsWith("sk_test_") ? "https://sandbox-api.saspay.me/api/v1" : "https://api.saspay.me/api/v1");

      const verifyRes = await fetch(`${baseUrl}/payments/${encodeURIComponent(txId)}/verify/`, {
        headers: { "Authorization": `Bearer ${apiKey}` },
      });
      const verifyDataRaw = await verifyRes.json().catch(() => ({}));
      const verifyData = verifyDataRaw?.data || verifyDataRaw;

      if (verifyRes.ok && verifyData?.status === "SUCCESS") {
        const meta = eventBody.data?.metadata || verifyData?.metadata || {};
        const userId = meta.user_id;
        const planCode = meta.plan_code;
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
      }
    }

    return new Response(JSON.stringify({ received: true }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  } catch (err) {
    return new Response(JSON.stringify({ error: err instanceof Error ? err.message : "Erreur webhook." }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }
});
