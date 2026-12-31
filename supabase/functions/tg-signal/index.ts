// ITREX Signalkarte per Telegram + "Jetzt umsetzen" (nur Demo).
// Zwei Wege:
//   1) Datenbank-Webhook auf itrex.signals (INSERT) -> Koerper {type,table,record}
//   2) Klick auf den Knopf -> {callback_query: {...}} (kommt ueber die Weiterleitungs-Funktion)
// Schutz: Kopfzeile x-webhook-secret. Klicks nur vom Besitzer (Telegram-ID unten).
import { createClient } from "jsr:@supabase/supabase-js@2";

const TOKEN = Deno.env.get("BOT_TOKEN") ?? "";
const SECRET = Deno.env.get("PUSH_SECRET") ?? "";
const OWNER = 475162922; // Arment privat
const APP = "https://itrexsolution-ops.github.io/itrex-dashboard/v2/";
const GOLD = (Deno.env.get("GOLD_GROUPS") ??
  "Gold VIP Signal TM,NOVA,Lane A,Lane B").split(",").map((s) => s.trim().toLowerCase());
const MAX_ALTER_SEC = 20 * 60; // Signale aelter als 20 Minuten loest der Knopf nicht mehr aus

const sb = createClient(
  Deno.env.get("SUPABASE_URL") ?? "",
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
  { db: { schema: "itrex" } },
);

async function tg(method: string, payload: unknown) {
  if (!TOKEN) return { ok: false };
  const r = await fetch(`https://api.telegram.org/bot${TOKEN}/${method}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
  });
  return await r.json().catch(() => ({ ok: false }));
}

function n2(v: unknown): string {
  const x = typeof v === "number" ? v : Number(v);
  if (!isFinite(x) || x === 0) return "";
  return x.toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function tpListe(v: unknown): number[] {
  if (Array.isArray(v)) return v.map(Number).filter((x) => isFinite(x) && x > 0);
  const s = String(v ?? "").trim();
  if (!s) return [];
  try {
    const j = JSON.parse(s);
    if (Array.isArray(j)) return j.map(Number).filter((x) => isFinite(x) && x > 0);
  } catch (_) { /* kein JSON */ }
  return (s.match(/-?\d+(?:[.,]\d+)?/g) ?? []).map((x) => Number(x.replace(",", ".")))
    .filter((x) => isFinite(x) && x > 0);
}

function uhr(ts: number): string {
  const d = new Date(Number(ts) * 1000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getDate())}.${p(d.getMonth() + 1)}. ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function istGold(group: string): boolean {
  const g = String(group ?? "").trim().toLowerCase();
  if (GOLD.includes(g)) return true;
  return /gold/.test(g); // Gruppen mit "Gold" im Namen handeln XAUUSD
}

function schluessel(rec: Record<string, unknown>): string {
  const rid = rec._rid ?? rec.id ?? "";
  if (rid !== "" && rid !== null) return String(rid);
  return `${rec.ts ?? 0}-${String(rec.msg_id ?? "").slice(-12)}`;
}

function karteText(r: Record<string, unknown>, zusatz = ""): string {
  const grp = String(r.group_name ?? "Signal");
  const side = String(r.side ?? "").toUpperCase();
  const richtung = side === "BUY" ? "BUY · Long" : side === "SELL" ? "SELL · Short" : (side || "Richtung offen");
  const lo = n2(r.entry_lo), hi = n2(r.entry_hi);
  const einstieg = lo && hi && lo !== hi ? `${lo} – ${hi}` : (lo || hi || "nicht gemeldet");
  const sl = n2(r.sl) || "nicht gemeldet";
  const tps = tpListe(r.tps);
  const ziele = tps.length ? tps.map((t, i) => `TP${i + 1} ${n2(t)}`).join("   ") : "keine Ziele gemeldet";
  const zeilen = [
    `⚡ <b>NEUES SIGNAL</b> · ${grp}`,
    ``,
    `<code>Richtung   ${richtung}</code>`,
    `<code>Einstieg   ${einstieg}</code>`,
    `<code>Stop-Loss  ${sl}</code>`,
    `<code>${ziele}</code>`,
    ``,
    `Signal von ${uhr(Number(r.ts ?? Date.now() / 1000))} · nur Ansicht, kein Nachweis einer Order.`,
  ];
  if (zusatz) zeilen.push(zusatz);
  return zeilen.join("\n");
}

async function karte(r: Record<string, unknown>, trocken = false) {
  if (!r || !r.group_name) return new Response("ok");
  const grp = String(r.group_name);
  const key = schluessel(r);
  const kb: unknown[][] = [];
  if (istGold(grp)) {
    kb.push([{ text: "⚡ Jetzt umsetzen (Demo)", callback_data: `um:${key}`.slice(0, 64) }]);
  }
  kb.push([{ text: "📱 In der App öffnen", url: `${APP}?menu=${encodeURIComponent(grp)}&sec=readsig` }]);
  const fuss = istGold(grp)
    ? "Ein Tipp setzt eine <b>Demo</b>-Position über den PC. Live bleibt gesperrt."
    : "Für dieses Symbol gibt es keinen Ein-Tipp-Knopf. Bitte in der App ansehen.";
  if (trocken) return Response.json({ trocken: true, text: karteText(r, fuss), tasten: kb });
  const res = await tg("sendMessage", {
    chat_id: OWNER,
    text: karteText(r, fuss),
    parse_mode: "HTML",
    reply_markup: { inline_keyboard: kb },
    disable_web_page_preview: true,
  });
  return Response.json({ gesendet: !!res?.ok, message_id: res?.result?.message_id ?? null });
}

async function klick(cb: Record<string, any>) {
  const von = Number(cb?.from?.id ?? 0);
  const antwort = async (t: string) => {
    await tg("answerCallbackQuery", { callback_query_id: cb.id, text: t.slice(0, 190), show_alert: false });
  };
  if (von !== OWNER) { await antwort("Nicht erlaubt."); return new Response("ok"); }
  const data = String(cb?.data ?? "");
  if (!data.startsWith("um:")) { await antwort("Unbekannter Knopf."); return new Response("ok"); }
  const key = data.slice(3);
  const chatId = cb?.message?.chat?.id ?? OWNER;
  const msgId = cb?.message?.message_id;

  // Signal nachschlagen (Knopf traegt nur die Kennung)
  const { data: rows, error } = await sb.from("signals").select("_rid,ts,group_name,side,entry_lo,entry_hi,sl,tps").eq("_rid", Number(key)).limit(1);
  if (error) { await antwort("Signal nicht ladbar: " + error.message); return new Response("ok"); }
  const sig = (rows ?? [])[0];
  if (!sig) { await antwort("Signal nicht gefunden."); return new Response("ok"); }

  const alter = Date.now() / 1000 - Number(sig.ts ?? 0);
  if (alter > MAX_ALTER_SEC) {
    await antwort("Signal ist älter als 20 Minuten. Bitte in der App prüfen.");
    return new Response("ok");
  }
  const tps = tpListe(sig.tps);
  const sl = Number(sig.sl);
  const side = String(sig.side ?? "").toUpperCase();
  if (!tps.length || !(sl > 0) || !["BUY", "SELL"].includes(side)) {
    await antwort("Signal unvollständig (Stop oder Ziel fehlt).");
    return new Response("ok");
  }

  const nonce = `tg-${key}`;
  const { data: schon } = await sb.from("agent_cmds").select("id,status,result").eq("nonce", nonce).limit(1);
  if ((schon ?? []).length) {
    await antwort("Für dieses Signal ist schon ein Auftrag unterwegs.");
    await tg("editMessageReplyMarkup", { chat_id: chatId, message_id: msgId, reply_markup: { inline_keyboard: [[{ text: "📱 In der App öffnen", url: `${APP}?menu=${encodeURIComponent(String(sig.group_name))}&sec=readsig` }]] } });
    return new Response("ok");
  }

  const { error: insErr } = await sb.from("agent_cmds").insert({
    ts: Math.floor(Date.now() / 1000),
    kind: "manual_open",
    params: {
      group: String(sig.group_name).slice(0, 40),
      side,
      sl,
      tp: tps[0],
      approved_by: "telegram-arment",
    },
    nonce,
  });
  if (insErr) { await antwort("Senden fehlgeschlagen: " + insErr.message); return new Response("ok"); }

  await antwort("Auftrag an den PC gesendet (Demo).");
  await tg("editMessageText", {
    chat_id: chatId,
    message_id: msgId,
    parse_mode: "HTML",
    text: karteText(sig, `✅ <b>Demo-Auftrag gesendet</b> (${side}, Ziel ${n2(tps[0])}). Der PC bestätigt im Programm.`),
    reply_markup: { inline_keyboard: [[{ text: "📱 In der App öffnen", url: `${APP}?menu=${encodeURIComponent(String(sig.group_name))}&sec=readsig` }]] },
    disable_web_page_preview: true,
  });
  return Response.json({ ok: true });
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("nur POST", { status: 405 });
  if (!SECRET || req.headers.get("x-webhook-secret") !== SECRET) return new Response("forbidden", { status: 403 });
  let body: Record<string, any> = {};
  try { body = await req.json(); } catch (_) { return new Response("ok"); }
  if (body?.callback_query) return await klick(body.callback_query);
  const rec = body?.record ?? body;
  return await karte(rec as Record<string, unknown>, body?.trocken === true);
});
