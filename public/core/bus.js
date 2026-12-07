/*
 * Messages between pieces that mustn't know each other (ADR 0046). One piece says what happened; any piece that cares
 * listens. Topics are plain names. test/front-end-walls.test.ts checks that every topic said is heard and every topic
 * heard is said, so a misspelt one fails.
 */
const heard = new Map();

export function listen(topic, fn) {
  if (!heard.has(topic)) heard.set(topic, []);
  heard.get(topic).push(fn);
}
/** Tells every listener; the promise settles when they all have (await it to wait for a reload). */
export function emit(topic, ...args) {
  return Promise.all((heard.get(topic) ?? []).map((fn) => fn(...args)));
}

/**
 * What each piece forgets at sign-out. Here, in the one module that imports nothing, so a piece can add its step while
 * the page's other modules are still loading.
 */
export function onSignOut(fn) {
  listen("signed-out", fn);
}
