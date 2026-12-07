/* What vms remembers while the page is open, shared by its own files only (ADR 0046). */
import { readGuestListPrefs } from "../../features/guest-list.js";

export const my = { ...readGuestListPrefs(), filter: "all", q: "", sel: null, tab: "overview" };
