import type { Session } from "../auth.js";

/** One named thing BossMox can change on Proxmox. There is no general pass-through: every action is listed. */
/** `address` is where the request came from, for actions that take a password (sign-in limits, R13). */
export type Action = (name: string, who: Session, body: Record<string, unknown>, address?: string) => Promise<string | null>;
