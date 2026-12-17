/**
 * Kavenegar (کاوه‌نگار), verify lookup with an approved template.
 * Source: https://kavenegar.com/rest.html (verify/lookup, account/info, return codes) and the official library
 * https://github.com/kavenegar/kavenegar-node (kavenegar.js: POST form to /v1/{key}/{scope}/{method}.json).
 * The key is part of the address, so addresses are never logged or shown.
 * The values go in the order of the text as token, token2, token3, token10, token20. token, token2 and token3 may
 * hold no spaces, so their spaces become half-spaces; token10 and token20 accept a few.
 * 411: invalid receptor; 403: wrong key; 418: no credit; 424: template not found or not approved.
 */
import { call, field, form, noAnswer, reasonOf } from "./call.ts";
import type { MakePanel } from "./types.ts";

const TOKENS = ["token", "token2", "token3", "token10", "token20"] as const;
const address = (apiKey: string, path: string) => `https://api.kavenegar.com/v1/${encodeURIComponent(apiKey)}/${path}.json`;

const tokenValue = (name: (typeof TOKENS)[number], value: string) =>
  (name === "token10" || name === "token20" ? value : value.replace(/\s+/g, "‌")).slice(0, 100);

const statusOf = (body: Record<string, unknown>) => field(field(body, "return"), "status");
const messageOf = (body: Record<string, unknown>) => field(field(body, "return"), "message");
const firstEntry = (body: Record<string, unknown>) => {
  const entries = field(body, "entries");
  return Array.isArray(entries) ? entries[0] : entries;
};

export const kavenegar: MakePanel = (fetcher) => ({
  async send({ apiKey = "" }, { to, pattern, values, order }) {
    const tokens = Object.fromEntries(order.slice(0, TOKENS.length).map((name, i) => [TOKENS[i]!, tokenValue(TOKENS[i]!, values[name] ?? "")]));
    const reply = await call(fetcher, address(apiKey, "verify/lookup"), form({ receptor: to, template: pattern, ...tokens }));
    if (!reply || reply.status >= 500) return noAnswer;
    const status = statusOf(reply.body);
    const messageId = field(firstEntry(reply.body), "messageid");
    if (status === 200 && messageId !== undefined) return { status: "sent", messageId: String(messageId) };
    const reason = reasonOf(status, messageOf(reply.body));
    return status === 411 ? { status: "rejected", reason } : { status: "failed", reason };
  },
  async check({ apiKey = "" }) {
    const reply = await call(fetcher, address(apiKey, "account/info"), form({}));
    if (!reply || reply.status >= 500) return { ok: false, reason: noAnswer.reason };
    const credit = field(firstEntry(reply.body), "remaincredit");
    return statusOf(reply.body) === 200 && credit !== undefined
      ? { ok: true, credit: String(credit) }
      : { ok: false, reason: reasonOf(statusOf(reply.body), messageOf(reply.body)) };
  },
});
