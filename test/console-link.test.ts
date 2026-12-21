/* Review 0.3.10 B: a console's own page asked for from another site gets the plain desktop. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { consoleFromElsewhere } from "../src/console-link.js";

test("a console address from another site loses its console part; BossMox's own tab, bookmarks and old browsers keep it", () => {
  for (const site of ["cross-site", "same-site"]) {
    assert.equal(consoleFromElsewhere("/", "/?shell=pve-node1", site), true, site);
    assert.equal(consoleFromElsewhere("/", "/?console=119&serial=serial0", site), true, site);
    assert.equal(consoleFromElsewhere("/", "/?look=dusk", site), false, "other addresses aren't touched");
    assert.equal(consoleFromElsewhere("/", "/?x=?&shell=pve-node1", site), true, "a second ? doesn't hide the key (round 1)");
    assert.equal(consoleFromElsewhere("/", "/?%73hell=pve-node1", site), true, "an encoded key is read as the page reads it");
    assert.equal(consoleFromElsewhere("/main.js", "/main.js?console=1", site), false);
  }
  assert.equal(consoleFromElsewhere("/", "/?shell=pve-node1", "same-origin"), false, "Open in new tab");
  assert.equal(consoleFromElsewhere("/", "/?shell=pve-node1", "none"), false, "a bookmark or typed address");
  assert.equal(consoleFromElsewhere("/", "/?shell=pve-node1", undefined), false);
  assert.equal(consoleFromElsewhere("/", "/?shell=pve-node1", ["cross-site", "x"]), false);
});
