import { LEAGUES, scoreboardUrl, summaryUrl, parseScoreboard, parseSummary, freshEvents, headline, NOTIFY, STATS, findTip, tipHit } from "./espn.js";

{
const $ = id => document.getElementById(id);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const LIVE_MS = 15000, FULL_MS = 120000, STALE_MS = 60000, TZ = "Europe/Oslo";

const S = {
  matches: new Map(),       // id -> kamp fra scoreboard
  details: new Map(),       // id -> { events, stats, at }
  seen: new Map(),          // id -> Set med hendelses-id-er som er vist
  filter: "all", day: 0, sel: null,
  lastOk: 0, failingSince: 0, lastError: "",
  newAt: new Map(),         // hendelses-id -> når den kom (uthevet i 60 s)
  alerts: [],
  tips: [], tipsAt: 0,       // odds og mine tips fra tips.json               // varsler som er vist (for testene)
  follow: load("ls.follow", { m: [], t: [] }),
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
const statusText = m => m.state === "pre" ? (m.statusName === "STATUS_POSTPONED" ? "Utsatt" : hm(m.start)) : m.state === "half" ? "Pause" : m.state === "in" ? (m.clock || "LIVE") : "Slutt";

// ---------- henting ----------
async function getJSON(url) {
  const ctrl = new AbortController(), timer = setTimeout(() => ctrl.abort(), 10000);
  try {
    const r = await fetch(url, { signal: ctrl.signal, cache: "no-store" });
    if (!r.ok) throw new Error("HTTP " + r.status);
    const j = await r.json(); ok(); return j;
  } catch (e) { fail(e); throw e; } finally { clearTimeout(timer); }
}
function ok() { S.lastOk = Date.now(); S.failingSince = 0; S.lastError = ""; }
function fail(e) { if (!S.failingSince) S.failingSince = Date.now(); S.lastError = e.name === "AbortError" ? "tidsavbrudd" : e.message; }

async function sweep(leagues) {
  const day = ymd(S.day);
  await Promise.all(leagues.map(async ([lg, name]) => {
    let j; try { j = await getJSON(scoreboardUrl(lg, day)); } catch { return; }
    for (const m of parseScoreboard(j, lg, name)) {
      const old = S.matches.get(m.id);
      m.flash = old && old.home.score !== null && (old.home.score !== m.home.score || old.away.score !== m.away.score) ? (m.home.score + m.away.score < old.home.score + old.away.score ? "down" : "up") : "";
      m.day = day; S.matches.set(m.id, m);
      if (m.flash && (followed(m) || S.sel === m.id)) detail(m.id); // hent målscorer med en gang
    }
  }));
  for (const [id, m] of S.matches) if (m.day !== day) S.matches.delete(id);
  renderList(); renderBanner();
}
const fullSweep = () => sweep(LEAGUES);
// Bare ligaer med kamper som pågår eller starter innen 15 min.
const liveSweep = () => {
  const soon = new Set([...S.matches.values()].filter(m => isLive(m) || (m.state === "pre" && m.start - Date.now() < 9e5 && Date.now() - m.start < 4 * 36e5)).map(m => m.lg));
  return soon.size ? sweep(LEAGUES.filter(([lg]) => soon.has(lg))) : Promise.resolve();
};

async function detail(id) {
  const m = S.matches.get(id); if (!m) return;
  let j; try { j = await getJSON(summaryUrl(m.lg, id)); } catch { renderBanner(); return; }
  const d = parseSummary(j), first = !S.seen.has(id), seen = S.seen.get(id) || new Set();
  S.seen.set(id, seen);
  const fresh = freshEvents(seen, d.events, first);
  d.at = Date.now(); for (const e of fresh) S.newAt.set(e.id, d.at); S.details.set(id, d); saveSeen();
  const lastGoal = fresh.filter(e => e.kind.includes("goal")).pop(); // stillingen hører bare til det siste målet
  for (const e of fresh) if (NOTIFY.has(e.kind) && (followed(m) || S.sel === id)) alertEvent(e, m, e === lastGoal);
  if (S.sel === id) renderDetail();
}
const detailLoop = async () => {
  const ids = [...S.matches.values()].filter(m => (isLive(m) || (m.state === "post" && !S.details.has(m.id) && S.sel === m.id)) && (followed(m) || S.sel === m.id)).map(m => m.id).slice(0, 8);
  for (const id of ids) await detail(id);
};

async function loadTips() {
  try { const r = await fetch("tips.json?t=" + Date.now(), { cache: "no-store" }); if (!r.ok) return;
    const j = await r.json(); S.tips = Array.isArray(j.matches) ? j.matches : []; S.tipsAt = Date.parse(j.at) || 0; renderList(); renderDetail(); } catch {}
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

// ---------- visning ----------
function renderBanner() {
  const b = $("banner"), now = Date.now(), anyLive = [...S.matches.values()].some(isLive);
  let msg = "";
  if (S.failingSince && now - S.failingSince > 20000) msg = `Datakilden (ESPN) svarer ikke${S.lastError ? " (" + S.lastError + ")" : ""}. Viser data fra ${S.lastOk ? hms(S.lastOk) : "—"}. Prøver igjen automatisk.`;
  else if (anyLive && S.lastOk && now - S.lastOk > STALE_MS) msg = `Data er forsinket: siste oppdatering ${hms(S.lastOk)}.`;
  b.textContent = msg; b.classList.toggle("on", !!msg);
  $("src").textContent = S.lastOk ? `ESPN · oppdatert ${hms(S.lastOk)}` : "Kobler til ESPN …";
}

function renderList() {
  let ms = [...S.matches.values()];
  if (S.filter === "live") ms = ms.filter(isLive);
  if (S.filter === "fol") ms = ms.filter(followed);
  if (!ms.length) { $("list").innerHTML = `<div class="none">${S.filter === "live" ? "Ingen kamper pågår nå." : S.filter === "fol" ? "Du følger ingen kamper denne dagen. Trykk ☆ på en kamp." : S.lastOk ? "Ingen kamper denne dagen." : "Henter kamper …"}</div>`; return; }
  const groups = new Map();
  for (const m of ms.sort((a, b) => a.start - b.start)) { if (!groups.has(m.lgName)) groups.set(m.lgName, []); groups.get(m.lgName).push(m); }
  const order = LEAGUES.map(l => l[1]);
  $("list").innerHTML = [...groups].sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0])).map(([name, list]) => `<div class="lg"><h2>${esc(name)}</h2>${list.map(row).join("")}</div>`).join("");
  for (const m of ms) if (m.flash) m.flash = ""; // blink bare én gang
}
const row = m => {
  const live = isLive(m), sc = v => v === null ? "" : esc(v), f = followed(m);
  return `<div class="m ${live ? "in" : ""} ${S.sel === m.id ? "sel" : ""} ${m.flash ? "flash" : ""}" data-id="${esc(m.id)}" role="button" tabindex="0" aria-label="${esc(m.home.name + " mot " + m.away.name)}">
    <span class="st ${live ? "live" : ""}">${esc(statusText(m))}</span>
    <span class="teams"><div><span class="n">${esc(m.home.name)}</span></div><div><span class="n">${esc(m.away.name)}</span></div></span>
    <span class="sc"><div>${sc(m.home.score)}</div><div>${sc(m.away.score)}</div></span>
    <button class="star" data-star="${esc(m.id)}" aria-pressed="${f}" aria-label="Følg kampen">${f ? "★" : "☆"}</button>${oddsRow(m)}</div>`;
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

function tipBox(m) {
  const t = findTip(S.tips, m); if (!t) return "";
  const mk = (t.markets || []).map(x => `<span class="mk">${esc(x.label)} <b>${esc(x.odds)}</b></span>`).join("");
  const url = /^https:\/\/www\.norsk-tipping\.no\//.test(t.url || "") ? t.url : "";
  return `<h3>Odds (Norsk Tipping) og mitt tips</h3>${oddsRow(m, true)}
    <p class="tip">Mitt tips: <b>${esc(t.tip || "–")}</b>${t.bet ? ` · Bet: ${BET[t.status] || ""} ${esc(t.bet)}` : " · Ingen verdi-bet"}</p>
    ${mk ? `<div class="mks">${mk}</div>` : ""}
    ${url ? `<a class="nt" href="${esc(url)}" target="_blank" rel="noopener">Åpne på Oddsen</a>` : ""}`;
}

function renderDetail() {
  const m = S.matches.get(S.sel), box = $("detail");
  if (!m) { box.innerHTML = `<div class="empty">Velg en kamp for tidslinje og statistikk.</div>`; return; }
  const d = S.details.get(m.id), live = isLive(m), sc = v => v === null ? "–" : esc(v);
  const fb = (key, id, label) => `<button data-fol="${key}:${esc(id)}" aria-pressed="${S.follow[key].includes(id)}">${S.follow[key].includes(id) ? "★" : "☆"} ${esc(label)}</button>`;
  const stats = d ? STATS.map(([k, label, fmt]) => {
    const a = d.stats.home[k], b = d.stats.away[k];
    if (a === undefined && b === undefined) return k === "expectedGoals" ? `<div><span class="lab">xG: ikke tilgjengelig fra kilden</span></div>` : "";
    const x = parseFloat(a) || 0, y = parseFloat(b) || 0, p = x + y ? (x / (x + y)) * 100 : 50, f = fmt || (v => v);
    return `<div><span class="lab">${esc(label)}</span><span>${esc(f(a ?? "0"))}</span><span class="bars"><i style="width:${p.toFixed(1)}%"></i><i style="width:${(100 - p).toFixed(1)}%"></i></span><span>${esc(f(b ?? "0"))}</span></div>`;
  }).join("") : "";
  box.innerHTML = `
    <div class="score"><span class="tn">${esc(m.home.name)}</span><span class="big">${sc(m.home.score)}–${sc(m.away.score)}</span><span class="tn">${esc(m.away.name)}</span>
      <span class="ss ${live ? "live" : ""}">${esc(m.state === "pre" ? "Ikke startet · " + hm(m.start) : m.state === "half" ? "Pause" : m.state === "in" ? "Pågår · " + m.clock : "Avsluttet")}</span></div>
    ${tipBox(m)}
    <div class="fol">${fb("m", m.id, "Følg kampen")}${fb("t", m.home.id, m.home.short)}${fb("t", m.away.id, m.away.short)}</div>
    <h3>Hendelser</h3>
    ${d ? (d.events.length ? `<ul class="tl">${d.events.map(e => evRow(e, m, Date.now() - (S.newAt.get(e.id) || 0) < 60000)).join("")}</ul>` : `<div class="empty" style="padding:12px 0">Ingen hendelser ennå.</div>`) : m.state === "pre" ? `<div class="empty" style="padding:12px 0">Kampen har ikke startet.</div>` : `<div class="empty" style="padding:12px 0">Henter …</div>`}
    ${stats ? `<h3>Statistikk</h3><div class="stats">${stats}</div>` : ""}
    <p class="note">Kilde: ESPN${d ? " · hentet " + hms(d.at) : ""}. Kun til personlig bruk.</p>`;
}

// ---------- hendelser i siden ----------
$("list").addEventListener("click", e => {
  const star = e.target.closest("[data-star]");
  if (star) { e.stopPropagation(); toggle("m", star.dataset.star); return; }
  const r = e.target.closest(".m"); if (r) select(r.dataset.id);
});
$("list").addEventListener("keydown", e => { const r = e.target.closest(".m"); if (r && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); select(r.dataset.id); } });
$("detail").addEventListener("click", e => { const b = e.target.closest("[data-fol]"); if (b) { const [k, id] = b.dataset.fol.split(":"); toggle(k, id); } });
function toggle(k, id) { const a = S.follow[k], i = a.indexOf(id); i < 0 ? a.push(id) : a.splice(i, 1); save("ls.follow", S.follow); renderList(); renderDetail(); }
function select(id) { S.sel = id; renderList(); renderDetail(); detail(id); }
const tab = (ids, cur) => ids.forEach(([id, v]) => $(id).setAttribute("aria-pressed", v === cur));
const FIL = [["f-all", "all"], ["f-live", "live"], ["f-fol", "fol"]], DAYS = [["d--1", -1], ["d-0", 0], ["d-1", 1]];
FIL.forEach(([id, v]) => $(id).onclick = () => { S.filter = v; tab(FIL, v); renderList(); });
DAYS.forEach(([id, v]) => $(id).onclick = () => { S.day = v; tab(DAYS, v); S.matches.clear(); renderList(); fullSweep(); });

// ---------- start ----------
loadTips(); setInterval(loadTips, 300000);
fullSweep().then(detailLoop);
setInterval(fullSweep, FULL_MS);
setInterval(() => { if (S.failingSince) fullSweep(); }, 20000); // prøv oftere når kilden er nede
setInterval(async () => { await liveSweep(); await detailLoop(); }, LIVE_MS);
setInterval(renderBanner, 5000);
document.addEventListener("visibilitychange", () => { if (!document.hidden) liveSweep().then(detailLoop); });
S.run = () => loadTips(); setInterval(loadTips, 300000);
fullSweep().then(detailLoop);
window.__ls = S; // for testene
}
