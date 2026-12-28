/**
 * SKILL QUEST — the whole backend, as one Vercel serverless function. No database.
 *
 *   GET /api/skills             → home data: featured official skills + trending skills
 *   GET /api/skills?q=<request> → plain-English search, answered live from the web:
 *       1. Gemini reads the request → search keywords + skills it knows fit   (optional: GEMINI_API_KEY)
 *       2. skills.sh (the open skills directory) is searched with those terms → real skills + install counts
 *       3. Each candidate's SKILL.md is fetched from GitHub and validated. Unverifiable results are dropped,
 *          so every card links to a real, installable skill.
 *
 * Uses no GitHub API calls at all (raw.githubusercontent.com + jsDelivr only), so there is no rate-limit wall.
 * Results are cached by Vercel's CDN.
 */
const path = require("path");
const GEMINI_KEY = process.env.GEMINI_API_KEY || "";
const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-2.5-flash";

const OFFICIAL = new Set(["anthropics", "vercel-labs", "remotion-dev", "obsidianmd", "heygen-com", "elevenlabs", "google", "microsoft", "openai", "supabase", "cloudflare", "stripe", "hashicorp", "figma", "notion", "browser-use", "google-gemini"]);
const REPO_HINT = { "K-Dense-AI/scientific-agent-skills": "research", "coreyhaines31/marketingskills": "marketing", "trailofbits/skills": "devops", "obsidianmd/obsidian-skills": "productivity", "pbakaus/impeccable": "design", "Leonxlnx/taste-skill": "design", "vercel-labs/agent-skills": "web", "mvanhorn/last30days-skill": "research", "garrytan/gstack": "devops" };
// Trusted repos searched on every query via jsDelivr file listings (no rate limit), alongside skills.sh.
const CURATED = [
  "anthropics/skills", "anthropics/claude-plugins-official", "vercel-labs/agent-skills", "heygen-com/hyperframes", "remotion-dev/skills",
  "coreyhaines31/marketingskills", "obra/superpowers", "addyosmani/agent-skills", "pbakaus/impeccable", "Leonxlnx/taste-skill",
  "wshobson/agents", "trailofbits/skills", "K-Dense-AI/scientific-agent-skills", "obsidianmd/obsidian-skills", "mvanhorn/last30days-skill",
  "vidmoat/skills", "iart-ai/motion-skills", "garrytan/gstack", "Vincentwei1021/video-shotcraft", "doorlessai/explainer-video",
];
const SKIP_PATH = /(^|\/)(node_modules|test|tests|fixtures|examples?|templates?|\.github)\//i;

// ─── Categories (shared vocabulary with the frontend) ───────────────────────
const CATEGORIES = {
  video: ["video", "videos", "remotion", "ffmpeg", "subtitle", "subtitles", "caption", "captions", "reel", "reels", "shorts", "youtube", "footage", "clip", "clips", "explainer", "motion", "animation", "animated", "cinematic", "edit", "editing", "timeline", "voiceover", "podcast", "gif", "film", "b-roll"],
  web: ["web", "website", "frontend", "react", "next.js", "nextjs", "html", "css", "tailwind", "javascript", "typescript", "artifact", "artifacts", "landing", "component", "components", "vercel", "browser", "webapp", "app"],
  design: ["design", "ui", "ux", "figma", "brand", "theme", "typography", "color", "layout", "visual", "canvas", "art", "aesthetic", "poster", "taste", "polish", "accessibility"],
  agents: ["agent", "agents", "mcp", "llm", "prompt", "prompts", "subagent", "subagents", "sdk", "multi-agent", "orchestration", "rag", "embeddings", "claude-api", "tool-use", "memory", "planning", "brainstorming"],
  research: ["research", "paper", "papers", "literature", "science", "scientific", "academic", "reddit", "trends", "citations", "study", "biology", "chemistry", "competitor", "competitors", "genomics", "protein", "bioinformatics", "molecular", "clinical", "pubmed", "arxiv", "experiment", "hypothesis"],
  automation: ["automation", "automate", "workflow", "workflows", "script", "scripts", "pipeline", "batch", "scrape", "scraping", "playwright", "testing", "cron", "n8n", "integration"],
  marketing: ["marketing", "seo", "copywriting", "copy", "cro", "conversion", "ads", "email", "growth", "social", "launch", "campaign", "pricing", "onboarding", "content"],
  data: ["data", "excel", "xlsx", "spreadsheet", "spreadsheets", "csv", "sql", "database", "chart", "charts", "statistics", "dashboard", "pandas", "visualization", "analytics"],
  productivity: ["productivity", "notes", "obsidian", "docx", "word", "pptx", "slides", "presentation", "pdf", "documents", "document", "calendar", "slack", "comms", "planning", "tasks"],
  writing: ["writing", "write", "writer", "docs", "documentation", "blog", "article", "story", "essay", "editing", "co-authoring", "coauthoring", "markdown", "proofread", "tone"],
  devops: ["devops", "deploy", "deployment", "docker", "kubernetes", "ci", "cd", "terraform", "infrastructure", "cloud", "aws", "security", "git", "github", "review", "debug", "debugging", "monitoring"],
  business: ["business", "startup", "strategy", "finance", "sales", "product", "customer", "legal", "hr", "operations", "pitch", "investor", "revenue", "market"],
};


// ─── fetch helpers (all with timeouts) ──────────────────────────────────────
async function get(url, { ms = 8000, json = false, ...opt } = {}) {
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), ms);
  try {
    const res = await fetch(url, { ...opt, signal: ctl.signal, headers: { "User-Agent": "skill-quest", ...(opt.headers || {}) } });
    if (!res.ok) return null;
    return json ? await res.json() : await res.text();
  } catch { return null; } finally { clearTimeout(t); }
}
const enc = (p) => p.split("/").map(encodeURIComponent).join("/");
const raw = (repo, ref, file) => get(`https://raw.githubusercontent.com/${repo}/${ref}/${enc(file)}`);
async function pool(items, n, fn) {
  const out = []; let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k]).catch(() => null); } }));
  return out;
}
const isGitHubRepo = (s) => /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(s || "");

/** Minimal YAML frontmatter parser: scalars, quoted strings, folded/literal blocks, simple lists. */
function frontmatter(text) {
  const m = text.replace(/^\uFEFF/, "").match(/^---\s*\r?\n([\s\S]*?)\r?\n---\s*(\r?\n|$)/);
  if (!m) return null;
  const lines = m[1].split(/\r?\n/), data = {};
  for (let i = 0; i < lines.length; i++) {
    const kv = lines[i].match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!kv) continue;
    let [, key, val] = kv;
    if (/^[>|][-+]?$/.test(val) || val === "") {
      const block = [];
      while (i + 1 < lines.length && (/^\s+/.test(lines[i + 1]) || lines[i + 1] === "")) block.push(lines[++i].trim());
      if (val === "" && block.length && block.every((b) => !b || b.startsWith("- "))) data[key] = block.filter(Boolean).map((b) => b.slice(2).trim());
      else data[key] = val.startsWith("|") ? block.join("\n").trim() : block.filter(Boolean).join(" ").trim();
      if (val === "" && block.some((b) => /^[A-Za-z0-9_-]+:/.test(b))) data[key] = ""; // nested map → ignore
    } else {
      val = val.trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) val = val.slice(1, -1).replace(/\\"/g, '"');
      if (val.startsWith("[") && val.endsWith("]")) val = val.slice(1, -1).split(",").map((s) => s.trim().replace(/^['"]|['"]$/g, "")).filter(Boolean);
      data[key] = val;
    }
  }
  return { data, body: text.slice(m[0].length) };
}

const clip = (s, n) => (s && s.length > n ? s.slice(0, n).replace(/\s+\S*$/, "") + "…" : s || "");
const words = (s) => (s || "").toLowerCase().match(/[a-z0-9][a-z0-9.+-]*/g) || [];

function classify(text, hint) {
  const w = words(text), set = new Map();
  for (const t of w) set.set(t, (set.get(t) || 0) + 1);
  const scores = Object.entries(CATEGORIES).map(([cat, kws]) => {
    let s = 0; const hits = [];
    for (const k of kws) if (set.has(k)) { s += 1 + Math.min(set.get(k), 4) * 0.25; hits.push(k); }
    if (cat === hint) s += 2;
    return { cat, s, hits };
  }).sort((a, b) => b.s - a.s);
  const tags = [...new Set(scores.slice(0, 3).flatMap((x) => x.hits))].slice(0, 8);
  return { category: scores[0].s > 0 ? scores[0].cat : "agents", secondary: scores[1].s >= 2 ? scores[1].cat : null, tags };
}

const PREREQS = [
  [/\bpython\b|\bpip install\b|\.py\b/i, "Python"], [/\bnode(\.js)?\b|\bnpm\b|\bnpx\b|\bpnpm\b/i, "Node.js"],
  [/\bffmpeg\b/i, "FFmpeg"], [/@remotion\/|npx remotion|remotion (render|studio)|\bremotion project/i, "Remotion"], [/\bplaywright\b/i, "Playwright"],
  [/\blibreoffice\b|\bsoffice\b/i, "LibreOffice"], [/\bapi[ _-]?key\b|\b[A-Z]{3,}_API_KEY\b/, "An API key"],
  [/\bdocker\b/i, "Docker"], [/\bgit\b/i, "Git"], [/\bwhisper\b/i, "Whisper"],
];

/** Turn one SKILL.md into a catalogue entry, or null if it is not a valid Agent Skill. */
function toSkill(repo, meta, file, text, tree, plugins) {
  const fm = frontmatter(text);
  if (!fm || !fm.data.description || typeof fm.data.description !== "string") return null;
  const dir = path.posix.dirname(file);
  const folder = dir === "." ? repo.split("/")[1] : path.posix.basename(dir);
  const name = String(fm.data.name || folder).trim();
  if (!name || /[<>]/.test(name)) return null;

  const desc = fm.data.description.replace(/\s+/g, " ").trim();
  // Split "does X. Use when Y." into what / when.
  const wm = desc.match(/(?:^|[.!]\s+|\s[—-]\s)((?:Use|Invoke|Trigger|Apply|Activate)s?\b[^]*?(?:when|for|whenever|if)\b[^]*)$/i);
  let what = wm ? desc.slice(0, wm.index + (wm[0].length - wm[1].length)).replace(/[\s—-]+$/, "") : desc;
  let when = wm ? wm[1] : "";
  if (!what) { what = desc; when = ""; } // description is itself a "use when…" sentence

  const body = fm.body.replace(/```[\s\S]*?```/g, " ").replace(/<[^>]+>/g, " ");
  const para = body.split(/\n\s*\n/).map((p) => p.replace(/^#+.*$/gm, "").replace(/[*_`>#|]/g, "").replace(/\s+/g, " ").trim()).find((p) => p.length > 60 && !/^[-\d]/.test(p)) || "";
  const files = tree.filter((t) => t.type === "blob" && (dir === "." ? true : t.path.startsWith(dir + "/")));
  const hasScripts = files.some((t) => /\.(py|js|ts|sh|mjs)$/.test(t.path)) || /\bscripts\/[\w-]+\.(py|js|ts|sh|mjs)\b/.test(text);
  const prereqs = PREREQS.filter(([re]) => re.test(text)).map(([, l]) => l).filter((l) => l !== "Git" || /\bgit (clone|commit|push)/i.test(text));
  const bodyLines = fm.body.split("\n").length;
  const difficulty = prereqs.length >= 3 || (hasScripts && bodyLines > 300) ? "Advanced" : hasScripts || prereqs.length ? "Intermediate" : "Beginner";
  const { category, secondary, tags } = classify(`${name.replace(/-/g, " ")} ${name} ${desc} ${desc} ${meta.topics.join(" ")} ${clip(body, 1500)}`, REPO_HINT[repo]);

  const plugin = plugins.find((p) => p.paths.some((pp) => dir === pp || dir.startsWith(pp + "/")));
  const tools = fm.data["allowed-tools"];
  const id = `${repo}/${dir}`.toLowerCase().replace(/[^a-z0-9/._-]/g, "-");
  return {
    id, name, folder, description: clip(what, 220), when: clip(when, 220), detail: clip(para, 320),
    category, secondary, tags, difficulty, prereqs,
    tools: Array.isArray(tools) ? tools.join(", ") : tools || "",
    hasScripts, fileCount: files.length,
    repo, author: repo.split("/")[0], path: dir === "." ? "" : dir, branch: meta.branch,
    url: `https://github.com/${repo}/tree/${meta.branch}/${dir === "." ? "" : dir}`.replace(/\/$/, ""),
    skillUrl: `https://github.com/${repo}/blob/${meta.branch}/${file}`,
    repoUrl: `https://github.com/${repo}`,
    stars: meta.stars, license: meta.license || (typeof fm.data.license === "string" && fm.data.license.split(" ").length <= 3 ? fm.data.license : null),
    licenseNote: typeof fm.data.license === "string" && fm.data.license.split(" ").length > 3 ? clip(fm.data.license, 80) : "",
    updated: meta.updated, official: OFFICIAL.has(repo.split("/")[0]),
    folderMatches: folder === name,
    install: plugin ? { marketplace: plugin.marketplace, plugin: plugin.name } : null,
    compat: ["Claude Code", "Claude.ai", "Claude API"],
  };
}

/** Read .claude-plugin/marketplace.json → which plugin (if any) ships each skill folder. */
async function readPlugins(repo, branch) {
  try {
    const txt = await raw(repo, branch, ".claude-plugin/marketplace.json");
    if (!txt) return [];
    const mk = JSON.parse(txt);
    const norm = (p) => String(p || "").replace(/^\.\//, "").replace(/\/$/, "");
    return (mk.plugins || []).filter((p) => p.name).map((p) => {
      const src = typeof p.source === "string" ? norm(p.source) : "";
      let paths = Array.isArray(p.skills) ? p.skills.map(norm) : [];
      if (!paths.length && src !== "" && typeof p.source === "string") paths = [src];
      if (!paths.length && src === "") paths = [];
      return { marketplace: mk.name, name: p.name, paths: paths.map((x) => (src && !x.startsWith(src) && Array.isArray(p.skills) ? path.posix.join(src, x) : x)) };
    }).filter((p) => p.paths.length && p.marketplace);
  } catch { return []; }
}



// ─── 1. Gemini: understand the request ──────────────────────────────────────
const STOPW = new Set("i im want wanna to a an the my me for with and or of in on at by from that this it is are be can could how what which help claude ai use using make get need like please some any skill skills agent agents something better more".split(" "));
const naiveTerms = (q) => [...new Set((q.toLowerCase().match(/[a-z0-9][a-z0-9+.#-]*/g) || []).filter((w) => !STOPW.has(w) && w.length > 1))].slice(0, 4);

async function askGemini(q) {
  if (!GEMINI_KEY) return null;
  const prompt = `People search a directory of Claude "Agent Skills" (folders with a SKILL.md, listed on skills.sh and GitHub).
A user typed: "${q.replace(/"/g, "'")}"
Return ONLY minified JSON, no markdown:
{"intent":"<what they want, max 8 words>","keywords":[4-6 short lowercase terms a skill would be NAMED after, most specific first, e.g. "xlsx","spreadsheet","frontend-design","captions","seo"],"skills":[{"name":"exact-skill-folder-name","why":"max 14 words: how it helps this user"}]}
List up to 8 real, well-known skills you are confident exist (e.g. from anthropics/skills, vercel-labs, coreyhaines31/marketingskills, heygen-com/hyperframes, remotion-dev/skills, obra/superpowers).`;
  const body = JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { temperature: 0.2, maxOutputTokens: 900, thinkingConfig: { thinkingBudget: 0 } } });
  let res = null; const t0 = Date.now();
  for (const model of [GEMINI_MODEL, "gemini-2.5-flash-lite"]) {
    res = await get(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, { ms: 5500, json: true, method: "POST", body, headers: { "Content-Type": "application/json", "x-goog-api-key": GEMINI_KEY } });
    if (res?.candidates || Date.now() - t0 > 2500) break; // only a quick failure (e.g. quota) is worth one retry on the lighter model
  }
  const text = res?.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join("") || "";
  try {
    const j = JSON.parse(text.replace(/^[\s\S]*?(\{[\s\S]*\})[\s\S]*$/, "$1"));
    return {
      intent: String(j.intent || "").slice(0, 80),
      keywords: (j.keywords || []).map((k) => String(k).toLowerCase().trim()).filter(Boolean).slice(0, 6),
      skills: (j.skills || []).filter((s) => s && s.name).slice(0, 8).map((s) => ({ name: String(s.name).toLowerCase().trim(), why: String(s.why || "").slice(0, 140) })),
    };
  } catch { return null; }
}

// ─── 2. skills.sh: find real skills ─────────────────────────────────────────
let directoryPausedUntil = 0, dirCache = new Map();
async function searchDirectory(term) {
  if (dirCache.has(term)) return dirCache.get(term);
  if (Date.now() < directoryPausedUntil) return [];
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 5000);
  try {
    const res = await fetch(`https://skills.sh/api/search?q=${encodeURIComponent(term)}&limit=30`, { signal: ctl.signal, headers: { "User-Agent": "skill-quest" } });
    if (res.status === 429) { directoryPausedUntil = Date.now() + (+res.headers.get("retry-after") || 60) * 1000; return []; }
    if (!res.ok) return [];
    const list = ((await res.json()).skills || []).filter((s) => isGitHubRepo(s.source) && s.skillId);
    if (dirCache.size > 300) dirCache.clear();
    dirCache.set(term, list);
    return list;
  } catch { return []; } finally { clearTimeout(t); }
}
/** Search the trusted repos' folder names (jsDelivr listings: unlimited, cached per instance). */
async function searchCurated(words) {
  const lists = await pool(CURATED, 20, async (repo) => ({ repo, files: await listing(repo) }));
  const out = [];
  for (const { repo, files } of lists.filter(Boolean)) for (const f of files) {
    const m = f.path.match(/(?:^|\/)([^/]+)\/SKILL\.md$/);
    if (!m || SKIP_PATH.test(f.path)) continue;
    const id = m[1].toLowerCase(), parts = id.split(/[-_]+/);
    const hit = parts.filter((p) => words.has(p)).length + (words.has(id) ? 2 : 0);
    if (hit) out.push({ source: repo, skillId: m[1], installs: 0, path: f.path, curatedHit: hit / parts.length + (words.has(id) ? 1 : 0) });
  }
  return out;
}

// ─── 3. GitHub: locate + validate the actual SKILL.md ───────────────────────
const listings = new Map();
async function listing(repo) {
  if (!listings.has(repo)) listings.set(repo, (async () => {
    for (const ref of ["main", "master"]) {
      const j = await get(`https://data.jsdelivr.com/v1/packages/gh/${repo}@${ref}?structure=flat`, { json: true, ms: 7000 });
      if (j?.files) return j.files.map((f) => ({ type: "blob", path: f.name.replace(/^\//, "") }));
    }
    return [];
  })());
  return listings.get(repo);
}
const resolved = new Map(); // warm-instance cache of verified skills
async function resolveSkill(repo, id, extra = {}) {
  const key = `${repo}/${id}`.toLowerCase();
  if (!resolved.has(key)) { if (resolved.size > 500) resolved.clear(); resolved.set(key, verifySkill(repo, id, extra.path).catch(() => null)); }
  const s = await resolved.get(key);
  if (!s) { resolved.delete(key); return null; }
  return { ...s, installs: extra.installs || s.installs || 0, why: extra.why || "" };
}
async function verifySkill(repo, id, knownPath) {
  const extra = { path: knownPath };
  const guesses = [...(extra.path ? [extra.path] : []), `skills/${id}/SKILL.md`, `${id}/SKILL.md`, `.claude/skills/${id}/SKILL.md`, `.agents/skills/${id}/SKILL.md`, `plugins/${id}/skills/${id}/SKILL.md`];
  if (repo.split("/")[1].toLowerCase() === id.toLowerCase() || repo.toLowerCase().endsWith(id.toLowerCase())) guesses.push("SKILL.md");
  let file = null, text = null;
  const tries = await Promise.all(guesses.map((g) => raw(repo, "HEAD", g)));
  const hit = tries.findIndex((t) => t && /^\uFEFF?---/.test(t));
  let tree = [];
  if (hit >= 0) { file = guesses[hit]; text = tries[hit]; }
  else {
    tree = await listing(repo);
    const cands = tree.filter((t) => t.path.endsWith(`/${id}/SKILL.md`) && !SKIP_PATH.test(t.path)).map((t) => t.path);
    // jsDelivr only helps us find the path; the file must exist on GitHub *now*, or the links would be broken.
    for (const c of cands.slice(0, 2)) { text = await raw(repo, "HEAD", c); if (text) { file = c; break; } }
  }
  if (!text) return null;
  const plugins = await readPlugins(repo, "HEAD");
  const meta = { branch: "HEAD", stars: 0, topics: [], license: null, updated: null };
  const s = toSkill(repo, meta, file, text, tree, plugins);
  if (!s) return null;
  return { ...s, skillsUrl: `https://skills.sh/${repo}/${id}`, official: OFFICIAL.has(repo.split("/")[0].toLowerCase()) || s.official };
}

// ─── search = 1 + 2 + 3, ranked ─────────────────────────────────────────────
async function search(q) {
  const t0 = Date.now();
  const base = naiveTerms(q);
  CURATED.forEach((r) => listing(r)); // warm the trusted-repo listings while the AI thinks
  const ai = await askGemini(q);
  const terms = new Map(); // term → weight
  base.forEach((t) => terms.set(t, 1));
  ai?.keywords.forEach((k, i) => terms.set(k, Math.max(terms.get(k) || 0, 1.6 - i * 0.12)));
  ai?.skills.forEach((s) => terms.set(s.name, 2.4));
  // skills.sh: max 3 calls per search — the AI's best keywords, else the user's own words
  const dirTerms = (ai?.keywords.length ? ai.keywords : base).slice(0, 3);
  const words = new Set([...terms.keys()].flatMap((t) => [t, ...t.split(/[\s-]+/)]).map((w) => w.toLowerCase()).filter((w) => w.length > 1 && !STOPW.has(w)));
  const [dir, curated] = await Promise.all([pool(dirTerms, 3, searchDirectory), searchCurated(words)]);
  const results = new Map(dirTerms.map((t, i) => [t, dir[i] || []]));
  results.set("__curated", curated.sort((a, b) => b.curatedHit - a.curatedHit).slice(0, 40));
  const why = new Map((ai?.skills || []).map((s) => [s.name, s.why]));
  const qWords = new Set([...base, ...(ai?.keywords || []).flatMap((k) => k.split(/[\s-]+/))]);
  const cand = new Map();
  for (const [term, list] of results) {
    const w = term === "__curated" ? 1.2 : terms.get(term) || 1;
    (list || []).forEach((s, rank) => {
      const key = s.skillId.toLowerCase();
      const nameWords = key.split(/[-_]+/);
      const overlap = nameWords.filter((x) => qWords.has(x)).length / nameWords.length;
      const exact = why.has(key) ? 2.5 : 0;
      const score = w * (1 / (1 + rank * 0.15)) + overlap * 1.5 + exact;
      const c = cand.get(key);
      // keep the most-installed copy of a skill (forks re-publish the same skill)
      if (!c) cand.set(key, { s, score, hits: 1, overlap });
      else { c.score += score * 0.6; c.hits++; c.overlap = Math.max(c.overlap, overlap); if (s.installs > c.s.installs || (!c.s.path && s.path && !c.s.installs)) c.s = { ...s, path: s.path || c.s.path, installs: Math.max(s.installs, c.s.installs) }; }
    });
  }
  // popularity only counts fully when the skill's own name matches the request (stops famous-but-unrelated skills creeping in)
  const ranked = [...cand.entries()].map(([key, c]) => ({ key, ...c, total: c.score + Math.log10((c.s.installs || 0) + 1) * 0.55 * (c.overlap > 0 || why.has(key) || c.hits > 1 ? 1 : 0.3) }))
    .filter((c) => c.s.installs >= 25 || why.has(c.key) || c.s.path)
    .sort((a, b) => b.total - a.total).slice(0, 14);
  // verify in parallel, but never let one slow repo hold up the answer
  const slots = ranked.map(() => null);
  let done = 0;
  const work = pool(ranked, 14, async (c) => { slots[ranked.indexOf(c)] = await resolveSkill(c.s.source, c.s.skillId, { installs: c.s.installs, why: why.get(c.key), path: c.s.path }); done++; });
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  // Soft deadline ~12s total; but never answer with nothing while checks are still running (hard stop +5s).
  await Promise.race([work, wait(Math.max(4000, 12000 - (Date.now() - t0)))]);
  const hardStop = Date.now() + 5000;
  while (slots.filter(Boolean).length < 3 && done < ranked.length && Date.now() < hardStop) await Promise.race([work, wait(250)]);
  const verified = slots.filter(Boolean);
  return { query: q, intent: ai?.intent || "", ai: !!ai, directory: Date.now() >= directoryPausedUntil, terms: [...terms.keys()].slice(0, 8), tookMs: Date.now() - t0, skills: verified.slice(0, 12) };
}

// ─── home: featured (official, fixed) + trending (most installed) ───────────
const FEATURED = [["anthropics/skills", "frontend-design"], ["anthropics/skills", "xlsx"], ["anthropics/skills", "mcp-builder"], ["anthropics/skills", "skill-creator"], ["heygen-com/hyperframes", "hyperframes"], ["remotion-dev/skills", "remotion-best-practices"], ["anthropics/skills", "pdf"], ["anthropics/skills", "webapp-testing"]];
// Used only if skills.sh is unavailable; still verified live like everything else.
const TRENDING_FALLBACK = [["heygen-com/hyperframes", "media-use"], ["remotion-dev/skills", "remotion-render"], ["vercel-labs/agent-skills", "deploy-to-vercel"], ["coreyhaines31/marketingskills", "competitor-profiling"], ["obra/superpowers", "brainstorming"], ["mvanhorn/last30days-skill", "last30days"], ["anthropics/skills", "pptx"], ["anthropics/skills", "docx"], ["pbakaus/impeccable", "frontend-design"], ["obsidianmd/obsidian-skills", "obsidian-markdown"]];
const TRENDING_TERMS = ["video", "design", "marketing", "code"];
async function home() {
  const [featured, lists] = await Promise.all([
    pool(FEATURED, 8, ([repo, id]) => resolveSkill(repo, id)),
    pool(TRENDING_TERMS, 4, searchDirectory),
  ]);
  const all = lists.flat().filter(Boolean).sort((a, b) => b.installs - a.installs);
  const installsOf = new Map(all.map((s) => [`${s.source}/${s.skillId}`.toLowerCase(), s.installs]));
  const feat = featured.filter(Boolean).map((s) => ({ ...s, installs: installsOf.get(`${s.repo}/${s.folder}`.toLowerCase()) || s.installs || 0 }));
  const seen = new Set(feat.map((s) => s.name)), perRepo = new Map(), picks = [];
  for (const s of all) {
    if (seen.has(s.skillId) || (perRepo.get(s.source) || 0) >= 3) continue;
    seen.add(s.skillId); perRepo.set(s.source, (perRepo.get(s.source) || 0) + 1); picks.push(s);
    if (picks.length >= 30) break;
  }
  if (picks.length < 12) for (const [source, skillId] of TRENDING_FALLBACK) if (!seen.has(skillId)) { seen.add(skillId); picks.push({ source, skillId, installs: 0 }); }
  const verified = (await pool(picks, 16, (s) => resolveSkill(s.source, s.skillId, { installs: s.installs }))).filter(Boolean);
  // trending = top 8 by installs (max 2 per repo); deck = everything with a real install count (for the Install Duel game)
  const per = new Map(), trending = verified.filter((s) => (per.set(s.repo, (per.get(s.repo) || 0) + 1).get(s.repo) <= 2)).slice(0, 8);
  const deck = [...verified, ...feat].filter((s) => s.installs > 0);
  return { generatedAt: new Date().toISOString(), featured: feat, trending, deck, ai: !!GEMINI_KEY };
}

module.exports = async function handler(req, res) {
  const q = (new URL(req.url, "http://x").searchParams.get("q") || "").trim().slice(0, 160);
  const send = (code, body, cache) => { res.statusCode = code; res.setHeader("Content-Type", "application/json"); res.setHeader("Cache-Control", cache); res.end(JSON.stringify(body)); };
  try {
    if (q) {
      const r = await search(q);
      return send(200, r, r.skills.length ? "public, s-maxage=86400, stale-while-revalidate=604800" : "public, s-maxage=60");
    }
    const h = await home();
    send(200, h, h.featured.length + h.trending.length >= 8 ? "public, s-maxage=21600, stale-while-revalidate=604800" : "public, s-maxage=120");
  } catch (e) {
    send(500, { error: "Search failed: " + e.message }, "no-store");
  }
};
module.exports.config = { maxDuration: 30 };
module.exports.search = search;
module.exports.home = home;
