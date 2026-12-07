/*
 * What storage, disks and networks each node has, as last loaded (ADR 0046). Storage and Network load it; the desktop
 * and the forms that offer a place for a disk or a bridge read it.
 */
import { onSignOut } from "../core/session.js";

let list = null;
let maps = {};
let disks = {};
let nets = {};

/** Every storage Proxmox knows, cluster-wide, or null before the first load. */
export const storeList = () => list;
export const setStoreList = (l) => {
  list = l;
};
/** One node's storage as disks and pools. */
export const storeMap = (node) => maps[node];
export const setStoreMap = (node, map) => {
  maps = { ...maps, [node]: map };
};
/** One node's disks. */
export const disksOf = (node) => disks[node];
export const setDisks = (node, d) => {
  disks = { ...disks, [node]: d };
};
/** One node's network: its interfaces and bridges. */
export const netOf = (node) => nets[node];
export const setNet = (node, n) => {
  nets[node] = n;
};

onSignOut(() => {
  list = null;
  disks = {};
  nets = {};
});
export function diskIssues() {
  return Object.entries(disks).flatMap(([node, disks]) => disks.filter((d) => d.failing).map((d) => ({ kind: "disk-health", title: `${d.path} on ${node} is failing`, detail: "" })));
}
