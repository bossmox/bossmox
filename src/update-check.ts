/**
 * Checks GitHub for a newer BossMox release every 6 hours (ADR 0019). It only tells people; it never installs.
 * The person installs with the update one-liner on a Proxmox node, as the README says.
 */
export const RELEASES_API = "https://api.github.com/repos/bossmox/bossmox/releases/latest";
export const UPDATE_COMMAND = 'bash -c "$(curl -fsSL https://github.com/bossmox/bossmox/releases/latest/download/update-bossmox.sh)"';
export const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;
/** The first check waits a minute after start, so a restart loop can't hammer GitHub. */
export const FIRST_CHECK_MS = 60 * 1000;
/** Check now, when a person asks: at most once a minute, so repeated clicks can't use up GitHub's allowance. */
export const CHECK_NOW_GAP_MS = 60 * 1000;

export interface Available {
  version: string;
  url: string;
}
export interface UpdateState {
  /** False when the person turned the check off. */
  on: boolean;
  /** When the last check finished, ms since 1970, or null before the first. */
  checkedAt: number | null;
  /** A newer release, if the last check found one. */
  available: Available | null;
  /** Why the last check failed, in plain words, or null when it worked. */
  failed: string | null;
}

/** The numbers at the front of a version or tag: "v0.1.1-preview" and "0.1.1-preview.20261109.abc" both give [0, 1, 1]. */
export function versionNumbers(v: string): [number, number, number] | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(v.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/**
 * When a build was made, from the stamp after its numbers: "0.3.6-preview.20261212.1530.abc1234" gives 202612121530.
 * Builds before 0.3.6 have no time ("0.3.5-preview.20261211.335c5a8"): they count as midnight. Null without a stamp.
 */
export function buildStamp(v: string): number | null {
  const m = /\.(\d{8})(?:\.(\d{4}))?\.[0-9a-f]{7,40}$/.exec(v.trim());
  if (!m) return null;
  // A real date and time only: "99999999.9999" isn't a build (0.3.6 review, Gemini M2).
  const [y, mo, d] = [Number(m[1]!.slice(0, 4)), Number(m[1]!.slice(4, 6)), Number(m[1]!.slice(6, 8))];
  const [h, mi] = [Number((m[2] ?? "0000").slice(0, 2)), Number((m[2] ?? "0000").slice(2, 4))];
  // A day that exists in that month (no 31 February), and no year past 2100 (0.3.6 review round 2).
  const day = new Date(Date.UTC(y, mo - 1, d));
  if (y < 2020 || y > 2100 || day.getUTCMonth() !== mo - 1 || day.getUTCDate() !== d || h > 23 || mi > 59) return null;
  return Number(m[1]) * 10000 + Number(m[2] ?? 0);
}

/**
 * The build a release carries, from its bossmox.tgz's label, "bossmox.tgz (0.3.6-preview.20261212.1530.abc1234)" (ADR
 * 0053). Releases before 0.3.6 have no label: null.
 */
export function releaseBuild(release: { assets?: unknown }): string | null {
  const assets = Array.isArray(release.assets) ? (release.assets as { name?: unknown; label?: unknown }[]) : [];
  const label = assets.find((a) => a?.name === "bossmox.tgz")?.label;
  const m = typeof label === "string" ? /^bossmox\.tgz \(([^()\s]+)\)$/.exec(label) : null;
  return m?.[1] ?? null;
}

/**
 * The release if it's newer than what's running. The numbers decide first; a copy with no version (run from the repo)
 * never offers an update. With the same numbers, a newer build of the release is a patch (ADR 0053): it's offered when
 * the build its bossmox.tgz carries has the same numbers and a later stamp than the one running.
 */
export function newerRelease(current: string, release: { tag_name?: unknown; html_url?: unknown; draft?: unknown; prerelease?: unknown; assets?: unknown }): Available | null {
  if (release.draft === true || release.prerelease === true) return null;
  if (typeof release.tag_name !== "string" || typeof release.html_url !== "string") return null;
  // Only a release name in the form BossMox gives them, and a link to this project's own releases, reach the page
  // (0.3.6 review, Gemini M1: a name with words after it, or a link that climbs out of the project with "..").
  // Short numbers and a short lower-case label: no name long enough to flood the page (0.3.6 review round 2).
  if (!/^v\d{1,4}\.\d{1,4}\.\d{1,4}(?:-[a-z0-9]{1,16})?$/.test(release.tag_name)) return null;
  if (!ownReleasePage(release.html_url)) return null;
  const tag = release.tag_name.replace(/^v/, "");
  // The link the page gets is made here from the checked name, not passed on from the answer (round 2).
  const url = `https://github.com/bossmox/bossmox/releases/tag/${release.tag_name}`;
  const mine = versionNumbers(current);
  const theirs = versionNumbers(release.tag_name);
  if (!mine || !theirs) return null;
  for (let i = 0; i < 3; i++) {
    if (theirs[i]! > mine[i]!) return { version: tag, url };
    if (theirs[i]! < mine[i]!) return null;
  }
  // The same numbers: the full release outranks a preview (or any labelled build) of them (0.3.6 review round 2, F M1).
  if (!tag.includes("-") && /^\d+\.\d+\.\d+-/.test(current.trim())) return { version: tag, url };
  // A patch is a build of this very release: the running copy and the label both start with its name, so a preview
  // build is never offered to a full release or the other way round (0.3.6 review, Gemini M2).
  const build = releaseBuild(release);
  if (!build || !build.startsWith(`${tag}.`) || !current.trim().startsWith(`${tag}.`)) return null;
  const theirStamp = buildStamp(build);
  const myStamp = buildStamp(current);
  if (theirStamp === null || myStamp === null || theirStamp <= myStamp) return null;
  // The time is in the words, so a second patch the same day isn't hidden by a dismissed first one (0.3.6 review).
  const s = String(theirStamp);
  return { version: `${tag}, patched ${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)} ${s.slice(8, 10)}:${s.slice(10, 12)} UTC`, url };
}

/** Said when GitHub's answer isn't in the form BossMox reads (0.3.6 patch 1). */
export const ODD_ANSWER = "GitHub's answer about the latest release wasn't in the form BossMox reads";

/**
 * Why GitHub's answer can't be read, or null when it can. A name, link or build label that isn't in the form BossMox
 * reads would otherwise be passed over as "nothing newer", and a change at GitHub would quietly say "up to date"
 * forever (0.3.6 patch 1). A draft or pre-release flag isn't odd: newerRelease passes those over on purpose.
 */
export function oddAnswer(release: unknown): string | null {
  if (!release || typeof release !== "object") return ODD_ANSWER;
  const r = release as { tag_name?: unknown; html_url?: unknown; assets?: unknown };
  if (typeof r.tag_name !== "string" || !/^v\d{1,4}\.\d{1,4}\.\d{1,4}(?:-[a-z0-9]{1,16})?$/.test(r.tag_name)) return ODD_ANSWER;
  if (typeof r.html_url !== "string" || !ownReleasePage(r.html_url)) return ODD_ANSWER;
  // Releases before 0.3.6 have no label, so an empty one is fine; a label in another form is not.
  const assets = Array.isArray(r.assets) ? (r.assets as { name?: unknown; label?: unknown }[]) : [];
  const label = assets.find((a) => a?.name === "bossmox.tgz")?.label;
  if (typeof label !== "string" || label === "") return null;
  // A label in the right form must name a build of this very release, with a real stamp (0.3.6 patch 1 review, M1).
  const build = releaseBuild(r);
  if (!build?.startsWith(`${r.tag_name.slice(1)}.`) || buildStamp(build) === null) return ODD_ANSWER;
  return null;
}

/** A link to one of this project's release pages, read as a URL, so ".." can't climb out of it. */
function ownReleasePage(link: string): boolean {
  try {
    const u = new URL(link);
    return u.origin === "https://github.com" && !u.username && !u.password && u.pathname.startsWith("/bossmox/bossmox/releases/");
  } catch {
    return false;
  }
}

class CheckError extends Error {}

type Fetcher = (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export class UpdateChecker {
  state: UpdateState;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly current: string,
    on: boolean,
    private readonly fetcher: Fetcher = fetch as unknown as Fetcher,
  ) {
    this.state = { on, checkedAt: null, available: null, failed: null };
  }

  /** One check now. Never throws: a failure is kept, in plain words, for the health check. */
  async check(): Promise<UpdateState> {
    if (!this.state.on || !versionNumbers(this.current)) return this.state;
    try {
      const res = await this.fetcher(RELEASES_API, {
        headers: { Accept: "application/vnd.github+json", "User-Agent": `BossMox/${this.current}` },
        signal: AbortSignal.timeout(15000),
      });
      if (!res.ok) throw new CheckError(res.status === 403 || res.status === 429 ? "GitHub asked BossMox to slow down" : `GitHub answered ${res.status}`);
      const body = (await res.json()) as Record<string, unknown>;
      const odd = oddAnswer(body);
      if (odd) throw new CheckError(odd);
      const available = newerRelease(this.current, body);
      if (this.state.on) this.state = { on: true, checkedAt: Date.now(), available, failed: null };
    } catch (err) {
      const why = err instanceof CheckError ? err.message : "BossMox couldn't reach GitHub";
      if (this.state.on) this.state = { ...this.state, checkedAt: Date.now(), failed: why };
    }
    return this.state;
  }

  /** A check a person asked for. Within a minute of the last one, the answer it already has is the answer. */
  async checkNow(gapMs = CHECK_NOW_GAP_MS, now = Date.now()): Promise<UpdateState> {
    if (this.state.checkedAt && now - this.state.checkedAt < gapMs) return this.state;
    return this.check();
  }

  /** Checks a minute after start, then every 6 hours, while it's on. */
  start(firstMs = FIRST_CHECK_MS, everyMs = CHECK_EVERY_MS) {
    this.stop();
    if (!this.state.on || !versionNumbers(this.current)) return;
    const run = (wait: number) => {
      this.timer = setTimeout(async () => {
        await this.check();
        if (this.state.on) run(everyMs);
      }, wait);
      this.timer.unref?.();
    };
    run(firstMs);
  }

  stop() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** Turning it off forgets what it knew, so no stale notice lingers; turning it on checks straight away. */
  async setOn(on: boolean): Promise<UpdateState> {
    this.state = { on, checkedAt: null, available: null, failed: null };
    if (!on) {
      this.stop();
      return this.state;
    }
    this.start(CHECK_EVERY_MS);
    return this.check();
  }
}
