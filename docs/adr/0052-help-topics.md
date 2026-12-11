# 0052: Help with topics, articles under them, and search

**Date:** 2026-12-11. **Status:** accepted. Plan: 0.3.5 item F. Amends ADR 0044.

## Context

Rocky (2026-12-10): "our help menu is not orgranized very well, and it's just kind of a jumbled mess - we should have topics, with documents under the topics - like a normal help menu would have". Then "yes - both": the layout, and articles for the features that had none.

Until 0.3.5 the Help window listed the twelve upgrade articles in one list sorted by title, under one heading. Nothing else in BossMox had an article.

## Decision

- **Topics in a fixed table on the server** (`HELP_TOPICS`, `src/help.ts`), each with its articles in reading order. The article keys BossMox reads are those in the table, so a request still never names a file (ADR 0044). `/api/help` sends the articles with the topics, each topic listing only the articles that copy has.
- **Seven topics:** Updating and restarting nodes; Moving VMs and containers; High availability (HA); Shut down everything; Nodes in the cluster; Health check and Settings; Upgrading Proxmox VE 8 to 9 (the twelve articles there before, in the upgrade checker's order). Fifteen new articles cover the first six.
- **The window:** topics down the side, each opening to its articles; the open article's topic is always open. The article shows its topic and place ("2 of 3") and a button to the next one in the topic.
- **Search** across titles and text, in the page, since the whole set already arrives at once. An article must hold every word typed; title matches come first; each result shows its topic and a piece of the text.
- **A Help link in each feature's window** opens its article: Health check, Settings, the move-network fix, the update / restart / upgrade start windows, the run window when guests stayed away, Move, Move a disk, Add a node, Remove a node, Shut down everything.
- **Article shapes.** Upgrade articles keep ADR 0044's five sections. Feature articles answer: what it does, how to use it, what BossMox checks first, if something goes wrong, and Proxmox's own page. Both are checked by tests: the sections in order, links only to Proxmox's sites or BossMox's repository, no names or addresses from a real cluster.

## Consequences

- Each new feature's plan includes its Help article and its place in a topic; a key in the table without a file is a failing test, and so is a file in no topic.
- Articles are checked against the code by a second reader before each release, as any other claim BossMox makes.
