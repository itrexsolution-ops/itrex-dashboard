// ITREX Cloud-Forwarder v3: Telegram-Webhook -> 1:1-Kopie Quellgruppe -> Ziele
// + Verwalter-Verwaltung im Bot-Chat (nur freigegebene Verwalter-IDs)
// + Anmelde-Fragenfluss (konfigurierbar), Suche, Sammelfreigabe, Loeschfunktion.
// Laueft als Supabase Edge Function, unabhaengig vom PC. Handelsteil wird nicht beruehrt.
// Konfiguration: itrex.forward_cfg (id=1): aktiv, token, quellen, begruessung,
//   verwalter (jsonb [ids]), verwalter_state (jsonb), fragen (jsonb [{key,text,art}]).
// Empfaenger: itrex.forward_pending (chat_id, name, username, ts, status, daten jsonb, frage_pos int).
// Schutz: copyMessage scheitert bei Weiterleitungsschutz -> nur Protokoll, kein Umgehen.

const SB_URL = Deno.env.get("SUPABASE_URL")!;
const SB_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const HOOK_SECRET = Deno.env.get("FORWARDER_HOOK_SECRET") ?? "";

const H = { apikey: SB_KEY, Authorization: "Bearer " + SB_KEY, "Accept-Profile": "itrex", "Content-Profile": "itrex" };
const JSONH = { ...H, "Content-Type": "application/json" };

const WILLKOMMEN_VOICE = "AwACAgIAAxkDAAMVaxFiAeSMXrhvVtQ6WLQRgY71OScAAhaqAAKamYhIb3chWihZjXc9BA"; // Sprachnachricht v44 (Arment freigegeben, Bot-Stimme)
const DATENSCHUTZ = "Datenschutz: Deine Angaben werden nur fuer die Verwaltung deiner Anmeldung gespeichert und sind nur fuer die Verwaltung sichtbar. Mit /loeschen kannst du sie jederzeit entfernen lassen.";
const STANDARD_FRAGEN = [
  { key: "email", text: "Wie lautet deine E-Mail-Adresse?", art: "email" },
  { key: "broker_id", text: "Wie lautet deine Broker-ID (Nummer)?", art: "zahl" },
];

async function cfg() {
  const r = await fetch(`${SB_URL}/rest/v1/forward_cfg?id=eq.1&select=*`, { headers: H });
  const rows = await r.json();
  const c = rows?.[0] ?? null;
  if (c) c.token = Deno.env.get("BOT_TOKEN") ?? c.token;
  return c;
}
async function cfgSet(patch: Record<string, unknown>) {
  await fetch(`${SB_URL}/rest/v1/forward_cfg?id=eq.1`, { method: "PATCH", headers: { ...JSONH, Prefer: "return=minimal" }, body: JSON.stringify(patch) });
}
async function log(level: string, msg: string) {
  try {
    await fetch(`${SB_URL}/rest/v1/log`, {
      method: "POST", headers: { ...JSONH, Prefer: "return=minimal" },
      body: JSON.stringify({ _rid: -(Date.now() * 1000 + Math.floor(Math.random() * 999)), ts: Math.floor(Date.now() / 1000), level, account: "forward-cloud", msg: String(msg).slice(0, 400) }),
    });
  } catch (_) { /* nie den Lauf stoppen */ }
}
async function tg(token: string, method: string, payload: unknown) {
  const r = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
  });
  return r.json();
}
// ---- Inhaltsfilter (zweite Stufe, gleiche Regeln wie PC itrex/inhaltsfilter.py) ----
const BLOCK_RX: [string, RegExp][] = [
  ["Gold Sniper/GTM", /sniper|\bg\.?\s?t\.?\s?m\b/i],
  ["Kontoverwaltung", /account[\s\-]*manage\w*|manage[dr]?\s+account\w*|\bmam\b|\bpamm\b|kontoverwaltung|konto\s*verwaltung|verm\u00f6gensverwaltung|vermoegensverwaltung|copy[\s\-]*trad\w*|signal\s*copier|\bmanaged\b/i],
  ["Werbung", /\bpromo\w*|discount|\brabatt|gutschein|\bcoupon|special offer|limited (?:spots|offer|time)|\bjoin (?:us|now|my|our|the)\b|dm (?:me|us)|inbox me|contact (?:me|us|admin)|write (?:me|us)|\bsubscribe\b|\bsubscription\b|\bmembership\b|\bpremium (?:group|channel|plan)|\bvip (?:group|channel|access|plan)\b|\bbroker\b|\bbonus\b|\breferral\b|\bsponsor\w*|\baffiliate\b|free (?:signals|trial|access)|\bwhatsapp\b|\bwa\.me\b|\bsign ?up\b|register (?:now|here|today)|\bcourse\b|\bmentorship\b|\bebook\b|\bpassive income\b|\bprofit share\b|\bguaranteed\b/i],
  ["Link/Kontakt", /https?:\/\/|www\.|\bt\.me\/|telegram\.me|@\w{4,}/i],
];
function inhaltOk(text: string): [boolean, string] {
  const t = (text ?? "").trim();
  if (!t) return [false, "leer"];
  for (const [n, rx] of BLOCK_RX) if (rx.test(t)) return [false, "Sperrliste: " + n];
  const sig = /\b(BUY|SELL|LONG|SHORT)\b/i.test(t) && /\b(SL|TP\s*\d?|stop\s*loss|take\s*profit|entry|zone)\b/i.test(t) && /\d{3,6}/.test(t);
  const upd = /\bTP\s*\d\s*(?:HIT|DONE|REACHED)\b|\bHIT\s*TP|\bSL\s*(?:HIT|TRIGGERED)\b|break ?even|\bcancel\w*\b|\bstorno\b/i.test(t);
  if (sig || upd) return [true, "signal"];
  const info = /\b(BTC(?:USD)?|XAU(?:USD)?|GOLD)\b/i.test(t) && /\b\d{4,6}(?:[.,]\d+)?\b/.test(t) &&
    (/\b(BUY|SELL|LONG|SHORT)\b/i.test(t) || /\b(TARGET|TOUCHED|HIT|REACHED|DONE)\b/i.test(t));
  if (info) return [true, "signal-info"];
  const n = t.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const st = /^(?:(?:the )?trade (?:is )?(?:active|running|closed|open)|active trade|trade active|ready for (?:(?:btc(?:usd)?|xau(?:usd)?|gold) )?signal|get ready|signal (?:soon|coming|incoming)|wait|please wait|wait for (?:my |the )?(?:limit|entry|signal|confirmation|update)|limit (?:hit|filled|active|triggered)|entry (?:hit|filled|active|triggered))$/;
  return n.length > 0 && n.length <= 60 && st.test(n) ? [true, "status"] : [false, "kein Signal"];
}
async function tgMedium(token: string, method: string, field: string, chatId: number, b64: string, caption: string) {
  const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const fd = new FormData();
  fd.append("chat_id", String(chatId));
  fd.append(field, new Blob([bin]), "signal");
  fd.append("caption", caption.slice(0, 900));
  if (chatId < 0) fd.append("protect_content", "true");
  const r = await fetch(`https://api.telegram.org/bot${token}/${method}`, { method: "POST", body: fd });
  return r.json();
}

function zielIds(q: any): number[] {
  const out: number[] = [];
  for (const e of q?.ziele ?? []) {
    if (typeof e === "number") out.push(e);
    else if (e && typeof e.id === "number" && e.aktiv !== false) out.push(e.id);
  }
  return out;
}
function quellenMitZiel(quellen: any, uid: number, rein: boolean) {
  const q = { ...(quellen ?? {}) };
  for (const k of Object.keys(q)) {
    const e = q[k];
    if (!e || e.aktiv === false) continue;
    let z: any[] = Array.isArray(e.ziele) ? [...e.ziele] : [];
    const hat = z.some((x) => (typeof x === "number" ? x : x?.id) === uid);
    if (rein && !hat) z.push(uid);
    if (!rein) z = z.filter((x) => (typeof x === "number" ? x : x?.id) !== uid);
    q[k] = { ...e, ziele: z };
  }
  return q;
}
async function pendingListe(suche?: string) {
  let url = `${SB_URL}/rest/v1/forward_pending?select=chat_id,name,username,ts,status,daten&order=ts.desc&limit=500`;
  if (suche) url += `&or=(name.ilike.*${encodeURIComponent(suche)}*,username.ilike.*${encodeURIComponent(suche)}*)`;
  const r = await fetch(url, { headers: H });
  return (await r.json()) ?? [];
}
async function pendingEine(uid: number) {
  const r = await fetch(`${SB_URL}/rest/v1/forward_pending?chat_id=eq.${uid}&select=*`, { headers: H });
  const rows = (await r.json()) ?? [];
  return rows[0] ?? null;
}
async function pendingSet(uid: number, patch: Record<string, unknown>) {
  await fetch(`${SB_URL}/rest/v1/forward_pending?chat_id=eq.${uid}`, { method: "PATCH", headers: { ...JSONH, Prefer: "return=minimal" }, body: JSON.stringify(patch) });
}
async function pendingNeu(uid: number, name: string, username: string | null) {
  await fetch(`${SB_URL}/rest/v1/forward_pending`, {
    method: "POST", headers: { ...JSONH, Prefer: "return=minimal" },
    body: JSON.stringify({ chat_id: uid, name, username, ts: Math.floor(Date.now() / 1000), status: "wartend", daten: {}, frage_pos: 0 }),
  });
}
async function pendingWeg(uid: number) {
  await fetch(`${SB_URL}/rest/v1/forward_pending?chat_id=eq.${uid}`, { method: "DELETE", headers: { ...JSONH, Prefer: "return=minimal" } });
}

const STATUS_LABEL: Record<string, string> = { wartend: "wartet", frei: "freigeschaltet", pausiert: "pausiert", abgelehnt: "abgelehnt" };

function datenText(r: any, fragen: any[]): string {
  const d = r.daten ?? {};
  const teile = (fragen ?? []).filter((f) => d[f.key]).map((f) => `${f.key}: ${d[f.key]}`);
  return teile.length ? " (" + teile.join(", ") + ")" : "";
}
function zeile(r: any, fragen: any[]): string {
  const d = new Date((r.ts ?? 0) * 1000);
  const seit = d.toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit" }) + " " + d.toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });
  const un = r.username ? ` @${r.username}` : "";
  return `${r.name ?? r.chat_id}${un} - ${STATUS_LABEL[r.status] ?? r.status} (seit ${seit})${datenText(r, fragen)}`;
}
function listeButtons(rows: any[], seite: number, seiten: number) {
  const kb: any[] = [];
  for (const r of rows) {
    const label = String(r.name ?? r.chat_id).slice(0, 20);
    if (r.status === "wartend") {
      kb.push([{ text: `Freischalten: ${label}`, callback_data: `frei:${r.chat_id}` }, { text: `Ablehnen: ${label}`, callback_data: `nein:${r.chat_id}` }]);
    } else if (r.status === "frei") {
      kb.push([{ text: `Pausieren: ${label}`, callback_data: `pause:${r.chat_id}` }, { text: `Entfernen: ${label}`, callback_data: `weg:${r.chat_id}` }]);
    } else {
      kb.push([{ text: `Wieder freischalten: ${label}`, callback_data: `frei:${r.chat_id}` }, { text: `Entfernen: ${label}`, callback_data: `weg:${r.chat_id}` }]);
    }
  }
  const nav: any[] = [];
  if (seite > 1) nav.push({ text: "<< Zurueck", callback_data: `seite:${seite - 1}` });
  if (seite < seiten) nav.push({ text: "Weiter >>", callback_data: `seite:${seite + 1}` });
  if (nav.length) kb.push(nav);
  return kb.length ? { inline_keyboard: kb } : undefined;
}
async function sendeListe(token: string, an: number, fragen: any[], seite = 1, suche?: string) {
  const rows = await pendingListe(suche);
  const PRO_SEITE = 10;
  const seiten = Math.max(1, Math.ceil(rows.length / PRO_SEITE));
  const s = Math.min(Math.max(1, seite), seiten);
  const teil = rows.slice((s - 1) * PRO_SEITE, s * PRO_SEITE);
  const kopf = suche ? `Suche "${suche}": ${rows.length} Treffer` : `Anmeldungen: ${rows.length}`;
  const text = rows.length ? `${kopf} (Seite ${s}/${seiten})\n` + teil.map((r) => zeile(r, fragen)).join("\n") : "Noch keine Anmeldungen.";
  const kb = listeButtons(teil, s, seiten);
  await tg(token, "sendMessage", { chat_id: an, text: text.slice(0, 3800), ...(kb ? { reply_markup: kb } : {}) });
}
function fragenVonCfg(c: any): any[] {
  return Array.isArray(c.fragen) && c.fragen.length ? c.fragen : STANDARD_FRAGEN;
}
function frageOk(art: string, text: string): boolean {
  if (art === "email") return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(text);
  if (art === "zahl") return /^\d{3,20}$/.test(text);
  if (art === "datum") return /^\d{1,2}\.\d{1,2}\.\d{4}$/.test(text);
  return text.length > 0 && text.length <= 200;
}
async function verwalterInformieren(c: any, row: any, fragen: any[]) {
  const un = row.username ? ` @${row.username}` : "";
  for (const v of (Array.isArray(c.verwalter) ? c.verwalter : [])) {
    await tg(c.token, "sendMessage", {
      chat_id: v,
      text: `Neue Anmeldung: ${row.name}${un} (${row.chat_id})${datenText(row, fragen)}`,
      reply_markup: { inline_keyboard: [[{ text: "Freischalten", callback_data: `frei:${row.chat_id}` }, { text: "Ablehnen", callback_data: `nein:${row.chat_id}` }]] },
    });
  }
}
async function aktion(c: any, art: string, uid: number, von: number) {
  const row = await pendingEine(uid);
  const name = row?.name ?? String(uid);
  if (art === "frei") {
    await pendingSet(uid, { status: "frei" });
    await cfgSet({ quellen: quellenMitZiel(c.quellen, uid, true) });
    await log("INFO", `Verwalter ${von}: ${name} (${uid}) freigeschaltet`);
    await tg(c.token, "sendMessage", { chat_id: uid, text: "Du bist jetzt freigeschaltet und bekommst hier automatisch alle Nachrichten." });
    return `${name} ist jetzt freigeschaltet.`;
  }
  if (art === "pause") {
    await pendingSet(uid, { status: "pausiert" });
    await cfgSet({ quellen: quellenMitZiel(c.quellen, uid, false) });
    await log("INFO", `Verwalter ${von}: ${name} (${uid}) pausiert`);
    return `${name} ist pausiert (bleibt gespeichert, bekommt nichts mehr).`;
  }
  if (art === "nein") {
    await pendingSet(uid, { status: "abgelehnt" });
    await log("INFO", `Verwalter ${von}: ${name} (${uid}) abgelehnt`);
    await tg(c.token, "sendMessage", { chat_id: uid, text: "Deine Anmeldung wurde leider abgelehnt." });
    return `${name} wurde abgelehnt.`;
  }
  if (art === "weg") {
    await pendingWeg(uid);
    await cfgSet({ quellen: quellenMitZiel(c.quellen, uid, false) });
    await log("INFO", `Verwalter ${von}: ${name} (${uid}) entfernt`);
    return `${name} wurde komplett entfernt.`;
  }
  return "Unbekannte Aktion.";
}

Deno.serve(async (req) => {
  try {
    // PC-Eingang (Bruecke tgintake -> Cloud): eigener Header, kein Telegram-Update
    if (req.headers.get("x-itrex-eingang")) {
      if (HOOK_SECRET && req.headers.get("x-itrex-eingang") !== HOOK_SECRET) {
        return new Response("forbidden", { status: 403 });
      }
      const body = await req.json();
      const rec = body?.record ?? body;
      const quelle = String(rec?.quelle ?? "").slice(0, 80);
      const textIn = String(rec?.text ?? "").slice(0, 3500);
      const kind = String(rec?.kind ?? "neu");
      if (!quelle || !textIn) return new Response("ok");
      const c0 = await cfg();
      if (!c0 || !c0.aktiv || !c0.token) return new Response("ok");
      const q0 = (c0.quellen ?? {})["pc:" + quelle];
      if (!q0 || q0.aktiv === false) {
        await log("INFO", `Eingang ohne aktive Quelle: ${quelle}`);
        return new Response("ok");
      }
      const ziele0 = zielIds(q0);
      const [okF, whyF] = inhaltOk(textIn);
      if (!okF) {
        await log("INFO", `Eingang gefiltert (Cloud): ${q0.name ?? quelle}: ${whyF}`);
        return new Response("ok");
      }
      const mkind = String(rec?.media_kind ?? "");
      const mb64 = String(rec?.media_b64 ?? "");
      if (kind === "medium" && mb64 && ["photo", "video", "animation"].includes(mkind)) {
        const meth = mkind === "photo" ? "sendPhoto" : mkind === "video" ? "sendVideo" : "sendAnimation";
        let okM = 0;
        for (const z of ziele0) {
          const r = await tgMedium(c0.token, meth, mkind, z, mb64, textIn);
          if (r?.ok) okM++;
          else await log("WARN", `Medium-Kopie an ${z} fehlgeschlagen: ${String(r?.description ?? "?").slice(0, 120)}`);
        }
        await log("INFO", `Eingang medium(${mkind}): ${q0.name ?? quelle} -> ${okM}/${ziele0.length} Ziel(e)`);
        return new Response("ok");
      }
      const ausText = (kind === "beispiel" ? `Beispiel aus ${q0.name ?? quelle}:\n\n` : "") + textIn;
      let ok0 = 0;
      for (const z of ziele0) {
        const r = await tg(c0.token, "sendMessage", { chat_id: z, text: ausText.slice(0, 3800), ...(z < 0 ? { protect_content: true } : {}) });
        if (r?.ok) ok0++;
        else await log("WARN", `Eingang-Kopie an ${z} fehlgeschlagen: ${String(r?.description ?? "?").slice(0, 120)}`);
      }
      await log("INFO", `Eingang ${kind}: ${q0.name ?? quelle} -> ${ok0}/${ziele0.length} Ziel(e)`);
      return new Response("ok");
    }
    if (HOOK_SECRET && req.headers.get("x-telegram-bot-api-secret-token") !== HOOK_SECRET) {
      return new Response("forbidden", { status: 403 });
    }
    const u = await req.json();
    if (typeof u.update_id === "number") {
      const seen = await fetch(`${SB_URL}/rest/v1/forward_seen`, {
        method: "POST", headers: { ...JSONH, Prefer: "return=minimal" },
        body: JSON.stringify({ update_id: u.update_id, ts: Math.floor(Date.now() / 1000) }),
      });
      if (seen.status === 409) return new Response("ok");
    }
    const c = await cfg();
    if (!c || !c.aktiv || !c.token) return new Response("ok");
    const verwalter: number[] = Array.isArray(c.verwalter) ? c.verwalter : [];
    const fragen = fragenVonCfg(c);
    const state = c.verwalter_state ?? {};

    // --- Bot zu Gruppe hinzugefuegt/entfernt: nur privat an Verwalter melden, in der Gruppe nie etwas senden ---
    const mcm = u.my_chat_member;
    if (mcm?.chat?.id) {
      if (["group", "supergroup", "channel"].includes(mcm.chat.type)) {
        const st = String(mcm.new_chat_member?.status ?? "");
        const titel = String(mcm.chat.title ?? "?").slice(0, 60);
        const quelleDa = !!(c.quellen ?? {})[String(mcm.chat.id)];
        await log("INFO", `Bot-Status in Gruppe ${mcm.chat.id} (${titel}): ${st}`);
        if (["member", "administrator"].includes(st)) {
          for (const v of verwalter) {
            await tg(c.token, "sendMessage", { chat_id: v, text: `Der Bot wurde zur Gruppe "${titel}" hinzugefuegt (${st}). Chat-ID ${mcm.chat.id}. ${quelleDa ? "Sie ist als Quelle/Ziel eingetragen." : "Sie ist noch nicht eingetragen, der Bot sendet dort nichts."}` });
          }
        }
      }
      return new Response("ok");
    }

    // --- Buttons ---
    const cb = u.callback_query;
    if (cb?.id) {
      // Signalkarten-Knoepfe ("Jetzt umsetzen") gehen an die Funktion tg-signal.
      if (String(cb.data ?? "").startsWith("um:")) {
        try {
          await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/tg-signal`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "x-webhook-secret": Deno.env.get("PUSH_SECRET") ?? "" },
            body: JSON.stringify({ callback_query: cb }),
          });
        } catch (_) { /* Klick darf die Weiterleitung nie stoeren */ }
        return new Response("ok");
      }
      const von = cb.from?.id;
      if (!verwalter.includes(von)) {
        await tg(c.token, "answerCallbackQuery", { callback_query_id: cb.id, text: "Nicht erlaubt." });
        return new Response("ok");
      }
      const teile = String(cb.data ?? "").split(":");
      const art = teile[0];
      let antwort = "Erledigt.";
      if (["frei", "pause", "nein", "weg"].includes(art)) {
        antwort = await aktion(c, art, Number(teile[1]), von);
      } else if (art === "seite") {
        await sendeListe(c.token, cb.message?.chat?.id ?? von, fragen, Number(teile[1]) || 1);
        antwort = "Seite " + (teile[1] || "1");
      } else if (art === "alle") {
        const rows = (await pendingListe()).filter((r: any) => r.status === "wartend");
        for (const r of rows) { await aktion(c, "frei", r.chat_id, von); }
        antwort = rows.length ? `${rows.length} Person(en) freigeschaltet.` : "Niemand wartet.";
        await log("INFO", `Verwalter ${von}: Sammelfreigabe ${rows.length}`);
      } else if (art === "fneu") {
        await cfgSet({ verwalter_state: { [String(von)]: "await_frage" } });
        await tg(c.token, "sendMessage", { chat_id: cb.message?.chat?.id ?? von, text: "Wie soll die neue Frage lauten? Schick sie als normale Nachricht." });
        antwort = "Neue Frage anlegen.";
      } else if (art === "fart") {
        // Fragetext gespeichert, jetzt Art waehlen -> in state abgelegt
        const neu = { ...(state._neueFrage ?? {}), art: teile[1] };
        const liste = [...fragen, { key: "f" + Date.now().toString(36), text: neu.text, art: neu.art }];
        await cfgSet({ fragen: liste, verwalter_state: {} });
        antwort = "Frage hinzugefuegt.";
        await log("INFO", `Verwalter ${von}: Frage hinzugefuegt (${neu.art})`);
      } else if (art === "floesch") {
        const i = Number(teile[1]);
        const liste = fragen.filter((_: any, j: number) => j !== i);
        await cfgSet({ fragen: liste });
        antwort = "Frage geloescht.";
        await log("INFO", `Verwalter ${von}: Frage ${i + 1} geloescht`);
      }
      await tg(c.token, "answerCallbackQuery", { callback_query_id: cb.id, text: antwort.slice(0, 180) });
      return new Response("ok");
    }

    const m = u.message ?? u.channel_post;
    if (!m?.chat?.id) return new Response("ok");
    const cid = m.chat.id;
    const text = (m.text ?? "").trim();
    const cmd = text.split("@")[0].split(" ")[0].toLowerCase();

    // --- Privatchat ---
    if (m.chat.type === "private") {
      const von = m.from?.id;
      const name = [m.from?.first_name, m.from?.username].filter(Boolean).join(" ").slice(0, 60);
      const username = m.from?.username ? String(m.from.username).slice(0, 40) : null;

      if (cmd === "/start") {
        const ex = await pendingEine(cid);
        let warStatus = "wartend";
        if (ex) {
          warStatus = ex.status === "abgelehnt" ? "wartend" : ex.status;
          await pendingSet(cid, { name, username, status: warStatus });
        } else {
          await pendingNeu(cid, name, username);
        }
        await log("INFO", `/start: ${name} (${cid})`);
        const begr = (c.begruessung || "Weiterleitung ist eingerichtet.") + "\n\n" + DATENSCHUTZ;
        await tg(c.token, "sendMessage", { chat_id: cid, text: begr });
        if (warStatus === "wartend") {
          const vr = await tg(c.token, "sendVoice", { chat_id: cid, voice: WILLKOMMEN_VOICE });
          if (!vr?.ok) await log("WARN", `Willkommens-Sprachnachricht an ${cid} fehlgeschlagen: ${String(vr?.description ?? "?").slice(0, 100)}`);
          const pos = ex?.frage_pos ?? 0;
          if (pos < fragen.length) {
            await tg(c.token, "sendMessage", { chat_id: cid, text: fragen[pos].text });
          } else {
            await verwalterInformieren(c, (await pendingEine(cid)) ?? { chat_id: cid, name, username }, fragen);
          }
        }
        return new Response("ok");
      }

      // eigene Daten loeschen (jeder Nutzer)
      if (cmd === "/loeschen" && !verwalter.includes(von)) {
        await pendingWeg(cid);
        await cfgSet({ quellen: quellenMitZiel(c.quellen, cid, false) });
        await log("INFO", `Selbstloeschung: ${name} (${cid})`);
        await tg(c.token, "sendMessage", { chat_id: cid, text: "Deine Anmeldung und alle Angaben wurden geloescht." });
        return new Response("ok");
      }

      // --- Verwalter-Befehle ---
      if (verwalter.includes(von)) {
        if (cmd === "/liste") {
          await sendeListe(c.token, cid, fragen, 1);
          return new Response("ok");
        }
        if (cmd === "/suche") {
          const begriff = text.slice(7).trim();
          if (!begriff) { await tg(c.token, "sendMessage", { chat_id: cid, text: "Bitte so: /suche Anna" }); return new Response("ok"); }
          await sendeListe(c.token, cid, fragen, 1, begriff);
          return new Response("ok");
        }
        if (cmd === "/alle") {
          const n = (await pendingListe()).filter((r: any) => r.status === "wartend").length;
          await tg(c.token, "sendMessage", {
            chat_id: cid, text: `${n} wartende Person(en) ALLE freischalten?`,
            reply_markup: { inline_keyboard: [[{ text: `Ja, alle ${n} freischalten`, callback_data: "alle:1" }, { text: "Abbrechen", callback_data: "seite:1" }]] },
          });
          return new Response("ok");
        }
        if (cmd === "/text") {
          await cfgSet({ verwalter_state: { [String(von)]: "await_text" } });
          await tg(c.token, "sendMessage", { chat_id: cid, text: "Schick mir jetzt den neuen Willkommenstext als normale Nachricht." });
          return new Response("ok");
        }
        if (cmd === "/fragen") {
          const kb: any[] = fragen.map((f: any, i: number) => [
            { text: `Loeschen: ${String(f.text).slice(0, 25)}`, callback_data: `floesch:${i}` },
          ]);
          kb.push([{ text: "+ Neue Frage hinzufuegen", callback_data: "fneu:1" }]);
          await tg(c.token, "sendMessage", {
            chat_id: cid,
            text: "Aktuelle Anmeldefragen:\n" + fragen.map((f: any, i: number) => `${i + 1}. ${f.text} (${f.art})`).join("\n"),
            reply_markup: { inline_keyboard: kb },
          });
          return new Response("ok");
        }
        if (cmd === "/hilfe" || cmd === "/help") {
          await tg(c.token, "sendMessage", { chat_id: cid, text: "Befehle:\n/liste - Anmeldungen\n/suche Begriff - suchen\n/alle - alle Wartenden freischalten\n/fragen - Anmeldefragen verwalten\n/text - Willkommenstext aendern\n/hilfe - diese Hilfe" });
          return new Response("ok");
        }
        // Verwalter-Zustaende (Text erwartet)
        const st = state[String(von)];
        if (st === "await_text" && text && !text.startsWith("/")) {
          await cfgSet({ begruessung: text.slice(0, 900), verwalter_state: {} });
          await log("INFO", `Verwalter ${von}: Willkommenstext geaendert`);
          await tg(c.token, "sendMessage", { chat_id: cid, text: "Willkommenstext gespeichert." });
          return new Response("ok");
        }
        if (st === "await_frage" && text && !text.startsWith("/")) {
          await cfgSet({ verwalter_state: { [String(von)]: "await_frage_art", _neueFrage: { text: text.slice(0, 200) } } });
          await tg(c.token, "sendMessage", {
            chat_id: cid, text: "Welche Art von Antwort?",
            reply_markup: { inline_keyboard: [[{ text: "Text", callback_data: "fart:text" }, { text: "Zahl", callback_data: "fart:zahl" }], [{ text: "E-Mail", callback_data: "fart:email" }, { text: "Datum", callback_data: "fart:datum" }]] },
          });
          return new Response("ok");
        }
        if (text === "+ Neue Frage" || cmd === "/frage_neu") {
          await cfgSet({ verwalter_state: { [String(von)]: "await_frage" } });
          await tg(c.token, "sendMessage", { chat_id: cid, text: "Wie soll die neue Frage lauten? Schick sie als normale Nachricht." });
          return new Response("ok");
        }
        return new Response("ok");
      }

      // --- Fragenfluss fuer angemeldete Nutzer (keine Verwalter) ---
      const row = await pendingEine(cid);
      if (row && row.status === "wartend" && text && !text.startsWith("/")) {
        const pos = row.frage_pos ?? 0;
        if (pos < fragen.length) {
          const f = fragen[pos];
          if (!frageOk(f.art, text)) {
            const hinweis = f.art === "email" ? "Das sieht nicht wie eine E-Mail-Adresse aus. Bitte nochmal:" : f.art === "zahl" ? "Bitte nur die Nummer eingeben:" : f.art === "datum" ? "Bitte als TT.MM.JJJJ eingeben:" : "Bitte nochmal:";
            await tg(c.token, "sendMessage", { chat_id: cid, text: hinweis });
            return new Response("ok");
          }
          const daten = { ...(row.daten ?? {}), [f.key]: text.slice(0, 200) };
          const neupos = pos + 1;
          await pendingSet(cid, { daten, frage_pos: neupos });
          if (neupos < fragen.length) {
            await tg(c.token, "sendMessage", { chat_id: cid, text: fragen[neupos].text });
          } else {
            await tg(c.token, "sendMessage", { chat_id: cid, text: "Danke! Deine Anmeldung wird jetzt geprueft. Du bekommst Bescheid, sobald du freigeschaltet bist." });
            const frisch = await pendingEine(cid);
            await verwalterInformieren(c, frisch ?? row, fragen);
            await log("INFO", `Anmeldung komplett: ${name} (${cid})`);
          }
        }
        return new Response("ok");
      }
      return new Response("ok");
    }

    // --- Gruppen/Kanaele: Quellen-Kopie ---
    const q = (c.quellen ?? {})[String(cid)];
    if (!q) {
      if (["group", "supergroup", "channel"].includes(m.chat.type)) {
        await log("INFO", `Nachricht aus unbekanntem Chat ${cid} (${String(m.chat.title ?? "?").slice(0, 40)}) - als Quelle eintragbar`);
      }
      return new Response("ok");
    }
    if (q.aktiv === false) return new Response("ok");
    const ziele = zielIds(q);
    let okCount = 0;
    for (const z of ziele) {
      const r = await tg(c.token, "copyMessage", { from_chat_id: cid, chat_id: z, message_id: m.message_id, ...(z < 0 ? { protect_content: true } : {}) });
      if (r?.ok) { okCount++; continue; }
      const code = r?.error_code;
      if (code === 400 || code === 403) {
        await log("WARN", `Kopie an ${z} abgelehnt (${code}): ${String(r?.description ?? "?").slice(0, 100)} (Ziel ohne /start oder Quelle mit Schutz; wird nicht umgangen)`);
      } else {
        await log("ERROR", `Kopie an ${z} fehlgeschlagen: ${String(r?.description ?? code).slice(0, 120)}`);
      }
    }
    if (okCount > 0) await log("INFO", `Kopiert: ${q.name ?? cid} -> ${okCount}/${ziele.length} Ziel(e)`);
    return new Response("ok");
  } catch (e) {
    await log("ERROR", "Webhook-Fehler: " + (e as Error).name);
    return new Response("ok");
  }
});
