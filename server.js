// Local preview only: `node server.js`, then open the link it prints.
// Runs the same /api/skills function Vercel runs. Nothing is stored; every search is live.
const http = require("http");
const fs = require("fs");
const path = require("path");

// Load GEMINI_API_KEY etc. from .env.local (git-ignored) before the API module reads them.
try {
  for (const line of fs.readFileSync(path.join(__dirname, ".env.local"), "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
} catch {}
const api = require("./api/skills.js");

const server = http.createServer((req, res) => {
  if (req.url.startsWith("/api/skills")) return api(req, res);
  if (req.url === "/" || req.url.startsWith("/#") || req.url.startsWith("/?") || req.url === "/index.html") {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    return res.end(fs.readFileSync(path.join(__dirname, "index.html")));
  }
  if (req.url.split("?")[0] === "/og.png") {
    res.writeHead(200, { "Content-Type": "image/png" });
    return res.end(fs.readFileSync(path.join(__dirname, "og.png")));
  }
  res.writeHead(404).end("Not found");
});

// Pick a port nothing else answers on, over IPv4 *or* IPv6. (Two apps can share a port number
// on different IP versions, and then "localhost" reaches the wrong one.)
const net = require("net");
const busy = (port, host) => new Promise((r) => {
  const sock = net.connect({ port, host }, () => { sock.destroy(); r(true); });
  sock.on("error", () => r(false)); sock.setTimeout(400, () => { sock.destroy(); r(false); });
});
(async () => {
  let port = +process.env.PORT || 4747;
  while ((await busy(port, "127.0.0.1")) || (await busy(port, "::1"))) { console.log(`Port ${port} is used by another app, trying ${port + 1}…`); port++; }
  server.on("error", (e) => { console.error(e.message); process.exit(1); });
  server.listen(port, () => {
    console.log(`\n  SKILL QUEST is running → http://localhost:${port}\n`);
    console.log(process.env.GEMINI_API_KEY ? "  AI search: on (Gemini)" : "  AI search: off. Add GEMINI_API_KEY to .env.local for smarter results");
  });
})();
