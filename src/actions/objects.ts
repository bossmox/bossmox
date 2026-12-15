import { objectFormFor, objectType } from "../objects.js";
import { HttpError } from "../http-error.js";
import { text } from "../checks.js";
import type { ActionContext } from "../server.js";
import type { Action } from "./action.js";

/** Proxmox's own rule for these IDs (pve-configid). */
const ID = /^[a-z][a-z0-9_-]{1,39}$/i;

/** Frame 1 (ADR 0055): add, change and delete any described type of thing. */
export function objectActions(c: ActionContext): Record<string, Action> {
  const { pve } = c;
  const idOf = (body: Record<string, unknown>) => {
    const id = text(body.id, 40);
    if (!ID.test(id)) throw new HttpError(400, "That request isn't valid.");
    return id;
  };
  return {
    "object-add": async (_name, who, body) => {
      const type = objectType(body.kind);
      await pve.post<null>(type.list, who, objectFormFor(type, body.values, true));
      return null;
    },
    "object-edit": async (_name, who, body) => {
      const type = objectType(body.kind);
      const id = idOf(body);
      await pve.put<null>(type.item(id), who, objectFormFor(type, body.values, false));
      return null;
    },
    "object-delete": async (_name, who, body) => {
      const type = objectType(body.kind);
      const id = idOf(body);
      // The confirm names the thing (rule 3): a request for a different one wasn't the one confirmed.
      if (body.confirm !== id) throw new HttpError(400, "That wasn't confirmed.");
      await pve.delete<null>(type.item(id), who);
      return null;
    },
  };
}
