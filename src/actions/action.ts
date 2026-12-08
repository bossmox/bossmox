import type { Session } from "../auth.js";

/** One named thing BossMox can change on Proxmox. There is no general pass-through: every action is listed. */
/** `address` is where the request came from, for actions that take a password (sign-in limits, R13). */
/** Most give back a Proxmox task to follow; a few (Add a node's steps) give back what the next screen shows. */
export type Action = (name: string, who: Session, body: Record<string, unknown>, address?: string) => Promise<string | null | Record<string, unknown>>;
