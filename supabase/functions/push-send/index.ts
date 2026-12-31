// ITREX Push-Versand: schickt eine Nachricht an alle angemeldeten Geraete.
// Aufruf per POST: { geber?: string, titel: string, text: string, url?: string }
import webpush from "npm:web-push@3.6.7";
import { createClient } from "jsr:@supabase/supabase-js@2";

const PUB = Deno.env.get("VAPID_PUBLIC_KEY") ?? "";
const PRIV = Deno.env.get("VAPID_PRIVATE_KEY") ?? "";
const SUBJ = Deno.env.get("VAPID_SUBJECT") ?? "mailto:info@it-rex.de";
if (PUB && PRIV) webpush.setVapidDetails(SUBJ, PUB, PRIV);

const sb = createClient(
  Deno.env.get("SUPABASE_URL") ?? "",
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
  { db: { schema: "itrex" } },
);

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("nur POST", { status: 405 });
  if (!PUB || !PRIV) return Response.json({ fehler: "VAPID-Schluessel fehlen" }, { status: 500 });

  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch (_) { /* leer */ }
  const geber = typeof body.geber === "string" && body.geber ? body.geber : null;
  const titel = typeof body.titel === "string" && body.titel ? body.titel : "ITREX Signal";
  const text = typeof body.text === "string" ? body.text : "";
  const url = typeof body.url === "string" && body.url ? body.url : "/itrex-dashboard/v2/";

  const { data: subs, error } = await sb
    .from("push_subs")
    .select("id,endpoint,p256dh,auth,geber")
    .eq("aktiv", true);
  if (error) return Response.json({ fehler: error.message }, { status: 500 });

  const payload = JSON.stringify({ title: titel, body: text, url });
  let gesendet = 0, weg = 0;
  const fehler: string[] = [];

  for (const s of subs ?? []) {
    const liste = Array.isArray(s.geber) ? s.geber : [];
    if (geber && liste.length > 0 && !liste.includes(geber)) continue;
    try {
      await webpush.sendNotification(
        { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
        payload,
        { TTL: 3600, urgency: "high" },
      );
      gesendet++;
    } catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      if (code === 404 || code === 410) {
        await sb.from("push_subs").delete().eq("id", s.id);
        weg++;
      } else {
        fehler.push(String((e as Error).message ?? e).slice(0, 120));
      }
    }
  }
  return Response.json({ gesendet, entfernt: weg, fehler: fehler.slice(0, 5) });
});
