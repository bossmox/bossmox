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
export function emit(topic, ...args) {
  for (const fn of heard.get(topic) ?? []) fn(...args);
}
