/**
 * Faraz SMS / IPPanel, pattern sending on the Edge API.
 * Source: https://ippanelcom.github.io/Edge-Document/docs/send/pattern, .../docs/auth/ and
 * .../docs/payment/my-credit (POST https://edge.ippanel.com/v1/api/send with header "Authorization: <key>",
 * {sending_type: "pattern", from_number, code, recipients, params}; numbers in +98 form; one recipient).
 * Only two error codes are documented (400-1 wrong key, 400-2 invalid input), so every error is a failure.
 */
import { call, field, international, json, noAnswer, reasonOf } from "./call.ts";
import type { MakePanel } from "./types.ts";

const BASE = "https://edge.ippanel.com/v1/api";
const meta = (body: Record<string, unknown>) => field(body, "meta");

export const ippanel: MakePanel = (fetcher) => ({
  async send({ apiKey = "", sender = "" }, { to, pattern, values }) {
    const reply = await call(
      fetcher,
      `${BASE}/send`,
      json(
        { sending_type: "pattern", from_number: sender, code: pattern, recipients: [international(to)], params: values },
        { Authorization: apiKey },
      ),
    );
    if (!reply || reply.status >= 500) return noAnswer;
    const ids = field(field(reply.body, "data"), "message_outbox_ids");
    if (field(meta(reply.body), "status") === true && Array.isArray(ids) && ids.length) {
      return { status: "sent", messageId: String(ids[0]) };
    }
    return { status: "failed", reason: reasonOf(field(meta(reply.body), "message_code"), field(meta(reply.body), "message")) };
  },
  async check({ apiKey = "" }) {
    const reply = await call(fetcher, `${BASE}/payment/credit/mine`, {
      method: "GET",
      headers: { Authorization: apiKey, Accept: "application/json" },
    });
    if (!reply || reply.status >= 500) return { ok: false, reason: noAnswer.reason };
    const credit = field(field(reply.body, "data"), "credit");
    return field(meta(reply.body), "status") === true && credit !== undefined
      ? { ok: true, credit: String(credit) }
      : { ok: false, reason: reasonOf(field(meta(reply.body), "message_code"), field(meta(reply.body), "message")) };
  },
});
