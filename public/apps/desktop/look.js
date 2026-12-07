/* The look picker and the clock. */
import { $ } from "../../core/dom.js";

/* Look picker: remembered per browser */
const LOOKS = [
  ["daylight", "Daylight"],
  ["dusk", "Dusk"],
  ["workbench", "Workbench"],
];

export function setLook(k) {
  if (!["daylight", "dusk", "workbench"].includes(k)) k = "daylight";
  document.documentElement.dataset.look = k;
  try {
    localStorage.setItem("bossmox-look", k);
  } catch {
    /* still works, just not remembered */
  }
  $("#lookpick").value = k;
}

$("#looks").insertAdjacentHTML("beforeend", `<select id="lookpick" aria-label="Look">${LOOKS.map(([k, l]) => `<option value="${k}">${l}</option>`).join("")}</select>`);

$("#lookpick").addEventListener("change", (e) => setLook(e.target.value));

export function tick() {
  $("#clock").textContent = new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}
