import { LEAGUES, scoreboardUrl, summaryUrl, parseScoreboard, parseSummary, freshEvents, headline, NOTIFY, STATS, findTip, tipHit, liveMarkets, valueOf, riskOf } from "./espn.js";

{
const $ = id => document.getElementById(id);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
// Tider. ESPN mellomlagrer i ca. 5 s, så hyppigere henting gir ikke ferskere data.
const LIVE_MS = 5000,        // ligaer med kamper som pågår
      DETAIL_MS = 30000,     // hele kampsiden (stor) for åpen/fulgt kamp; straks ved nytt mål/kort
      FULL_MS = 120000,      // alle ligaer
      STALE_MS = 30000,      // live-data eldre enn dette = forsinket
      TICK_MAX = 90000,      // klokken teller lokalt høyst så lenge uten nye data
      TZ = "Europe/Oslo";

const S = {
  days: new Map(),          // ymd -> Map(id -> kamp): mellomlager per dag
  details: new Map(),       // id -> { events, stats, at }
  detailBusy: new Map(),    // id -> pågående henting (ingen doble kall)
  seen: new Map(), newAt: new Map(), alerts: [],
  filter: "all", day: 0, sel: null,
  lastOk: 0, failingSince: 0, lastError: "", liveAt: 0,
  tips: [], tipsAt: 0,
  follow: load("ls.follow", { m: [], t: [] }),
  timing: {},               // målinger (vises ikke)
};
function load(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } }
function save(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} }
for (const [id, ids] of Object.entries(load("ls.seen", {}))) S.seen.set(id, new Set(ids));
const saveSeen = () => save("ls.seen", Object.fromEntries([...S.seen].slice(-60).map(([k, v]) => [k, [...v]])));

const followed = m => S.follow.m.includes(m.id) || S.follow.t.includes(m.home.id) || S.follow.t.includes(m.away.id);
const isLive = m => m.state === "in" || m.state === "half";
const ymd = off => { const d = new Date(Date.now() + off * 864e5); return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(d).replace(/-/g, ""); };
const hm = ms => new Intl.DateTimeFormat("nb-NO", { timeZone: TZ, hour: "2-digit", minute: "2-digit" }).format(new Date(ms));
const hms = ms => new Intl.DateTimeFormat("nb-NO", { timeZone: TZ, hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(new Date(ms));
const dayMap = () => { const k = ymd(S.day); if (!S.days.has(k)) S.days.set(k, new Map()); return S.days.get(k); };
const allMatches = () => [...S.days.values()].flatMap(d => [...d.values()]);
const find = id => { for (const d of S.days.values()) if (d.has(id)) return d.get(id); return null; };

// Kampklokke mm:ss: ESPNs sekunder + tid siden hentingen. I tillegg-tid viser ESPN 45'+2' / 90'+4'.
function clockText(m) {
  if (m.state === "half") return "Pause";
  if (m.state !== "in") return m.state === "pre" ? (m.statusName === "STATUS_POSTPONED" ? "Utsatt" : hm(m.start)) : "Slutt";
  const since = Math.min(Date.now() - m.at, TICK_MAX), plus = /\+/.test(m.clock);
  // Er sekundene og minuttvisningen uenige (over 2 min), stoler vi på minuttet ESPN viser.
  const M = parseInt(m.clock), base0 = !plus && M > 0 && Math.abs(m.clockSec / 60 - M) > 2 ? (M - 1) * 60 : m.clockSec;
  const sec = Math.floor(base0 + since / 1000), cap = m.period === 1 ? 2700 : m.period === 2 ? 5400 : Infinity;
  if (plus || sec >= cap) { // tillegg: 45+mm:ss eller 90+mm:ss
    const base = m.period === 1 ? 45 : 90, add = plus ? parseInt(m.clock.split("+")[1]) || 0 : 0;
    const extra = Math.max(add * 60, sec - cap, 0);
    return `${base}+${String(Math.floor(extra / 60))}:${String(extra % 60).padStart(2, "0")}`;
  }
  return `${String(Math.floor(sec / 60)).padStart(2, "0")}:${String(sec % 60).padStart(2, "0")}`;
}

// ---------- henting ----------
async function getJSON(url) {
  const ctrl = new AbortController(), timer = setTimeout(() => ctrl.abort(), 8000), t0 = performance.now();
  try {
    const r = await fetch(url, { signal: ctrl.signal });
    if (!r.ok) throw new Error("HTTP " + r.status);
    const j = await r.json(); ok(); (S.timing.fetch ||= []).push(Math.round(performance.now() - t0)); return j;
  } catch (e) { fail(e); throw e; } finally { clearTimeout(timer); }
}
function ok() { S.lastOk = Date.now(); S.failingSince = 0; S.lastError = ""; }
function fail(e) { if (!S.failingSince) S.failingSince = Date.now(); S.lastError = e.name === "AbortError" ? "tidsavbrudd" : e.message; }

// Én liga: legg kampene inn og tegn med en gang (ikke vent på de andre ligaene).
async function fetchLeague(lg, name, day) {
  let j; try { j = await getJSON(scoreboardUrl(lg, day)); } catch { return; }
  const map = S.days.get(day) || new Map(); S.days.set(day, map); const now = Date.now();
  for (const m of parseScoreboard(j, lg, name)) {
    const old = map.get(m.id); m.at = now; m.day = day;
    const scored = old && old.home.score !== null && (old.home.score !== m.home.score || old.away.score !== m.away.score);
    m.flash = scored ? "up" : old?.flash || "";
    map.set(m.id, m);
    // Nytt mål eller kort: hent kampsiden straks for målscorer, assist og VAR.
    if (old && (scored || old.sig !== m.sig) && (followed(m) || S.sel === m.id)) detail(m.id);
  }
  if (map.size) save("ls.day." + day, [...map.values()]);
  if (day === ymd(S.day)) schedule();
}
const sweep = (leagues, day = ymd(S.day)) => Promise.all(leagues.map(([lg, name]) => fetchLeague(lg, name, day)));
const fullSweep = () => sweep(LEAGUES);
function liveSweep() {
  const now = Date.now(), lgs = new Set(allMatches().filter(m => m.day === ymd(0) || m.day === ymd(-1))
    .filter(m => isLive(m) || (m.state === "pre" && m.start - now < 9e5 && now - m.start < 4 * 36e5)).map(m => m.lg + "|" + m.day));
  if (!lgs.size) return Promise.resolve();
  S.liveAt = now;
  return Promise.all([...lgs].map(k => { const [lg, day] = k.split("|"); return fetchLeague(lg, LEAGUES.find(l => l[0] === lg)?.[1] || lg, day); }));
}

function detail(id) {
  if (S.detailBusy.has(id)) return S.detailBusy.get(id);
  const p = (async () => {
    const m = find(id); if (!m) return;
    let j; try { j = await getJSON(summaryUrl(m.lg, id)); } catch { schedule(); return; }
    const d = parseSummary(j), first = !S.seen.has(id), seen = S.seen.get(id) || new Set();
    S.seen.set(id, seen);
    const fresh = freshEvents(seen, d.events, first);
    d.at = Date.now(); for (const e of fresh) S.newAt.set(e.id, d.at); S.details.set(id, d); saveSeen();
    const lastGoal = fresh.filter(e => e.kind.includes("goal")).pop();
    for (const e of fresh) if (NOTIFY.has(e.kind) && (followed(m) || S.sel === id)) alertEvent(e, m, e === lastGoal);
    if (S.sel === id) schedule();
  })().finally(() => S.detailBusy.delete(id));
  S.detailBusy.set(id, p); return p;
}
// Parallelt, og bare kamper som er åpne eller fulgt.
const detailLoop = () => Promise.all(allMatches().filter(m => isLive(m) && (followed(m) || S.sel === m.id)).slice(0, 6).map(m => detail(m.id)));

async function loadTips() {
  try { const r = await fetch("tips.json?t=" + Math.floor(Date.now() / 60000)); if (!r.ok) return;
    const j = await r.json(); S.tips = Array.isArray(j.matches) ? j.matches : []; S.tipsAt = Date.parse(j.at) || 0; schedule(); } catch {}
}

// ---------- varsler ----------
function alertEvent(e, m, withScore) {
  const text = headline(e, withScore ? m : null), cls = e.kind === "var-cancel" || e.kind === "var" ? "var" : e.kind === "red" || e.kind === "pen-miss" ? "bad" : "";
  const el = document.createElement("div"); el.className = "toast " + cls;
  el.textContent = `${m.home.short} – ${m.away.short}: ${text}`; S.alerts.push(el.textContent);
  $("toasts").prepend(el); setTimeout(() => el.remove(), 12000);
  try { if (Notification.permission === "granted") new Notification(`${m.home.short} – ${m.away.short}`, { body: text, tag: m.id + ":" + e.id }); } catch {}
}
$("notif").onclick = async () => {
  try { const p = await Notification.requestPermission(); $("notif").textContent = p === "granted" ? "Varsler på" : "Varsler avslått"; }
  catch { $("notif").textContent = "Varsler ikke støttet"; }
};
try { if (Notification.permission === "granted") $("notif").textContent = "Varsler på"; } catch { $("notif").hidden = true; }

// ---------- tegning: samlet i én frame, og bare det som er endret ----------
let pending = false;
function schedule() { if (pending) return; pending = true; requestAnimationFrame(() => { pending = false; const t0 = performance.now(); renderList(); renderDetail(); renderBanner(); (S.timing.render ||= []).push(+(performance.now() - t0).toFixed(1)); }); }
// Tegner bare kampvisningen med en gang (brukes ved navigasjon); listen følger i neste frame.
function renderNow() { const t0 = performance.now(); renderDetail(); (S.timing.detail ||= []).push(+(performance.now() - t0).toFixed(1)); }
const setHTML = (el, html) => { if (el._h !== html) { el.innerHTML = html; el._h = html; } };

function renderBanner() {
  const b = $("banner"), now = Date.now(), anyLive = allMatches().some(m => isLive(m) && m.day === ymd(S.day));
  let msg = "";
  if (S.failingSince && now - S.failingSince > 15000) msg = `Forbindelsen til ESPN er brutt${S.lastError ? " (" + S.lastError + ")" : ""}. Viser data fra ${S.lastOk ? hms(S.lastOk) : "—"}. Prøver igjen automatisk.`;
  else if (anyLive && S.lastOk && now - S.lastOk > STALE_MS) msg = `Live-data er forsinket: siste svar fra ESPN ${hms(S.lastOk)}.`;
  else if (!navigator.onLine) msg = "Du er frakoblet. Live-data oppdateres når nettet er tilbake.";
  b.textContent = msg; b.classList.toggle("on", !!msg);
  const live = anyLive ? " · live hvert 5. s" : "";
  $("src").textContent = S.lastOk ? `ESPN · ${hms(S.lastOk)}${live}` : "Kobler til ESPN …";
}

function renderList() {
  let ms = [...dayMap().values()];
  if (S.filter === "live") ms = ms.filter(isLive);
  if (S.filter === "fol") ms = ms.filter(followed);
  if (!ms.length) { setHTML($("list"), `<div class="none">${S.filter === "live" ? "Ingen kamper pågår nå." : S.filter === "fol" ? "Du følger ingen kamper denne dagen. Trykk ☆ på en kamp." : S.lastOk ? "Ingen kamper denne dagen." : "Henter kamper …"}</div>`); return; }
  const groups = new Map();
  for (const m of ms.sort((a, b) => a.start - b.start)) { if (!groups.has(m.lgName)) groups.set(m.lgName, []); groups.get(m.lgName).push(m); }
  const order = LEAGUES.map(l => l[1]);
  const sortedGroups = [...groups].sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0]));
  S.order = sortedGroups.flatMap(([, list]) => list.map(m => m.id));
  setHTML($("list"), sortedGroups.map(([name, list]) => `<div class="lg"><h2>${esc(name)}</h2>${list.map(row).join("")}</div>`).join(""));
  for (const m of ms) if (m.flash) m.flash = "";
}
const row = m => {
  const live = isLive(m), sc = v => v === null ? "" : esc(v), f = followed(m);
  return `<a class="m ${live ? "in" : ""} ${S.sel === m.id ? "sel" : ""} ${m.flash ? "flash" : ""}" href="#m-${esc(m.id)}" data-id="${esc(m.id)}" aria-label="${esc(m.home.name + " mot " + m.away.name)}">
    <span class="st ${live ? "live" : ""}" ${m.state === "in" ? `data-clock="${esc(m.id)}"` : ""}>${esc(clockText(m))}</span>
    <span class="teams"><div><span class="n">${esc(m.home.name)}</span></div><div><span class="n">${esc(m.away.name)}</span></div></span>
    <span class="sc"><div>${sc(m.home.score)}</div><div>${sc(m.away.score)}</div></span>
    <button class="star" data-star="${esc(m.id)}" aria-pressed="${f}" aria-label="Følg kampen">${f ? "★" : "☆"}</button>${oddsRow(m)}</a>`;
};

const PICKS = [["h", "H", "1"], ["u", "U", "X"], ["b", "B", "2"]];
const BET = { green: "🟢", yellow: "🟡", red: "" };
function oddsRow(m, big) {
  const t = findTip(S.tips, m); if (!t) return "";
  const hit = tipHit(t, m), names = { H: t.hs || t.home, U: "Uavgjort", B: t.as || t.away };
  const cells = PICKS.map(([k, P, lab]) => `<span class="o ${(t.pick || []).includes(P) ? "pick" : ""}">${big ? `<i>${esc(names[P])}</i>` : `<i>${lab}</i>`}<b>${esc(t[k] || "–")}</b></span>`).join("");
  const res = hit === null ? "" : `<span class="hit ${hit ? "yes" : "no"}">${hit ? "✓ Tips inn" : "✕ Bom"}</span>`;
  const bet = t.bet ? `<span class="bet">${BET[t.status] || ""} ${esc(t.bet)}</span>` : "";
  return `<div class="odds ${big ? "big" : ""}">${cells}${res || bet}</div>`;
}

const ICON = { goal: ["goal", "⚽"], "pen-goal": ["goal", "P"], "own-goal": ["goal", "S"], yellow: ["yellow", ""], red: ["red", ""], var: ["var", "VAR"], "var-cancel": ["var", "VAR"], "pen-miss": ["miss", "✕"], sub: ["sub", "⇄"] };
function evRow(e, m, fresh) {
  if (e.kind === "phase") return `<li class="ph">${esc(e.text)}</li>`;
  const [cls, ic] = ICON[e.kind] || ["", "•"], away = e.team && e.team === m.away.name;
  let main = esc(e.player || e.text), sub = "";
  if (e.kind === "goal" || e.kind === "pen-goal") sub = e.assist ? "Assist: " + esc(e.assist) : e.kind === "pen-goal" ? "Straffe" : "";
  if (e.kind === "own-goal") sub = "Selvmål";
  if (e.kind === "var-cancel") { main = "Mål annullert"; sub = esc(e.var); }
  if (e.kind === "var") { main = "VAR"; sub = esc(e.var); }
  if (e.kind === "pen-miss") sub = "Straffebom";
  if (e.kind === "sub") { main = "Inn: " + esc(e.player || "?"); sub = e.out ? "Ut: " + esc(e.out) : "Bytte"; }
  return `<li class="${cls} ${away ? "away" : ""} ${fresh ? "new" : ""}"><span class="min">${esc(e.minute)}</span><span class="ic">${ic}</span><span>${main}${sub ? `<small>${sub}</small>` : ""}</span></li>`;
}

// Markeder: modellens sannsynlighet, rettferdig odds, Norsk Tippings odds (før avspark) og verdi.
const pct = p => (p * 100).toFixed(0) + " %";
function marketsBox(m, t) {
  const L = liveMarkets(t, m, m.reds); if (!L) return "";
  const { P } = L, pre = m.state === "pre", mk = Object.fromEntries((t.markets || []).map(x => [x.label, x.odds]));
  const H = t.hs || t.home, B = t.as || t.away;
  const rows = [
    ["Kampresultat", H, P.H, pre && t.h], ["", "Uavgjort", P.U, pre && t.u], ["", B, P.B, pre && t.b],
    ["Dobbelsjanse", "1X", P["1X"]], ["", "X2", P.X2], ["", "12", P["12"]],
    ["Begge scorer", "Ja", P.btts, pre && mk["Begge: Ja"]], ["", "Nei", 1 - P.btts, pre && mk["Begge: Nei"]],
    ["Mål", "Over 1,5", P.o15], ["", "Over 2,5", P.o25, pre && mk["Over 2,5"]], ["", "Under 2,5", 1 - P.o25, pre && mk["Under 2,5"]], ["", "Over 3,5", P.o35],
    ...(m.state === "post" ? [] : [["Neste mål", H, P.nextH], ["", "Ingen flere", P.nextNone], ["", B, P.nextB]]),
  ];
  const tr = rows.map(([g, lab, p, odds]) => { const v = odds ? valueOf(p, odds) : null;
    return `<tr class="${g ? "g" : ""}"><td>${esc(g)}</td><td>${esc(lab)}</td><td>${pct(p)}</td><td>${p > 0.005 ? (1 / p).toFixed(2).replace(".", ",") : "–"}</td><td>${odds ? esc(odds) : "–"}</td><td class="${v === null ? "" : v > 0 ? "pos" : "neg"}">${v === null ? "–" : (v > 0 ? "+" : "") + (v * 100).toFixed(0) + " %"}</td><td>${esc(riskOf(p))}</td></tr>`; }).join("");
  const why = m.state === "pre" ? "Før avspark: modellen bygger på Norsk Tippings odds uten margin."
    : `Spilt ca. ${Math.round(L.played)} min · stilling ${m.home.score}–${m.away.score}${m.reds.home || m.reds.away ? ` · rødt kort: ${m.reds.home}–${m.reds.away}` : ""}. Gjenstående forventede mål ${L.lh.toFixed(2).replace(".", ",")} – ${L.la.toFixed(2).replace(".", ",")}.`;
  return `<h3>Markeder ${m.state === "in" || m.state === "half" ? "(live)" : ""}</h3>
    <div class="scroll"><table class="mt"><thead><tr><th></th><th>Utfall</th><th>Sanns.</th><th>Rettferdig</th><th>NT-odds</th><th>Verdi</th><th>Risiko</th></tr></thead><tbody>${tr}</tbody></table></div>
    <p class="note">${esc(why)} Sannsynlighet er modellens anslag, ikke en garanti. Verdi vises bare med Norsk Tippings odds før avspark; live-odds hentes ikke, så sammenlign «Rettferdig» med oddsen du ser på Oddsen.</p>`;
}

function tipBox(m) {
  const t = findTip(S.tips, m); if (!t) return "";
  const url = /^https:\/\/www\.norsk-tipping\.no\//.test(t.url || "") ? t.url : "";
  return `<h3>Odds (Norsk Tipping) og mitt tips</h3>${oddsRow(m, true)}
    <p class="tip">Mitt tips: <b>${esc(t.tip || "–")}</b>${t.bet ? ` · Bet: ${BET[t.status] || ""} ${esc(t.bet)}` : " · Ingen verdi-bet"}</p>
    ${url ? `<a class="nt" href="${esc(url)}" target="_blank" rel="noopener">Åpne på Oddsen</a>` : ""}
    ${marketsBox(m, t)}`;
}

// Forrige/neste kamp i samme rekkefølge som listen, rundt i ring.
const near = (id, d) => { const o = S.order || [], i = o.indexOf(id); return o.length > 1 && i >= 0 ? o[(i + d + o.length) % o.length] : null; };
const nb = (d, m) => { const id = near(m.id, d); return id ? `<a class="nb" href="#m-${esc(id)}" data-go="${esc(id)}" aria-label="${d > 0 ? "Neste kamp" : "Forrige kamp"}">${d > 0 ? "›" : "‹"}</a>` : ""; };
function go(d) { const id = near(S.sel, d); if (id) { flashNav(d); location.hash = "m-" + id; } }
function flashNav(d) { const el = document.querySelector(`.pager .nb[aria-label="${d > 0 ? "Neste kamp" : "Forrige kamp"}"]`); if (el) { el.classList.add("hit"); setTimeout(() => el.classList.remove("hit"), 150); } }
function renderDetail() {
  const m = find(S.sel), box = $("detail");
  document.body.classList.toggle("open", !!m);
  if (!m) { setHTML(box, `<div class="empty">Velg en kamp for tidslinje og statistikk.</div>`); return; }
  const d = S.details.get(m.id), live = isLive(m), sc = v => v === null ? "–" : esc(v);
  const fb = (key, id, label) => `<button data-fol="${key}:${esc(id)}" aria-pressed="${S.follow[key].includes(id)}">${S.follow[key].includes(id) ? "★" : "☆"} ${esc(label)}</button>`;
  const stats = d ? STATS.map(([k, label, fmt]) => {
    const a = d.stats.home[k], b = d.stats.away[k];
    if (a === undefined && b === undefined) return k === "expectedGoals" ? `<div><span class="lab">xG: ikke tilgjengelig fra kilden</span></div>` : "";
    const x = parseFloat(a) || 0, y = parseFloat(b) || 0, p = x + y ? (x / (x + y)) * 100 : 50, f = fmt || (v => v);
    return `<div><span class="lab">${esc(label)}</span><span>${esc(f(a ?? "0"))}</span><span class="bars"><i style="width:${p.toFixed(1)}%"></i><i style="width:${(100 - p).toFixed(1)}%"></i></span><span>${esc(f(b ?? "0"))}</span></div>`;
  }).join("") : "";
  const status = m.state === "pre" ? "Ikke startet · " + hm(m.start) : m.state === "half" ? "Pause" : m.state === "in" ? "LIVE" : "Avsluttet";
  setHTML(box, `
    <a class="back" href="#">← Alle kamper</a>
    <nav class="pager" aria-label="Bytt kamp">${nb(-1, m)}<span class="pos">${S.order.indexOf(m.id) + 1} / ${S.order.length}</span>${nb(1, m)}</nav>
    <div class="score"><span class="tn">${esc(m.home.name)}</span><span class="big">${sc(m.home.score)}–${sc(m.away.score)}</span><span class="tn">${esc(m.away.name)}</span>
      <span class="ss ${live ? "live" : ""}">${esc(status)} ${m.state === "in" ? `<b data-clock="${esc(m.id)}">${esc(clockText(m))}</b>` : ""}</span></div>
    <div class="fol">${fb("m", m.id, "Følg kampen")}${fb("t", m.home.id, m.home.short)}${fb("t", m.away.id, m.away.short)}</div>
    <h3>Hendelser</h3>
    ${d ? (d.events.length ? `<ul class="tl">${d.events.map(e => evRow(e, m, Date.now() - (S.newAt.get(e.id) || 0) < 60000)).join("")}</ul>` : `<div class="empty" style="padding:12px 0">Ingen hendelser ennå.</div>`) : m.state === "pre" ? `<div class="empty" style="padding:12px 0">Kampen har ikke startet.</div>` : `<div class="empty" style="padding:12px 0">Henter …</div>`}
    ${stats ? `<h3>Statistikk</h3><div class="stats">${stats}</div>` : ""}
    ${tipBox(m)}
    <p class="note">Kilde: ESPN${d ? " · kampside hentet " + hms(d.at) : ""}. Kun til personlig bruk.</p>`);
}

// Klokkene oppdateres hvert sekund uten å tegne siden på nytt.
setInterval(() => { for (const el of document.querySelectorAll("[data-clock]")) { const m = find(el.dataset.clock); if (m) { const t = clockText(m); if (el.textContent !== t) el.textContent = t; } } }, 1000);

// ---------- navigasjon: #m-ID åpner en kamp; tilbake-knappen virker ----------
function route() {
  const id = (location.hash.match(/^#m-(\d+)$/) || [])[1] || null;
  S.sel = id; schedule();
  if (id) { if (!S.details.has(id) || isLive(find(id) || {})) detail(id); if (innerWidth < 900) $("detail").scrollTo(0, 0);
    // Forhåndslast nabokampene, så neste/forrige vises med en gang.
    for (const n of [near(id, 1), near(id, -1)]) if (n && !S.details.has(n) && (find(n) || {}).state !== "pre") detail(n); }
  else S.navT = 0;
  if (S.navT) { const t0 = S.navT; S.navT = 0; requestAnimationFrame(() => (S.timing.nav = S.timing.nav || []).push(performance.now() - t0)); }
}
addEventListener("hashchange", route);
// Tegn kampen straks ved trykk: ikke vent på hashchange-runden.
document.addEventListener("click", e => { const a = e.target.closest("a[href^='#m-']"); if (!a || e.defaultPrevented || e.target.closest("[data-star]")) return;
  e.preventDefault(); S.navT = performance.now(); if (location.hash !== a.getAttribute("href")) { history.pushState(null, "", a.getAttribute("href")); route(); renderNow(); } });
addEventListener("popstate", route);
// Sveip i kampvisningen: venstre = neste kamp, høyre = forrige. Piltaster på tastatur.
let sw = null;
$("detail").addEventListener("touchstart", e => { const t = e.touches[0]; sw = { x: t.clientX, y: t.clientY, t: Date.now() }; }, { passive: true });
$("detail").addEventListener("touchend", e => { if (!sw || !S.sel) return; const t = e.changedTouches[0], dx = t.clientX - sw.x, dy = t.clientY - sw.y;
  if (Math.abs(dx) > 60 && Math.abs(dx) > 1.5 * Math.abs(dy) && Date.now() - sw.t < 600 && !e.target.closest(".scroll")) { S.navT = performance.now(); go(dx < 0 ? 1 : -1); } sw = null; }, { passive: true });
addEventListener("keydown", e => { if (!S.sel || e.target.closest("input,textarea")) return;
  if (e.key === "ArrowRight") { S.navT = performance.now(); go(1); } else if (e.key === "ArrowLeft") { S.navT = performance.now(); go(-1); } else if (e.key === "Escape") location.hash = ""; });
$("list").addEventListener("click", e => {
  const star = e.target.closest("[data-star]");
  if (star) { e.preventDefault(); e.stopPropagation(); toggle("m", star.dataset.star); }
});
// Forhåndslast kampsiden når fingeren treffer raden (før klikket er ferdig).
$("list").addEventListener("pointerdown", e => { const r = e.target.closest(".m"); if (r && !e.target.closest("[data-star]") && !S.details.has(r.dataset.id)) detail(r.dataset.id); });
$("detail").addEventListener("click", e => { const b = e.target.closest("[data-fol]"); if (b) { const [k, id] = b.dataset.fol.split(":"); toggle(k, id); } });
function toggle(k, id) { const a = S.follow[k], i = a.indexOf(id); i < 0 ? a.push(id) : a.splice(i, 1); save("ls.follow", S.follow); schedule(); }
const tab = (ids, cur) => ids.forEach(([id, v]) => $(id).setAttribute("aria-pressed", v === cur));
const FIL = [["f-all", "all"], ["f-live", "live"], ["f-fol", "fol"]], DAYS = [["d--1", -1], ["d-0", 0], ["d-1", 1]];
FIL.forEach(([id, v]) => $(id).onclick = () => { S.filter = v; tab(FIL, v); schedule(); });
// Dagbytte: vis mellomlageret straks, oppdater i bakgrunnen.
DAYS.forEach(([id, v]) => $(id).onclick = () => { S.day = v; tab(DAYS, v); schedule(); const d = S.days.get(ymd(v)); if (!d || !d.size || Date.now() - [...d.values()][0].at > 60000) fullSweep(); });

// ---------- start ----------
// 1) Tegn siste kjente kampliste med en gang (merket med tid), 2) hent ferske data liga for liga.
for (const off of [-1, 0, 1]) { const k = ymd(off), c = load("ls.day." + k, null); if (Array.isArray(c)) S.days.set(k, new Map(c.map(m => [m.id, m]))); }
S.timing.start = performance.now();
route(); loadTips();
fullSweep().then(() => { S.timing.firstFull = Math.round(performance.now() - S.timing.start); detailLoop(); sweep(LEAGUES, ymd(-1)); sweep(LEAGUES, ymd(1)); });
setInterval(loadTips, 300000);
setInterval(fullSweep, FULL_MS);
setInterval(() => { if (S.failingSince) fullSweep(); }, 15000);
setInterval(liveSweep, LIVE_MS);
setInterval(detailLoop, DETAIL_MS);
setInterval(renderBanner, 5000);
addEventListener("online", () => { fullSweep(); renderBanner(); }); addEventListener("offline", renderBanner);
document.addEventListener("visibilitychange", () => { if (!document.hidden) { liveSweep(); detailLoop(); } });
S.run = () => fullSweep().then(detailLoop);
window.__ls = S; // for testene
}
