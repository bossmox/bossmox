/**
 * Which Help topics are open (ADR 0052). Going to an article opens its topic, so where you are shows in the list; it
 * does that once per article, so the topic you're reading can still be collapsed (0.3.5 report from Rocky, 2026-12-11).
 * Kept free of the page so it's tested on its own.
 */
export function showArticleTopic(state, topicId, article) {
  if (!topicId || state.shownFor === article) return;
  state.open.add(topicId);
  state.shownFor = article;
}
