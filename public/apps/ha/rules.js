/* The High availability app's Rules tab (ADR 0057): which nodes guests prefer, and which guests stay together or apart. */
import { $, esc } from "../../core/dom.js";
import { confirmAction, dialog, formError } from "../../core/dialog.js";
import { runAction } from "../../core/tasks.js";
import { cluster, onlineNodes } from "../../core/live.js";
import { NEXT, onChange, onClick } from "../../core/events.js";
import { emit, onSignOut } from "../../core/bus.js";
import { my } from "./state.js";

const names = (s, sids) => sids.map((sid) => s.guests.find((g) => g.sid === sid)?.name ?? sid);
const joined = (list) => (list.length <= 1 ? list.join("") : `${list.slice(0, -1).join(", ")} and ${list.at(-1)}`);

/** A rule in one sentence. */
export function ruleWords(s, r) {
  const who = joined(names(s, r.resources));
  if (r.type === "resource-affinity") return r.affinity === "negative" ? `${who} stay on separate nodes.` : `${who} stay together on one node.`;
  const byPri = [...r.nodes].sort((a, b) => b.priority - a.priority);
  const tiers = [...new Set(byPri.map((n) => n.priority))].map((p) => joined(byPri.filter((n) => n.priority === p).map((n) => n.name)));
  const where = tiers.length > 1 ? `${tiers[0]} first, then ${tiers.slice(1).join(", then ")}` : tiers[0];
  if (r.affinity === "negative") return `${who} ${r.strict ? "never run on" : "avoid"} ${joined(r.nodes.map((n) => n.name))}.`;
  return `${who} ${r.strict ? "run only on" : "prefer"} ${where}${r.strict ? "" : ", and may run anywhere if none of those is up"}.`;
}

export function rulesPane(s) {
  if (!s.rules) {
    const groups = s.groups ?? [];
    return `<p class="meta">This cluster runs Proxmox VE 8, which has HA groups instead of rules. BossMox shows them; changing them comes with rules, in Proxmox VE 9.</p>
      ${groups.map((g) => `<div class="snap"><div><b>${esc(g.group)}</b><small>Nodes: ${esc(g.nodes.map((n) => (n.priority ? `${n.name} (priority ${n.priority})` : n.name)).join(", "))}.${g.restricted ? " Only these nodes." : ""}${g.nofailback ? " Doesn't go back to the preferred node." : ""}${g.comment ? ` ${esc(g.comment)}` : ""}</small></div></div>`).join("") || `<p class="empty">No groups.</p>`}`;
  }
  const top = `<div class="setbtnrow"><p class="meta">Rules tell HA where guests should run: on chosen nodes, together, or apart.</p><button class="btn primary" data-haruleadd="1" ${s.guests.length ? "" : "disabled"}>Add a rule</button></div>`;
  if (!s.rules.length)
    return `${top}<p class="empty">${s.guests.length ? "No rules: HA starts guests wherever there's room." : "Protect a guest first: a rule can only name guests HA looks after."}</p>`;
  return `${top}${s.rules
    .map(
      (r) =>
        `<div class="snap"><div><b>${esc(r.rule)}</b>${r.disabled ? ` <span class="habadge paused">turned off</span>` : ""}<small>${esc(ruleWords(s, r))}${r.comment ? ` ${esc(r.comment)}` : ""}</small></div><div class="actions"><button class="btn" data-haruleedit="${esc(r.rule)}">Change</button><button class="btn" data-haruledel="${esc(r.rule)}">Delete</button></div></div>`,
    )
    .join("")}`;
}

/** The rule being added or changed: what the dialog started from. */
let editing = null;
/** A new rule as typed, kept until Proxmox takes it, so a refused one isn't typed again (review 0.3.9 U). */
let draft = null;

function askRule(rule) {
  const s = my.status;
  if (!s?.rules) return;
  const r = rule ?? draft ?? { rule: "", type: "node-affinity", resources: [], nodes: [], strict: false, affinity: "positive", comment: "", disabled: false };
  // The rules' digest as this dialog read them: a background read while it's open mustn't refresh it (review 0.3.9 round 2).
  editing = { adding: !rule, rule: r.rule, digest: s.rulesDigest || undefined };
  const nodes = (cluster()?.nodes ?? []).map((n) => n.name);
  const pri = new Map(r.nodes.map((n) => [n.name, n.priority]));
  const type = (k, label) => `<option value="${k}" ${r.type === k ? "selected" : ""}>${label}</option>`;
  dialog(`<h3>${rule ? `Change ${esc(r.rule)}` : "Add a rule"}</h3>
    <p class="meta">HA follows a rule as soon as it's saved, which can move running guests now.</p>
    ${rule ? "" : `<label class="field"><span>Name</span><input id="hrname" maxlength="64" placeholder="like keep-db-on-node1" autocomplete="off" value="${esc(r.rule)}"></label>`}
    <label class="field"><span>What it does</span><select id="hrtype" ${rule ? "disabled" : ""}>${type("node-affinity", "Keep guests on chosen nodes")}${type("resource-affinity", "Keep guests together, or apart")}</select></label>
    <fieldset class="hapick"><legend>Guests</legend>${s.guests.map((g) => `<label class="check"><input type="checkbox" name="hrguest" value="${esc(g.sid)}" ${r.resources.includes(g.sid) ? "checked" : ""}> ${esc(g.name)} <small>on ${esc(g.node)}</small></label>`).join("")}</fieldset>
    <div id="hrnodeaff" ${r.type === "node-affinity" ? "" : "hidden"}>
      <label class="field"><span>These nodes are</span><select id="hrnodeway"><option value="positive" ${r.affinity === "positive" ? "selected" : ""}>Where they run</option><option value="negative" ${r.affinity === "negative" ? "selected" : ""}>Where they don't run</option></select></label>
      <fieldset class="hapick"><legend>Nodes, and how much each is preferred (higher first)</legend>${nodes.map((n) => `<label class="check hanode"><input type="checkbox" name="hrnode" value="${esc(n)}" ${pri.has(n) ? "checked" : ""}> ${esc(n)} <input type="number" class="hrpri" data-node="${esc(n)}" min="0" max="1000" value="${Number(pri.get(n) ?? 0)}" aria-label="Priority of ${esc(n)}"></label>`).join("")}</fieldset>
      <label class="check"><input type="checkbox" id="hrstrict" ${r.strict ? "checked" : ""}> Strict: if none of the nodes it allows is up, HA leaves the guests off rather than start them elsewhere</label>
    </div>
    <div id="hrresaff" ${r.type === "resource-affinity" ? "" : "hidden"}>
      <label class="field"><span>The guests stay</span><select id="hrresway"><option value="positive" ${r.affinity === "positive" ? "selected" : ""}>Together on one node</option><option value="negative" ${r.affinity === "negative" ? "selected" : ""}>On separate nodes</option></select></label>
    </div>
    <label class="field"><span>Notes</span><input id="hrnote" maxlength="4096" value="${esc(r.comment)}"></label>
    <label class="check"><input type="checkbox" id="hrdisabled" ${r.disabled ? "checked" : ""}> Turned off: kept, but HA ignores it</label>
    <p class="loginerr" id="formerr" hidden></p>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" data-hrsave="1">${rule ? "Save" : "Add"}</button></div>`);
}

function saveRule() {
  if (!editing) return;
  const type = $("#hrtype").value;
  const rule = {
    rule: editing.adding ? $("#hrname").value.trim() : editing.rule,
    type,
    resources: [...document.querySelectorAll('input[name="hrguest"]:checked')].map((i) => i.value),
    nodes: [...document.querySelectorAll('input[name="hrnode"]:checked')].map((i) => ({ name: i.value, priority: Number($(`.hrpri[data-node="${CSS.escape(i.value)}"]`).value || 0) })),
    strict: $("#hrstrict").checked,
    affinity: type === "node-affinity" ? $("#hrnodeway").value : $("#hrresway").value,
    comment: $("#hrnote").value,
    disabled: $("#hrdisabled").checked,
  };
  if (!/^[A-Za-z][A-Za-z0-9_-]{1,63}$/.test(rule.rule)) return formError("The name starts with a letter, then letters, numbers, - and _ (2 to 64).");
  if (!rule.resources.length) return formError("Pick the guests the rule is for.");
  if (type === "resource-affinity" && rule.resources.length < 2) return formError("Keeping guests together or apart needs at least two of them.");
  if (type === "node-affinity" && !rule.nodes.length) return formError("Pick at least one node.");
  if (rule.nodes.some((n) => !Number.isInteger(n.priority) || n.priority < 0 || n.priority > 1000)) return formError("A node's priority is a whole number from 0 to 1000.");
  const { adding, digest } = editing;
  editing = null;
  if (adding) draft = rule;
  // The rules as the page read them: Proxmox refuses a change made over someone else's.
  const sent = adding ? rule : { ...rule, digest };
  runAction("ha-rule-save", onlineNodes()[0], `${adding ? "Adding" : "Saving"} the rule ${rule.rule}`, { rule: sent, adding }, () => {
    draft = null;
    emit("ha-changed");
  });
}

/* Buttons and fields this module answers (ADR 0046). */
onClick("haruleadd", () => askRule(null));
onClick("haruleedit", (d) => {
  const r = my.status?.rules?.find((x) => x.rule === d.haruleedit);
  if (r) askRule(r);
});
onClick("haruledel", (d) => {
  const r = my.status?.rules?.find((x) => x.rule === d.haruledel);
  if (!r) return;
  confirmAction(
    `Delete the rule ${r.rule}?`,
    `${ruleWords(my.status, r)} HA stops following it; the guests stay where they are.`,
    `Delete ${r.rule}`,
    () => runAction("ha-rule-delete", onlineNodes()[0], `Deleting the rule ${r.rule}`, { rule: r.rule, confirm: r.rule }, () => emit("ha-changed")),
    true,
  );
});
onClick("hrsave", () => saveRule());
onChange((e) => {
  if (e.target.id !== "hrtype") return NEXT;
  $("#hrnodeaff").hidden = e.target.value !== "node-affinity";
  $("#hrresaff").hidden = e.target.value !== "resource-affinity";
});

onSignOut(() => {
  editing = null;
  draft = null;
});
