/** A pretend panel for tests and the local demo. It sends nothing. */
import type { Panel, SendRequest } from "./types.ts";

const outbox: SendRequest[] = [];
/** What the fake panel was asked to send, oldest first. Kept in memory only. */
export const fakeOutbox = () => outbox;

export const fake = (): Panel => ({
  async send(_codes, request) {
    outbox.push(structuredClone(request));
    if (outbox.length > 200) outbox.shift();
    if (request.to.endsWith("0000")) return { status: "rejected", reason: "fake: rejected number" };
    if (request.to.endsWith("9999")) return { status: "failed", reason: "fake: panel down" };
    sent += 1;
    return { status: "sent", messageId: `fake-${sent}` };
  },
  async check() {
    return { ok: true, credit: "∞" };
  },
});
let sent = 0;
