import { readdirSync } from "node:fs";
import path from "node:path";

const JS = "text/javascript; charset=utf-8";

/**
 * The page's modules (ADR 0046): every .js file under core/, features/ and apps/, found once at startup, served at
 * its own path. Only lower-case names with letters, digits and dashes are listed, so nothing else in the folder is.
 */
export function pageModules(publicDir: string): Record<string, [string, string]> {
  const out: Record<string, [string, string]> = { "/main.js": ["main.js", JS] };
  for (const dir of ["core", "features", "apps"]) {
    for (const f of readdirSync(path.join(publicDir, dir), { recursive: true, encoding: "utf8" })) {
      const rel = `${dir}/${f.split(path.sep).join("/")}`;
      if (/^[a-z]+(\/[a-z0-9-]+)+\.js$/.test(rel)) out[`/${rel}`] = [rel, JS];
    }
  }
  return out;
}
