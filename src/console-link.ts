/**
 * A console's own page (`/?console=`, `/?shell=`, ADR 0058) asked for from another site. The sign-in cookie is
 * SameSite=Strict, but that only keeps it off this first request: once the static page has loaded, its own requests
 * carry the cookie, so a link elsewhere would open a console with no click (review 0.3.10 B). The browser says where a
 * request came from in Sec-Fetch-Site: BossMox's own Open in new tab is `same-origin`, a bookmark or typed address
 * `none`. Anything else loses the console part and gets the plain desktop. Browsers send Sec-Fetch-Site only over
 * HTTPS (or to localhost): on a plain-HTTP install it's missing and the address works as before. The query is read the
 * way the page reads it, so a second "?" can't hide a key from this check (review 0.3.10 round 1).
 */
export function consoleFromElsewhere(route: string, url: string | undefined, site: string | string[] | undefined): boolean {
  if (route !== "/" || typeof site !== "string" || site === "same-origin" || site === "none") return false;
  let q: URLSearchParams;
  try {
    q = new URL(url ?? "/", "http://local").searchParams;
  } catch {
    return true;
  }
  return q.has("console") || q.has("shell");
}
