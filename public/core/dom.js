/* Finding things in the page and escaping text for it. */

export const $ = (s, r = document) => r.querySelector(s);

export const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
