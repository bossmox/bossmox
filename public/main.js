/* Starts the page (ADR 0046): the only file that lists every app. */
// Modules that set up listeners when loaded, in the order the page has always set them up.
import "./features/usage.js";
import "./core/events.js";
import { setLook, tick } from "./apps/desktop/look.js";
import "./core/session.js";
import { refresh } from "./core/live.js";
// The apps, in the order their icons sit on a new desktop. Each registers its window as it loads.
import "./apps/vms/list.js";
import "./apps/create/create.js";
import "./apps/nodes/nodes.js";
import "./apps/nodes/add-node.js";
import "./apps/nodes/remove-node.js";
import "./apps/nodes/shutdown-all.js";
import "./apps/storage/storage.js";
import "./apps/network/network.js";
import "./apps/tasks/tasks.js";
import "./apps/backups/backups.js";
import "./apps/ha/ha.js";
import "./apps/health/health.js";
import "./apps/settings/settings.js";
import "./apps/help/help.js";
import "./apps/console/terminal.js";
import "./apps/console/console.js";
import "./apps/desktop/side.js";
import "./apps/desktop/update.js";
import { drawIcons } from "./apps/desktop/icons.js";

const q = new URLSearchParams(location.search);
let saved = null;
try {
  saved = localStorage.getItem("bossmox-look");
} catch {
  /* use the default */
}
drawIcons(["vms", "create", "monitor", "storage", "network", "tasklog", "backups", "ha", "health", "settings", "help", "terminal", "console"]);
setLook(q.get("look") || saved || "daylight");
tick();
setInterval(tick, 20000);
refresh();
