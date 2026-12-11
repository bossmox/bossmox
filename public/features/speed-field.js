/**
 * The move speed limit as a number you can type, with the usual speeds one click away (0.3.5 C, Rocky 2026-12-10:
 * "it should have options, but allow for manual entry"). Kept free of the page's state so it's tested on its own.
 */
import { esc } from "../core/dom.js";

export const SPEED_MIN = 1;
export const SPEED_MAX = 10_000;
export const SPEED_HINT = "Enter a speed from 1 to 10,000 MB/s, in whole MB/s.";

/** A whole number of MB/s the server will take. */
export const speedValid = (v) => /^\d{1,5}$/.test(String(v ?? "")) && Number(v) >= SPEED_MIN && Number(v) <= SPEED_MAX;

/**
 * The field: `input` is the attributes that name the box for its module's change handler, `preset` the data name its
 * buttons carry (each module answers its own, ADR 0046).
 */
export function speedField(value, presets, { input, preset, label, disabled = false, current }) {
  const v = String(value ?? "");
  // The value Proxmox has now isn't a mistake to point out, even outside what BossMox sets (0.3.5 review): someone set it there.
  const ok = speedValid(v) || (current !== undefined && v === String(current));
  const off = disabled ? "disabled" : "";
  return `<div class="speedpick"><span class="speedbox"><input type="number" inputmode="numeric" min="${SPEED_MIN}" max="${SPEED_MAX}" step="1" value="${esc(v)}" ${input} aria-label="${esc(label)}" ${ok ? "" : 'aria-invalid="true"'} ${off}><span aria-hidden="true">MB/s</span></span><span class="speedpresets" role="group" aria-label="Common speeds">${presets
    .map((p) => `<button type="button" class="speedchip${String(p) === v ? " on" : ""}" data-${preset}="${esc(String(p))}" aria-pressed="${String(p) === v}" ${off}>${esc(String(p))}</button>`)
    .join("")}</span>${ok ? "" : `<small class="loginerr" role="alert">${esc(SPEED_HINT)}</small>`}</div>`;
}
