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
      clock: st.displayClock || "", detail: st.type?.shortDetail || "", statusName: st.type?.name || "",
      home, away,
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
