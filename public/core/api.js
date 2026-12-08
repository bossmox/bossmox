/* Talking to BossMox's server. */
import { showLogin } from "./session.js";

export const signal = (url) =>
  fetch(url).then(async (res) => {
    const body = await res.json();
    if (res.status === 401) {
      showLogin("You've been signed out. Sign in again to continue.");
      throw new Error("signed out");
    }
    if (!res.ok) throw new Error(body.error);
    return body;
  });

/* Signing in */
export const post = (url, body) => fetch(url, { method: "POST", headers: { "Content-Type": "application/json", "X-BossMox": "1" }, body: JSON.stringify(body) });
