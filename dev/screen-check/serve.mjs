// Screen check server (ADR 0046). Serves one copy of the page's files and answers BossMox's API from answers
// recorded once, so two copies of the front end can be shown exactly the same data and compared.
//
//   record: node serve.mjs --public ../../public --answers answers.json --port 8090 --record https://10.0.30.247 --ca lab-ca.pem
//   replay: node serve.mjs --public ../../public --answers answers.json --port 8090
//
// Recording passes sign-in and each read's first request through to a real BossMox (a test cluster's), keeps that
// answer, and gives it again for every later request. --ca is that BossMox's own CA certificate
// (`/etc/bossmox/ca.crt` on it: it sends only its own certificate), so it is checked like any other server. Writes are never passed on,
// in either mode: every one gets the same refusal, so a crawl can press every button safely. Replay answers reads only from the file; a read that wasn't recorded
// gets 404 and is listed when the server stops.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import path from "node:path";

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const root = path.resolve(arg("public", "public"));
const answersFile = path.resolve(arg("answers", "answers.json"));
const port = Number(arg("port", "8090"));
const upstream = arg("record", "");
if (upstream && !arg("ca", "")) {
  console.error("--record needs --ca: the test BossMox's CA certificate");
  process.exit(2);
}
const ca = upstream ? readFileSync(arg("ca", "")) : undefined;
const answers = existsSync(answersFile) ? JSON.parse(readFileSync(answersFile, "utf8")) : {};
const missing = new Set();
const REFUSED = JSON.stringify({ error: "Screen check: nothing is changed." });
const SIGN_IN = ["/api/login", "/api/login/code", "/api/logout"];
const TYPES = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".svg": "image/svg+xml",
  ".json": "application/json",
  ".md": "text/markdown",
};

let saveTimer = null;
const save = () => {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => writeFileSync(answersFile, JSON.stringify(answers, null, 1)), 500);
};

function readBody(req) {
  return new Promise((resolve) => {
    const parts = [];
    req.on("data", (c) => parts.push(c));
    req.on("end", () => resolve(Buffer.concat(parts)));
  });
}

function pass(req, res, body, key) {
  const u = new URL(upstream);
  const headers = { ...req.headers, host: u.host };
  if (headers.origin) headers.origin = u.origin;
  delete headers.referer;
  const out = https.request({ host: u.hostname, port: u.port || 443, path: req.url, method: req.method, headers, ca }, (up) => {
    void readBody(up).then((data) => {
      const h = { "content-type": up.headers["content-type"] ?? "application/json" };
      if (up.headers["set-cookie"]) h["set-cookie"] = up.headers["set-cookie"];
      if (key && up.statusCode !== 401 && !(key in answers)) {
        answers[key] = { status: up.statusCode, type: h["content-type"], body: data.toString("utf8") };
        save();
      }
      res.writeHead(up.statusCode ?? 502, h);
      res.end(data);
    });
  });
  out.on("error", (e) => {
    res.writeHead(502, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: String(e.message) }));
  });
  out.end(body);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://local");
  const body = await readBody(req);
  if (url.pathname.startsWith("/api/")) {
    const key = `${req.method} ${url.pathname}${url.search}`;
    if (req.method !== "GET") {
      if (SIGN_IN.includes(url.pathname)) {
        if (upstream) return pass(req, res, body, null);
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(JSON.stringify({ username: "replay" }));
      }
      res.writeHead(409, { "content-type": "application/json" });
      return res.end(REFUSED);
    }
    const a = answers[key];
    // Recording asks the real BossMox once per read; after that the page sees the kept answer, as it will in replay.
    if (upstream && !a) return pass(req, res, body, key);
    if (!a) {
      missing.add(key);
      res.writeHead(404, { "content-type": "application/json" });
      return res.end(JSON.stringify({ error: "Not recorded" }));
    }
    res.writeHead(a.status, { "content-type": a.type });
    return res.end(a.body);
  }
  const file = path.join(root, url.pathname === "/" ? "index.html" : decodeURIComponent(url.pathname));
  if (!file.startsWith(root) || !existsSync(file)) {
    res.writeHead(404);
    return res.end();
  }
  res.writeHead(200, { "content-type": TYPES[path.extname(file)] ?? "application/octet-stream", "cache-control": "no-store" });
  res.end(readFileSync(file));
});
server.listen(port, "127.0.0.1", () => console.log(`screen check: ${upstream ? `recording from ${upstream}` : "replaying"} on http://localhost:${port}, files from ${root}`));
const stop = () => {
  if (upstream) writeFileSync(answersFile, JSON.stringify(answers, null, 1));
  if (missing.size) console.log(`not recorded:\n${[...missing].join("\n")}`);
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
