// Your Mum's Advent API on Cloudflare Workers.
// The page itself is on GitHub Pages; it calls these endpoints in the background:
//   GET  /api/ratings?site=...   -> [{ day, vote, n }]
//   POST /api/rate      { site, day, vote, prev }
//   POST /api/submit    { site, text (or joke), name }
//   POST /api/visit     { site, vid }   one row per site, date and visitor; n counts page views
//   GET  /api/stats     everything the /dashboard page shows (needs the DASHBOARD_KEY secret if one is set)
// Each calendar ("site") has its own tables. No site means the original "mum" calendar.
// Tables are created automatically on first use.

const ALLOWED_ORIGINS = [
  "https://advent.woollgar.co.uk",
  "http://advent.woollgar.co.uk", // until GitHub's HTTPS certificate is ready
  "https://gpw111.github.io"
];
const SITES = {
  mum:   { ratings: "ratings",       submissions: "submissions",       votes: ["groan", "heh", "howl"] },
  sonic: { ratings: "ratings_sonic", submissions: "submissions_sonic", votes: ["knew", "noway", "blown"] },
  kpop:  { ratings: "ratings_kpop",  submissions: "submissions_kpop",  votes: ["knew", "noway", "blown"] },
  bakeoff: { ratings: "ratings_bakeoff", submissions: "submissions_bakeoff", votes: ["knew", "noway", "blown"] },
  pokemon: { ratings: "ratings_pokemon", submissions: "submissions_pokemon", votes: ["knew", "noway", "blown"] },
  boobs:   { ratings: "ratings_boobs",   submissions: "submissions_boobs",   votes: ["knew", "noway", "blown"] },
  cranes:  { ratings: "ratings_cranes",  submissions: "submissions_cranes",  votes: ["knew", "noway", "blown"] },
  genz:    { ratings: "ratings_genz",    submissions: "submissions_genz",    votes: ["knew", "noway", "blown"] },
  millennial: { ratings: "ratings_millennial", submissions: "submissions_millennial", votes: ["knew", "noway", "blown"] }
};
const SCHEMA = Object.values(SITES).flatMap(t => [
  "CREATE TABLE IF NOT EXISTS " + t.ratings + " (day INTEGER NOT NULL, vote TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, vote))",
  "CREATE TABLE IF NOT EXISTS " + t.submissions + " (id INTEGER PRIMARY KEY AUTOINCREMENT, joke TEXT NOT NULL, name TEXT, created TEXT NOT NULL)"
]).concat([
  "CREATE TABLE IF NOT EXISTS visits (site TEXT NOT NULL, date TEXT NOT NULL, vid TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (site, date, vid))"
]);
const siteOf = v => (typeof v === "string" && Object.hasOwn(SITES, v)) ? SITES[v] : (v == null || v === "" ? SITES.mum : null);
const siteKey = v => (typeof v === "string" && Object.hasOwn(SITES, v)) ? v : (v == null || v === "" ? "mum" : null);
let ready = false;

function cors(request) {
  const origin = request.headers.get("Origin");
  const h = { "Vary": "Origin" };
  if (origin && ALLOWED_ORIGINS.includes(origin)) {
    h["Access-Control-Allow-Origin"] = origin;
    h["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS";
    h["Access-Control-Allow-Headers"] = "Content-Type, X-Dashboard-Key";
    h["Access-Control-Max-Age"] = "86400";
  }
  return h;
}

async function init(db) {
  if (ready) return;
  await db.batch(SCHEMA.map(s => db.prepare(s)));
  ready = true;
}

async function readBody(request) {
  try { return await request.json(); } catch { return null; }
}

async function handle(request, env, url) {
  if (url.pathname === "/" || url.pathname === "/api") return { status: 200, data: { ok: true, service: "Your Mum's Advent API" } };
  if (!env.DB) return { status: 503, data: { error: "Database not connected" } };
  await init(env.DB);

  if (url.pathname === "/api/ratings" && request.method === "GET") {
    const site = siteOf(url.searchParams.get("site"));
    if (!site) return { status: 400, data: { error: "Unknown site" } };
    const { results } = await env.DB.prepare("SELECT day, vote, n FROM " + site.ratings).all();
    return { status: 200, data: results };
  }

  if (url.pathname === "/api/rate" && request.method === "POST") {
    const b = await readBody(request);
    const site = siteOf(b && b.site);
    const day = Number(b && b.day), vote = b && b.vote, prev = b && b.prev;
    if (!site || !Number.isInteger(day) || day < 1 || day > 24 || !site.votes.includes(vote)) return { status: 400, data: { error: "Bad request" } };
    const stmts = [env.DB.prepare(
      "INSERT INTO " + site.ratings + " (day, vote, n) VALUES (?1, ?2, 1) ON CONFLICT(day, vote) DO UPDATE SET n = n + 1"
    ).bind(day, vote)];
    if (site.votes.includes(prev) && prev !== vote) {
      stmts.push(env.DB.prepare("UPDATE " + site.ratings + " SET n = MAX(n - 1, 0) WHERE day = ?1 AND vote = ?2").bind(day, prev));
    }
    await env.DB.batch(stmts);
    return { status: 200, data: { ok: true } };
  }

  if (url.pathname === "/api/submit" && request.method === "POST") {
    const b = await readBody(request);
    const site = siteOf(b && b.site);
    if (!site) return { status: 400, data: { error: "Unknown site" } };
    const text = String((b && (b.text || b.joke)) || "").trim().slice(0, 280);
    const name = String((b && b.name) || "").trim().slice(0, 40);
    if (text.length < 3) return { status: 400, data: { error: "Too short" } };
    await env.DB.prepare("INSERT INTO " + site.submissions + " (joke, name, created) VALUES (?1, ?2, datetime('now'))").bind(text, name).run();
    return { status: 200, data: { ok: true } };
  }

  if (url.pathname === "/api/visit" && request.method === "POST") {
    const b = await readBody(request);
    const key = siteKey(b && b.site);
    const vid = String((b && b.vid) || "");
    if (!key || !/^[A-Za-z0-9-]{8,64}$/.test(vid)) return { status: 400, data: { error: "Bad request" } };
    await env.DB.prepare(
      "INSERT INTO visits (site, date, vid, n) VALUES (?1, date('now'), ?2, 1) ON CONFLICT(site, date, vid) DO UPDATE SET n = n + 1"
    ).bind(key, vid).run();
    return { status: 200, data: { ok: true } };
  }

  if (url.pathname === "/api/stats" && request.method === "GET") {
    if (env.DASHBOARD_KEY && request.headers.get("X-Dashboard-Key") !== env.DASHBOARD_KEY) {
      return { status: 401, data: { error: "Key needed" } };
    }
    const keys = Object.keys(SITES);
    const q = [env.DB.prepare("SELECT site, date, COUNT(*) AS visitors, SUM(n) AS views FROM visits GROUP BY site, date ORDER BY date")];
    for (const k of keys) q.push(env.DB.prepare("SELECT day, vote, n FROM " + SITES[k].ratings));
    for (const k of keys) q.push(env.DB.prepare("SELECT id, joke, name, created FROM " + SITES[k].submissions + " ORDER BY created DESC LIMIT 500"));
    const res = await env.DB.batch(q);
    const totals = await env.DB.prepare("SELECT site, COUNT(DISTINCT vid) AS visitors FROM visits GROUP BY site").all();
    const all = await env.DB.prepare("SELECT COUNT(DISTINCT vid) AS visitors FROM visits").first();
    const ratings = {}, submissions = [];
    keys.forEach((k, i) => {
      ratings[k] = res[1 + i].results;
      for (const r of res[1 + keys.length + i].results) submissions.push({ site: k, ...r });
    });
    submissions.sort((a, b) => String(b.created).localeCompare(String(a.created)));
    const votes = Object.fromEntries(keys.map(k => [k, SITES[k].votes]));
    return { status: 200, data: { sites: keys, votes, visits: res[0].results, uniques: totals.results, allVisitors: (all && all.visitors) || 0, ratings, submissions } };
  }

  return { status: 404, data: { error: "Not found" } };
}

export default {
  async fetch(request, env) {
    const headers = cors(request);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
    let out;
    try {
      out = await handle(request, env, new URL(request.url));
    } catch (e) {
      out = { status: 500, data: { error: "Server error" } };
    }
    return Response.json(out.data, { status: out.status, headers: { ...headers, "Cache-Control": "no-store" } });
  }
};
