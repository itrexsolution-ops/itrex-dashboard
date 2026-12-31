// ITREX Signalkarte per Telegram + "Jetzt umsetzen" (nur Demo).
// Zwei Wege:
//   1) Datenbank-Webhook auf itrex.signals (INSERT) -> Koerper {type,table,record}
//   2) Klick auf den Knopf -> {callback_query: {...}} (kommt ueber die Weiterleitungs-Funktion)
// Schutz: Kopfzeile x-webhook-secret. Klicks nur vom Besitzer (Telegram-ID unten).
import { createClient } from "jsr:@supabase/supabase-js@2";
import satori from "https://esm.sh/satori@0.10.13";
import { Resvg, initWasm } from "https://esm.sh/@resvg/resvg-wasm@2.6.2";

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


// ---- Signalkarte als Bild (MJV-Look: Navy-Verlauf, hellblaue Schrift, gruene Kaestchen, Gold) ----
let FONT: ArrayBuffer | null = null;
let WASM_OK = false;
async function schrift(): Promise<ArrayBuffer> {
  if (FONT) return FONT;
  const r = await fetch("https://cdn.jsdelivr.net/npm/@fontsource/inter@5.0.20/files/inter-latin-700-normal.woff");
  FONT = await r.arrayBuffer();
  return FONT;
}
async function wasm() {
  if (WASM_OK) return;
  const r = await fetch("https://esm.sh/@resvg/resvg-wasm@2.6.2/index_bg.wasm");
  await initWasm(await r.arrayBuffer());
  WASM_OK = true;
}
type Node = { type: string; props: Record<string, unknown> };
const el = (type: string, style: Record<string, unknown>, children?: unknown): Node =>
  ({ type, props: children === undefined ? { style } : { style, children } });

function kachel(label: string, wert: string, art: "entry" | "stop" | "goal" | "plain", breite = 0): Node {
  const farbe = art === "stop" ? "#fca5a5" : art === "goal" ? "#4ade80" : "#8fb0d6";
  const rand = art === "stop" ? "rgba(226,120,130,.60)" : art === "goal" ? "rgba(74,214,140,.55)" : art === "entry" ? "#3f7cbf" : "#3a5f92";
  const bg = art === "stop" ? "linear-gradient(180deg,rgba(74,32,40,.85),rgba(46,20,28,.85))" :
             art === "goal" ? "linear-gradient(180deg,rgba(12,64,48,.80),rgba(8,40,32,.80))" :
             "linear-gradient(180deg,rgba(32,54,84,.92),rgba(22,40,66,.92))";
  return el("div", {
    display: "flex", flexDirection: "column", justifyContent: "center",
    border: `1px solid ${rand}`, borderRadius: 16, background: bg, padding: "12px 16px",
    ...(breite ? { width: `${breite}px` } : {}),
  }, [
    el("div", { fontSize: 18, letterSpacing: 2, color: farbe, fontWeight: 700 }, label),
    el("div", { fontSize: 34, color: "#ffffff", fontWeight: 700, marginTop: 4 }, wert),
  ]);
}

async function karteBild(r: Record<string, unknown>): Promise<Uint8Array> {
  const grp = String(r.group_name ?? "Signal");
  const side = String(r.side ?? "").toUpperCase();
  const lang = side === "BUY";
  const richtung = side === "BUY" ? "LONG" : side === "SELL" ? "SHORT" : "OFFEN";
  const lo = n2(r.entry_lo), hi = n2(r.entry_hi);
  const einstieg = lo && hi && lo !== hi ? `${lo} - ${hi}` : (lo || hi || "nicht gemeldet");
  const sl = n2(r.sl) || "nicht gemeldet";
  const tps = tpListe(r.tps).slice(0, 6);
  const zeilen: Node[] = [];
  for (let i = 0; i < tps.length; i += 3) {
    zeilen.push(el("div", { display: "flex", gap: 10, marginTop: 10 },
      tps.slice(i, i + 3).map((t, k) => kachel(`TP${i + k + 1}`, n2(t), "goal", 280))));
  }
  const panel = el("div", {
    display: "flex", flexDirection: "column", width: "896px",
    background: "radial-gradient(120% 90% at 50% -10%,rgba(88,158,232,.55),rgba(88,158,232,0) 62%)," +
                "radial-gradient(80% 70% at 100% 0%,rgba(32,150,140,.35),rgba(32,150,140,0) 55%)," +
                "linear-gradient(165deg,#1c4680 0%,#173d70 42%,#0f284c 100%)",
    padding: "30px", borderRadius: "30px",
  }, [
    el("div", { display: "flex", alignItems: "center", justifyContent: "space-between" }, [
      el("div", { display: "flex", alignItems: "center", gap: 12 }, [
        el("div", {
          display: "flex", alignItems: "flex-end", justifyContent: "center", gap: 4, width: 44, height: 44,
          border: "3px solid #ffcb5c", borderRadius: 10, paddingBottom: 8,
        }, [
          el("div", { display: "flex", width: 7, height: 12, background: "#ffcb5c", borderRadius: 2 }),
          el("div", { display: "flex", width: 7, height: 20, background: "#ffcb5c", borderRadius: 2 }),
        ]),
        el("div", { fontSize: 26, letterSpacing: 3, color: "#ffcb5c", fontWeight: 700 }, "ITREX · SIGNAL"),
      ]),
      el("div", {
        display: "flex", alignItems: "center", gap: 8, border: "1px solid rgba(74,222,128,.55)",
        borderRadius: 999, padding: "8px 18px", color: "#4ade80", fontSize: 20, letterSpacing: 2, background: "rgba(34,197,94,.12)",
      }, [
        el("div", { display: "flex", width: 10, height: 10, borderRadius: 999, background: "#4ade80", marginRight: 10 }),
        el("div", { display: "flex", color: "#4ade80", fontSize: 20, letterSpacing: 2 }, "NEUES SIGNAL"),
      ]),
    ]),
    el("div", { display: "flex", alignItems: "center", gap: 16, marginTop: 18 }, [
      el("div", { fontSize: 96, color: "#6cb8ff", fontWeight: 700, letterSpacing: -2 }, "XAUUSD"),
      el("div", {
        display: "flex", border: `1px solid ${lang ? "rgba(74,222,128,.6)" : "rgba(248,113,113,.6)"}`,
        borderRadius: 14, padding: "8px 18px", fontSize: 30, fontWeight: 700,
        color: lang ? "#4ade80" : "#fca5a5", background: lang ? "rgba(34,197,94,.16)" : "rgba(239,68,68,.16)",
      }, richtung),
    ]),
    el("div", { fontSize: 22, color: "#93a7c4", marginTop: 6 }, `${grp} · ${uhr(Number(r.ts ?? Date.now() / 1000))}`),
    el("div", { display: "flex", gap: 10, marginTop: 18 }, [
      kachel("EINSTIEG", einstieg, "entry", 425),
      kachel("STOP-LOSS", sl, "stop", 425),
    ]),
    ...zeilen,
    el("div", {
      display: "flex", alignItems: "center", justifyContent: "center", marginTop: 18,
      background: "linear-gradient(180deg,#ffe0a0 0%,#f9c163 42%,#eda23a 74%,#d98c1f 100%)",
      borderRadius: 999, padding: "18px 0", fontSize: 32, color: "#2a1f05", fontWeight: 700,
    }, "Jetzt umsetzen (Demo)"),
  ]);
  const vnode = el("div", {
    display: "flex", width: "920px", background: "#ffffff", padding: "18px", borderRadius: "44px",
  }, [panel]);
  const svg = await satori(vnode as never, {
    width: 920, fonts: [{ name: "Inter", data: await schrift(), weight: 700, style: "normal" }],
  } as never);
  await wasm();
  return new Resvg(svg, { fitTo: { mode: "width", value: 920 } }).render().asPng();
}

function b64(u: Uint8Array): string {
  let s = "";
  for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode(...u.subarray(i, i + 8192));
  return btoa(s);
}

async function foto(chatId: number | string, png: Uint8Array, text: string, kb: unknown[][]) {
  const form = new FormData();
  form.append("chat_id", String(chatId));
  form.append("photo", new Blob([png], { type: "image/png" }), "signal.png");
  form.append("caption", text.slice(0, 1000));
  form.append("parse_mode", "HTML");
  form.append("reply_markup", JSON.stringify({ inline_keyboard: kb }));
  const r = await fetch(`https://api.telegram.org/bot${TOKEN}/sendPhoto`, { method: "POST", body: form });
  return await r.json().catch(() => ({ ok: false }));
}

async function karte(r: Record<string, unknown>, trocken = false) {
  if (!r || !r.group_name) return new Response("ok");
  const grp = String(r.group_name);
  const key = schluessel(r);
  const kb: unknown[][] = [];
  if (istGold(grp)) {
    kb.push([
      { text: "0,10 Lot (Demo)", callback_data: `um:${key}:10`.slice(0, 64) },
      { text: "0,50 Lot (Demo)", callback_data: `um:${key}:50`.slice(0, 64) },
    ]);
  }
  kb.push([{ text: "📱 In der App öffnen (eigene Größe)", url: `${APP}?menu=${encodeURIComponent(grp)}&sec=readsig` }]);
  const fuss = istGold(grp)
    ? "Größe antippen, dann setzt der PC die <b>Demo</b>-Position. Andere Größe: in der App mit Regler. Live bleibt gesperrt."
    : "Für dieses Symbol gibt es keinen Ein-Tipp-Knopf. Bitte in der App ansehen.";
  if (trocken) {
    try {
      const png = await karteBild(r);
      return Response.json({ trocken: true, text: karteText(r, fuss), tasten: kb, bild: b64(png) });
    } catch (e) {
      return Response.json({ trocken: true, text: karteText(r, fuss), tasten: kb, bildfehler: String(e) });
    }
  }
  let res: Record<string, any> = { ok: false };
  let mitBild = false;
  try {
    const png = await karteBild(r);
    res = await foto(OWNER, png, karteText(r, fuss), kb);
    mitBild = !!res?.ok;
  } catch (_) { /* faellt unten auf Text zurueck */ }
  if (!mitBild) {
    res = await tg("sendMessage", {
      chat_id: OWNER,
      text: karteText(r, fuss),
      parse_mode: "HTML",
      reply_markup: { inline_keyboard: kb },
      disable_web_page_preview: true,
    });
  }
  return Response.json({ gesendet: !!res?.ok, bild: mitBild, message_id: res?.result?.message_id ?? null });
}

async function klick(cb: Record<string, any>) {
  const von = Number(cb?.from?.id ?? 0);
  const antwort = async (t: string) => {
    await tg("answerCallbackQuery", { callback_query_id: cb.id, text: t.slice(0, 190), show_alert: false });
  };
  if (von !== OWNER) { await antwort("Nicht erlaubt."); return new Response("ok"); }
  const data = String(cb?.data ?? "");
  if (!data.startsWith("um:")) { await antwort("Unbekannter Knopf."); return new Response("ok"); }
  const teile = data.slice(3).split(":");
  const key = teile[0];
  const lotW = Math.min(8, Math.max(0, Number(teile[1] || 0) / 100)) || 0;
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
      ...(lotW > 0 ? { lot: lotW } : {}),
      approved_by: "telegram-arment",
    },
    nonce,
  });
  if (insErr) { await antwort("Senden fehlgeschlagen: " + insErr.message); return new Response("ok"); }

  await antwort(lotW > 0 ? `Auftrag an den PC gesendet (Demo, ${lotW.toFixed(2)} Lot).` : "Auftrag an den PC gesendet (Demo).");
  const istBild = Array.isArray(cb?.message?.photo);
  await tg(istBild ? "editMessageCaption" : "editMessageText", {
    chat_id: chatId,
    message_id: msgId,
    parse_mode: "HTML",
    text: karteText(sig, `✅ <b>Demo-Auftrag gesendet</b> (${side}${lotW > 0 ? ", " + lotW.toFixed(2) + " Lot" : ""}, Ziel ${n2(tps[0])}). Der PC bestätigt im Programm.`),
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
