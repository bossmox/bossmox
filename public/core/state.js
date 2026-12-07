/* State shared by the whole page (pass 1 of ADR 0046: each app takes its own in pass 2). */
import { readGuestListPrefs } from "../features/guest-list.js";

export const S = {
  setChoice: {},
  watching: false,
  data: null,
  sel: null,
  tab: "overview",
  filter: "all",
  q: "",
  // Type and sort in VMs and Containers, remembered per browser (guest-list.js, ADR 0043).
  ...readGuestListPrefs(),
  z: 100,
  failed: false,
  server: null,
  serverTab: "overview",
  detail: null,
  detailError: "",
  details: {},
  nets: {},
  loadRun: 0,
  ticks: 0,
};

export const wins = {};
