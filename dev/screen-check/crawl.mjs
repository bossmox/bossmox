// Screen check crawl (ADR 0046). Drives a Chrome through its debugging port against serve.mjs in replay mode: opens
// each app, presses every button (and picks every option, ticks every box, types in every search) in it, one at a
// time from a fresh page, then does the same for the controls each of those steps brought up. After every step it
// keeps what the page shows, the API calls made, and any script error.
//
//   first run, which also writes the list of steps:  node crawl.mjs --url http://localhost:8090/ --out old
//   later runs, same steps:                          node crawl.mjs --url http://localhost:8090/ --out new --paths old/paths.json
//   compare:                                         node compare.mjs old new
//
// The clock is frozen and Math.random is seeded, so the same data gives the same screens.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const URL_ = arg("url", "http://localhost:8090/");
const OUT = path.resolve(arg("out", "out"));
const CDP = arg("cdp", "http://127.0.0.1:9341");
const NOW = Number(arg("now", String(Date.parse("2026-12-07T12:00:00Z"))));
const MAX2 = Number(arg("max2", "150"));
const ONLY = arg("apps", "");
const PATHS = arg("paths", "");
const APPS = ["desk", "vms", "create", "monitor", "storage", "network", "tasklog", "backups", "health", "settings", "help"];

// Runs in the page before its own scripts.
const PRELUDE = `(() => {
  const T = ${NOW};
  const D = Date;
  class FrozenDate extends D { constructor(...a) { super(...(a.length ? a : [T])); } static now() { return T; } }
  FrozenDate.UTC = D.UTC; FrozenDate.parse = D.parse;
  window.Date = FrozenDate;
  let seed = 7;
  Math.random = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  try { localStorage.clear(); } catch {}
  window.__api = []; window.__inflight = 0; window.__errors = [];
  const f = window.fetch.bind(window);
  window.fetch = async (u, o = {}) => {
    window.__inflight++;
    window.__api.push((o.method || "GET") + " " + String(u) + (typeof o.body === "string" ? " " + o.body : ""));
    try { return await f(u, o); } finally { setTimeout(() => window.__inflight--, 0); }
  };
  addEventListener("error", (e) => window.__errors.push(String(e.message)));
  addEventListener("unhandledrejection", (e) => window.__errors.push("rejection: " + String(e.reason && e.reason.message || e.reason)));
  const visible = (el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length) && !el.closest("[hidden]");
  const sig = (el) => el.tagName + (el.id ? "#" + el.id : "") + JSON.stringify(Object.entries(el.dataset).sort()) + "|" + (el.getAttribute("aria-label") || el.textContent || "").trim().replace(/\\s+/g, " ").slice(0, 60);
  const scan = (scope) => {
    const out = []; const els = []; const seen = {};
    const add = (el, kind, value) => {
      const s = kind + ":" + sig(el) + (value === undefined ? "" : "=" + value);
      seen[s] = (seen[s] || 0) + 1;
      out.push({ kind, sig: s, nth: seen[s] - 1, value });
      els.push(el);
    };
    for (const root of document.querySelectorAll(scope)) {
      for (const el of root.querySelectorAll("button, select, input[type=checkbox], input[type=search]")) {
        if (!visible(el) || el.disabled || el.id === "signout") continue;
        if (el.tagName === "BUTTON") add(el, "click");
        else if (el.tagName === "SELECT") { for (const o of el.options) if (o.value !== el.value) add(el, "pick", o.value); }
        else if (el.type === "checkbox") add(el, "tick");
        else add(el, "type");
      }
    }
    return { out, els };
  };
  window.__controls = (scope) => scan(scope).out;
  window.__act = (scope, c) => {
    const { out, els } = scan(scope);
    const i = out.findIndex((x) => x.sig === c.sig && x.nth === c.nth);
    if (i < 0) return false;
    const el = els[i];
    if (c.kind === "click" || c.kind === "tick") el.click();
    else if (c.kind === "pick") { el.value = c.value; el.dispatchEvent(new Event("change", { bubbles: true })); }
    else { el.value = "a"; el.dispatchEvent(new Event("input", { bubbles: true })); }
    return true;
  };
  window.__settle = async () => {
    let quiet = 0;
    for (let i = 0; i < 100 && quiet < 4; i++) {
      await new Promise((r) => setTimeout(r, 100));
      quiet = window.__inflight === 0 ? quiet + 1 : 0;
    }
    await new Promise((r) => setTimeout(r, 50));
  };
})();`;

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.wait = new Map();
    ws.addEventListener("message", (m) => {
      const d = JSON.parse(m.data);
      if (d.id && this.wait.has(d.id)) {
        this.wait.get(d.id)(d);
        this.wait.delete(d.id);
      }
    });
  }
  static async open() {
    const t = await (await fetch(`${CDP}/json/new?about:blank`, { method: "PUT" })).json();
    const ws = new WebSocket(t.webSocketDebuggerUrl);
    await new Promise((r, j) => {
      ws.addEventListener("open", r);
      ws.addEventListener("error", j);
    });
    const c = new Cdp(ws);
    c.target = t.id;
    return c;
  }
  send(method, params = {}) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((r, j) => {
      const timer = setTimeout(() => j(new Error(`timeout ${method}`)), 30000);
      this.wait.set(id, (d) => {
        clearTimeout(timer);
        if (d.error) j(new Error(`${method}: ${d.error.message}`));
        else r(d.result);
      });
    });
  }
  async eval(expr) {
    const r = await this.send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(`eval ${expr.slice(0, 60)}: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
    return r.result.value;
  }
  async close() {
    this.ws.close();
    await fetch(`${CDP}/json/close/${this.target}`).catch(() => {});
  }
}

const scopeOf = (app) => (app === "desk" ? "#desk, #bar, #scrim" : "#windows, #scrim");

async function fresh(c, app) {
  await c.send("Page.bringToFront");
  await c.send("Page.navigate", { url: URL_ });
  for (let i = 0; i < 100; i++) {
    await new Promise((r) => setTimeout(r, 100));
    const ready = await c.eval(`document.readyState === "complete" && !!window.__settle && !document.querySelector("#desk")?.hidden`).catch(() => false);
    if (ready) break;
  }
  await c.eval("window.__settle()");
  if (app !== "desk") {
    await c.eval(`document.querySelector('#icons [data-open="${app}"]')?.click()`);
    await c.eval("window.__settle()");
  }
}

async function run(c, app, steps) {
  try {
    return await runOnce(c, app, steps);
  } catch (err) {
    // A step that hangs the page is a result too; the next step starts from a fresh page.
    return { app, steps, found: [], html: "", api: [], errors: [`crawl: ${err.message}`] };
  }
}

async function runOnce(c, app, steps) {
  await fresh(c, app);
  const done = [];
  for (const s of steps) {
    const ok = await c.eval(`window.__act(${JSON.stringify(scopeOf(app))}, ${JSON.stringify(s)})`);
    done.push(ok);
    await c.eval("window.__settle()");
  }
  const page = await c.eval(`({ html: document.body.innerHTML, api: window.__api, errors: window.__errors })`);
  return { app, steps, found: done, ...page };
}

const key = (r) => `${r.app} ${r.steps.map((s) => `${s.sig}#${s.nth}`).join(" > ")}`;

async function main() {
  mkdirSync(OUT, { recursive: true });
  const c = await Cdp.open();
  await c.send("Page.enable");
  await c.send("Runtime.enable");
  await c.send("Emulation.setDeviceMetricsOverride", { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });
  await c.send("Page.addScriptToEvaluateOnNewDocument", { source: PRELUDE });
  const results = [];
  const record = (r) => {
    results.push(r);
    writeFileSync(path.join(OUT, "results.json"), JSON.stringify(results));
    process.stdout.write(`${results.length} ${key(r).slice(0, 140)}${r.errors.length ? `  ERRORS: ${r.errors.join("; ")}` : ""}\n`);
  };
  try {
    if (PATHS) {
      for (const p of JSON.parse(readFileSync(PATHS, "utf8"))) record(await run(c, p.app, p.steps));
    } else {
      const paths = [];
      for (const app of APPS.filter((a) => !ONLY || ONLY.split(",").includes(a))) {
        const base = await run(c, app, []);
        record(base);
        paths.push({ app, steps: [] });
        const c0 = await c.eval(`window.__controls(${JSON.stringify(scopeOf(app))})`);
        const known = new Set(c0.map((x) => `${x.sig}#${x.nth}`));
        let second = 0;
        for (const one of c0) {
          const r1 = await run(c, app, [one]);
          record(r1);
          paths.push({ app, steps: [one] });
          const c1 = await c.eval(`window.__controls(${JSON.stringify(scopeOf(app))})`);
          for (const two of c1.filter((x) => !known.has(`${x.sig}#${x.nth}`))) {
            if (second >= MAX2) break;
            second++;
            record(await run(c, app, [one, two]));
            paths.push({ app, steps: [one, two] });
          }
        }
        console.log(`== ${app}: ${c0.length} controls, ${second} second steps${second >= MAX2 ? " (capped)" : ""}`);
      }
      writeFileSync(path.join(OUT, "paths.json"), JSON.stringify(paths, null, 1));
    }
  } finally {
    await c.close();
  }
}

await main();
