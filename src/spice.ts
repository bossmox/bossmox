/**
 * SPICE (0.3.8): Proxmox hands out a one-time ticket for a SPICE viewer such as virt-viewer. BossMox turns it into the
 * .vv file the viewer opens, as Proxmox's own interface does. The ticket works for about 30 seconds and only through
 * the node's SPICE proxy (port 3128), so the computer the viewer runs on has to reach the node.
 */

/** A VM's display is SPICE when its type is qxl, qxl2, qxl3 or qxl4. */
export function hasSpice(vga: unknown): boolean {
  // The type may sit after other pieces (memory=32,qxl) or be written type=qxl (review 0.3.8).
  return String(vga ?? "")
    .split(",")
    .some((p) => /^(type=)?qxl[2-4]?$/.test(p));
}

/** The .vv file: one key=value a line under [virt-viewer]. Line breaks in a value (the CA) are written as \n. */
export function spiceFile(raw: Record<string, unknown>): string {
  const lines = Object.entries(raw)
    .filter(([k, v]) => /^[a-z][a-z0-9-]{0,40}$/.test(k) && (typeof v === "string" || typeof v === "number"))
    .map(([k, v]) => `${k}=${[...String(v).replace(/\r?\n/g, "\\n")].filter((ch) => ch.charCodeAt(0) >= 32).join("")}`);
  return `[virt-viewer]\n${lines.join("\n")}\n`;
}
