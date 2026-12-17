/**
 * sms.ir, verify (template) sending.
 * Source: https://sms.ir/rest-api/ and the official library https://github.com/IPeCompany/SmsPanelV2.nodejs
 * (index.js: POST https://api.sms.ir/v1/send/verify with header X-API-KEY and {mobile, templateId, parameters};
 * GET https://api.sms.ir/v1/credit).
 * Status 1 is success; 104 an invalid mobile; 10 a wrong key; 102 no credit; 113 an unknown template.
 */
import { call, field, json, noAnswer, reasonOf } from "./call.ts";
import type { MakePanel } from "./types.ts";

const BASE = "https://api.sms.ir/v1";

export const smsir: MakePanel = (fetcher) => ({
  async send({ apiKey = "" }, { to, pattern, values }) {
    if (!/^\d+$/.test(pattern)) return { status: "failed", reason: "شناسه قالب sms.ir باید عدد باشد (template id must be a number)" };
    const parameters = Object.entries(values).map(([name, value]) => ({ name, value }));
    const reply = await call(
      fetcher,
      `${BASE}/send/verify`,
      json({ mobile: to, templateId: Number(pattern), parameters }, { "X-API-KEY": apiKey }),
    );
    if (!reply || reply.status >= 500) return noAnswer;
    const status = field(reply.body, "status");
    const messageId = field(field(reply.body, "data"), "messageId");
    if (status === 1 && messageId !== undefined) return { status: "sent", messageId: String(messageId) };
    const reason = reasonOf(status, field(reply.body, "message"));
    return status === 104 ? { status: "rejected", reason } : { status: "failed", reason };
  },
  async check({ apiKey = "" }) {
    const reply = await call(fetcher, `${BASE}/credit`, { method: "GET", headers: { "X-API-KEY": apiKey, Accept: "application/json" } });
    if (!reply || reply.status >= 500) return { ok: false, reason: noAnswer.reason };
    const credit = field(reply.body, "data");
    return field(reply.body, "status") === 1 && typeof credit === "number"
      ? { ok: true, credit: String(credit) }
      : { ok: false, reason: reasonOf(field(reply.body, "status"), field(reply.body, "message")) };
  },
});
