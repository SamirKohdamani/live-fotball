// Datakilde: ESPNs åpne JSON for fotball (site.api.espn.com). Ingen nøkkel, CORS åpen, hurtigbuffer ca. 5 s.
// Bare til personlig, ikke-kommersiell bruk. Filen er ren logikk (ingen DOM), så den kan testes i Node.

export const BASE = "https://site.api.espn.com/apis/site/v2/sports/soccer/";

export const LEAGUES = [
  ["eng.1", "Premier League"], ["eng.2", "Championship"], ["esp.1", "La Liga"], ["ita.1", "Serie A"],
  ["ger.1", "Bundesliga"], ["fra.1", "Ligue 1"], ["por.1", "Primeira Liga"], ["ned.1", "Eredivisie"],
  ["bel.1", "Belgia"], ["sco.1", "Skottland"], ["nor.1", "Eliteserien"], ["uefa.champions", "Champions League"],
  ["uefa.europa", "Europa League"], ["uefa.europa.conf", "Conference League"],
];

export const scoreboardUrl = (lg, ymd) => `${BASE}${lg}/scoreboard?dates=${ymd}`;
export const summaryUrl = (lg, id) => `${BASE}${lg}/summary?event=${encodeURIComponent(id)}`;

// ESPN-status til våre fire: pre (ikke startet), in (pågår), half (pause), post (slutt).
export function stateOf(status) {
  const t = status?.type || {};
  if (t.name === "STATUS_HALFTIME") return "half";
  if (t.state === "in") return "in";
  if (t.state === "post") return "post";
  return "pre";
}

const side = c => ({
  id: String(c?.team?.id ?? ""), name: c?.team?.displayName ?? "?", short: c?.team?.shortDisplayName ?? c?.team?.displayName ?? "?",
  score: c?.score === undefined || c?.score === "" ? null : Number(c.score),
});

export function parseScoreboard(json, lg, lgName) {
  return (Array.isArray(json?.events) ? json.events : []).map(e => {
    const comp = e.competitions?.[0] || {}, cs = comp.competitors || [], st = comp.status || e.status || {};
    const home = side(cs.find(c => c.homeAway === "home")), away = side(cs.find(c => c.homeAway === "away"));
    if (stateOf(st) === "pre") home.score = away.score = null; // ESPN sender 0–0 før avspark
    return {
      id: String(e.id), lg, lgName, start: Date.parse(e.date), state: stateOf(st),
      clock: st.displayClock || "", clockSec: Number(st.clock) || 0, period: Number(st.period) || 0, detail: st.type?.shortDetail || "", statusName: st.type?.name || "",
      home, away,
      // Mål og kort fra scoreboard: brukes til å se at noe har skjedd uten å hente hele kampsiden.
      sig: (comp.details || []).length,
      reds: { home: (comp.details || []).filter(d => d.redCard && String(d.team?.id) === home.id).length, away: (comp.details || []).filter(d => d.redCard && String(d.team?.id) === away.id).length },
    };
  });
}

// Hendelsestype fra ESPNs type-streng.
export function kindOf(type) {
  const t = String(type || "");
  if (t === "own-goal") return "own-goal";
  if (t === "penalty---scored") return "pen-goal";
  if (t === "penalty---missed" || t === "penalty---saved") return "pen-miss";
  if (t.startsWith("goal")) return "goal";
  if (t === "red-card" || t === "yellow-red-card" || t === "second-yellow-card") return "red";
  if (t === "yellow-card") return "yellow";
  if (t.startsWith("var")) return t.includes("cancelled") ? "var-cancel" : "var";
  if (t === "substitution") return "sub";
  if (t === "kickoff" || t === "halftime" || t === "start-2nd-half" || t === "end-regular-time" || t === "full-time" || t.includes("extra") || t.includes("shootout")) return "phase";
  return null; // start-delay, end-delay osv. vises ikke
}

const PHASE = { kickoff: "Avspark", halftime: "Pause", "start-2nd-half": "2. omgang starter", "end-regular-time": "Full tid", "full-time": "Slutt" };
const minuteOf = p => p?.clock?.displayValue || "";
const sortKey = p => (p?.period?.number ?? 0) * 100000 + (p?.clock?.value ?? 0);

function toEvent(p) {
  const kind = kindOf(p?.type?.type);
  if (!kind || !p?.id) return null;
  const who = (p.participants || []).map(x => x?.athlete?.displayName).filter(Boolean);
  const isGoal = kind === "goal" || kind === "pen-goal" || kind === "own-goal";
  // ESPN legger målscorer først og assist som nummer to når teksten sier "Assisted by".
  const assist = isGoal && kind !== "own-goal" && /Assisted by/i.test(p.text || "") ? who[1] || "" : "";
  return {
    id: String(p.id), kind, minute: minuteOf(p), order: sortKey(p), team: p.team?.displayName || "",
    player: who[0] || "", assist, out: kind === "sub" ? who[1] || "" : "", text: kind === "phase" ? PHASE[p.type.type] || p.type.text || "" : p.text || p.type?.text || "",
    var: kind.startsWith("var") ? String(p.text || "").replace(/^VAR Decision:\s*/i, "") : "",
  };
}

// Kamphendelser fra keyEvents og VAR fra commentary, uten dubletter (samme id), i rekkefølge.
export function parseSummary(json) {
  const plays = [...(json?.keyEvents || []), ...(json?.commentary || []).map(c => c.play).filter(p => p && String(p.type?.type || "").startsWith("var"))];
  const byId = new Map();
  for (const p of plays) { const e = toEvent(p); if (e && !byId.has(e.id)) byId.set(e.id, e); }
  const events = [...byId.values()].sort((a, b) => a.order - b.order);
  const teams = json?.boxscore?.teams || [];
  const statsOf = t => Object.fromEntries((t?.statistics || []).map(s => [s.name, s.displayValue]));
  const homeT = teams.find(t => t.homeAway === "home") || teams[0], awayT = teams.find(t => t.homeAway === "away") || teams[1];
  return { events, stats: { home: statsOf(homeT), away: statsOf(awayT) } };
}

export const STATS = [
  ["possessionPct", "Ballbesittelse", v => v + " %"], ["expectedGoals", "xG"], ["totalShots", "Skudd"], ["shotsOnTarget", "Skudd på mål"],
  ["wonCorners", "Cornere"], ["foulsCommitted", "Frispark mot"], ["offsides", "Offside"], ["yellowCards", "Gule kort"],
  ["redCards", "Røde kort"], ["saves", "Redninger"],
];

// Hendelser som ikke er sett før. Første gang en kamp lastes, regnes alt som sett: ingen varsel om historikk.
export function freshEvents(seen, events, first) {
  const out = [];
  for (const e of events) if (!seen.has(e.id)) { seen.add(e.id); if (!first) out.push(e); }
  return out;
}

// Én linje til et varsel. Mål: scorer og assist.
export function headline(e, m) {
  const score = m && m.home.score !== null ? ` ${m.home.short} ${m.home.score}–${m.away.score} ${m.away.short}` : "";
  switch (e.kind) {
    case "goal": case "pen-goal": return `⚽ MÅL ${e.minute} ${e.player}${e.kind === "pen-goal" ? " (straffe)" : ""}${e.assist ? ", assist " + e.assist : ""}.${score}`;
    case "own-goal": return `⚽ Selvmål ${e.minute} ${e.player}.${score}`;
    case "var-cancel": return `🖥 VAR ${e.minute}: mål annullert. ${e.var}`;
    case "var": return `🖥 VAR ${e.minute}: ${e.var}`;
    case "red": return `🟥 Rødt kort ${e.minute} ${e.player} (${e.team})`;
    case "pen-miss": return `❌ Straffebom ${e.minute} ${e.player}`;
    case "yellow": return `🟨 Gult kort ${e.minute} ${e.player}`;
    default: return e.text;
  }
}
export const NOTIFY = new Set(["goal", "pen-goal", "own-goal", "var-cancel", "var", "red", "pen-miss"]);

// ---------- odds og tips (tips.json, samme data som widgeten) ----------
const norm = s => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\b(fc|afc|cf|sc)\b/g, "").replace(/[^a-z0-9]/g, "");
const sameDay = (a, b) => Math.abs(a - b) < 6 * 36e5;
// Finner tipset til en ESPN-kamp: samme liga, hjemmelag som matcher, avspark innen 6 timer.
export function findTip(tips, m) {
  if (!Array.isArray(tips)) return null;
  const h = norm(m.home.name), hs = norm(m.home.short);
  return tips.find(t => t.lg === m.lg && sameDay(Date.parse(t.kickoff), m.start) &&
    [norm(t.espn), norm(t.home)].some(x => x && (x === h || x === hs || h.includes(x) || x.includes(h)))) || null;
}
// Ble tipset riktig? H/U/B mot sluttresultatet. null før kampen er ferdig.
export function tipHit(t, m) {
  if (!t || m.state !== "post" || m.home.score === null) return null;
  const r = m.home.score > m.away.score ? "H" : m.home.score < m.away.score ? "B" : "U";
  return (t.pick || []).includes(r);
}

// ---------- kampmodell (Poisson) for live-sannsynligheter ----------
// Forventede mål for hvert lag tilpasses Norsk Tippings H/U/B-odds før kampen (marginen fjernes).
// Underveis: gjenstående forventede mål = lambda × gjenstående andel av ca. 95 minutter, pluss stillingen nå.
// Rødt kort: laget som får det, scorer 30 % mindre, motstanderen 20 % mer for resten av kampen.
const fact = n => { let f = 1; for (let i = 2; i <= n; i++) f *= i; return f; };
const pois = (k, l) => Math.exp(-l) * l ** k / fact(k);
const num = s => parseFloat(String(s ?? "").replace(",", "."));
function grid(lh, la, max = 10) { const g = []; for (let i = 0; i <= max; i++) for (let j = 0; j <= max; j++) g.push([i, j, pois(i, lh) * pois(j, la)]); return g; }
// Tilpasningen er dyr (~40 ms) og avhenger bare av oddsen: regn den ut én gang per oddssett.
const FIT = new Map();
export function fitLambdas(t) {
  const o = [num(t?.h), num(t?.u), num(t?.b)]; if (o.some(x => !(x > 1))) return null;
  const key = o.join("|"); if (FIT.has(key)) return FIT.get(key);
  const r = fitRaw(o); FIT.set(key, r); return r;
}
function fitRaw(o) {
  const inv = o.map(x => 1 / x), s = inv[0] + inv[1] + inv[2], P = inv.map(x => x / s);
  let best = null;
  for (let T = 1.2; T <= 4.6; T += 0.05) for (let sh = 0.12; sh <= 0.88; sh += 0.01) {
    const lh = T * sh, la = T * (1 - sh); let h = 0, d = 0, a = 0;
    for (const [i, j, p] of grid(lh, la, 8)) i > j ? h += p : i === j ? d += p : a += p;
    const err = (h - P[0]) ** 2 + (d - P[1]) ** 2 + (a - P[2]) ** 2;
    if (!best || err < best.err) best = { err, lh, la };
  }
  return { lh: best.lh, la: best.la, market: P };
}
// Minutter spilt ut fra ESPN-klokken (sekunder).
export function liveMarkets(t, m, reds = { home: 0, away: 0 }) {
  const fit = fitLambdas(t); if (!fit) return null;
  const played = m.state === "pre" ? 0 : m.state === "post" ? 95 : Math.min(94, (m.clockSec || 0) / 60);
  const left = Math.max(0, (95 - played) / 95);
  const adj = (mine, theirs) => (0.7 ** mine) * (1.2 ** theirs);
  const lh = fit.lh * left * adj(reds.home, reds.away), la = fit.la * left * adj(reds.away, reds.home);
  const H = Number(m.home.score) || 0, A = Number(m.away.score) || 0; // ESPN gir stillingen som tekst
  const P = { H: 0, U: 0, B: 0, btts: 0, o15: 0, o25: 0, o35: 0 };
  for (const [i, j, p] of grid(lh, la)) {
    const h = H + i, a = A + j, g = h + a;
    h > a ? P.H += p : h === a ? P.U += p : P.B += p;
    if (h > 0 && a > 0) P.btts += p;
    if (g > 1.5) P.o15 += p; if (g > 2.5) P.o25 += p; if (g > 3.5) P.o35 += p;
  }
  const tot = lh + la, none = Math.exp(-tot);
  P.nextH = tot ? (1 - none) * lh / tot : 0; P.nextB = tot ? (1 - none) * la / tot : 0; P.nextNone = none;
  P["1X"] = P.H + P.U; P.X2 = P.U + P.B; P["12"] = P.H + P.B;
  return { P, lh, la, played, market: fit.market };
}
// Verdi = sannsynlighet × odds − 1. Bare når oddsen er fersk (før avspark); ellers null.
export const valueOf = (p, odds) => { const o = num(odds); return o > 1 ? p * o - 1 : null; };
export const riskOf = p => p >= 0.7 ? "lav" : p >= 0.5 ? "moderat" : p >= 0.3 ? "høy" : "svært høy";
