// ITREX Push-Versand: schickt eine Nachricht an alle angemeldeten Geraete.
// Zwei Aufrufwege:
//   1) Datenbank-Webhook auf itrex.signals (INSERT) -> Koerper {type,table,record}
//   2) direkter POST -> { geber?: string, titel: string, text: string, url?: string }
// Schutz: Kopfzeile x-webhook-secret muss zu PUSH_SECRET passen.
import webpush from "npm:web-push@3.6.7";
import { createClient } from "jsr:@supabase/supabase-js@2";

const PUB = Deno.env.get("VAPID_PUBLIC_KEY") ?? "";
const PRIV = Deno.env.get("VAPID_PRIVATE_KEY") ?? "";
const SUBJ = Deno.env.get("VAPID_SUBJECT") ?? "mailto:info@it-rex.de";
const SECRET = Deno.env.get("PUSH_SECRET") ?? "";
if (PUB && PRIV) webpush.setVapidDetails(SUBJ, PUB, PRIV);

const sb = createClient(
  Deno.env.get("SUPABASE_URL") ?? "",
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
  { db: { schema: "itrex" } },
);

function n2(v: unknown): string {
  const x = typeof v === "number" ? v : Number(v);
  if (!isFinite(x)) return "";
  return x.toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

type Msg = { geber: string | null; titel: string; text: string; url: string; tag: string };

function ausRecord(r: Record<string, unknown>): Msg {
  const geber = String(r.group_name ?? "Signal");
  const side = String(r.side ?? "").toUpperCase();
  const lo = n2(r.entry_lo), hi = n2(r.entry_hi), sl = n2(r.sl);
  const tps = Array.isArray(r.tps) ? (r.tps as unknown[]).map(n2).filter(Boolean) : [];
  const einstieg = lo && hi && lo !== hi ? `${lo} - ${hi}` : (lo || hi);
  const teile: string[] = [];
  if (einstieg) teile.push(`Einstieg ${einstieg}`);
  if (sl) teile.push(`SL ${sl}`);
  if (tps.length) teile.push(`TP ${tps.join(" / ")}`);
  return {
    geber,
    titel: `${geber}: ${side || "Signal"}`,
    text: teile.join(" · "),
    url: `./index.html?menu=${encodeURIComponent(geber)}&sec=readsig`,
    tag: "sig-" + geber,
  };
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("nur POST", { status: 405 });
  if (!SECRET || req.headers.get("x-webhook-secret") !== SECRET) {
    return new Response("forbidden", { status: 403 });
  }
  if (!PUB || !PRIV) return Response.json({ fehler: "VAPID-Schluessel fehlen" }, { status: 500 });

  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch (_) { /* leer */ }

  let msg: Msg;
  if (body && typeof body === "object" && body.record && typeof body.record === "object") {
    msg = ausRecord(body.record as Record<string, unknown>);
  } else {
    const geber = typeof body.geber === "string" && body.geber ? body.geber : null;
    msg = {
      geber,
      titel: typeof body.titel === "string" && body.titel ? body.titel : "ITREX Signal",
      text: typeof body.text === "string" ? body.text : "",
      url: typeof body.url === "string" && body.url ? body.url : "./index.html",
      tag: "itrex",
    };
  }

  const { data: subs, error } = await sb
    .from("push_subs")
    .select("id,endpoint,p256dh,auth,geber")
    .eq("aktiv", true);
  if (error) return Response.json({ fehler: error.message }, { status: 500 });

  const payload = JSON.stringify({ title: msg.titel, body: msg.text, url: msg.url, tag: msg.tag });
  let gesendet = 0, weg = 0, uebersprungen = 0;
  const fehler: string[] = [];

  for (const s of subs ?? []) {
    const liste = Array.isArray(s.geber) ? s.geber : [];
    if (msg.geber && liste.length > 0 && !liste.includes(msg.geber)) { uebersprungen++; continue; }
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
  return Response.json({ gesendet, entfernt: weg, uebersprungen, fehler: fehler.slice(0, 5) });
});
