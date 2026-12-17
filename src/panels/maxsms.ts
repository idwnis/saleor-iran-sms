/**
 * SMS Panel MaxSMS (مکث اس ام اس), whose web service is the Panelchi API.
 * Source: https://maxsms.co/webservice/ (links to the documents), https://docs.panelchi.com/,
 * https://docs.panelchi.com/errors.html and the OpenAPI file https://docs.panelchi.com/specs/openapi.Panelchi.yaml
 * (POST https://api.panelchi.com/sms/pattern, "Authorization: Bearer <key>",
 * {pattern, variables, recipient: "+98…", sourceNumber: "10001"}; answer 201 {data: {uid, cost, status}};
 * errors as application/problem+json {title, code, detail}; GET /account/info → data.wallet.availableBalance).
 * 3016: recipient blacklisted; 2001: not enough balance; 3002/3013/3014/3015: pattern problems.
 */
import { call, field, international, json, noAnswer, reasonOf } from "./call.ts";
import type { MakePanel } from "./types.ts";

const BASE = "https://api.panelchi.com";

export const maxsms: MakePanel = (fetcher) => ({
  async send({ apiKey = "", sender = "10001" }, { to, pattern, values }) {
    const reply = await call(
      fetcher,
      `${BASE}/sms/pattern`,
      json({ pattern, variables: values, recipient: international(to), sourceNumber: sender }, { Authorization: `Bearer ${apiKey}` }),
    );
    if (!reply || reply.status >= 500) return noAnswer;
    const uid = field(field(reply.body, "data"), "uid");
    if (reply.status < 300 && uid !== undefined) return { status: "sent", messageId: String(uid) };
    const code = field(reply.body, "code") ?? reply.status;
    const reason = reasonOf(code, field(reply.body, "detail") ?? field(reply.body, "title"));
    return code === 3016 ? { status: "rejected", reason } : { status: "failed", reason };
  },
  async check({ apiKey = "" }) {
    const reply = await call(fetcher, `${BASE}/account/info`, {
      method: "GET",
      headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
    });
    if (!reply || reply.status >= 500) return { ok: false, reason: noAnswer.reason };
    const wallet = field(field(reply.body, "data"), "wallet");
    const balance = field(wallet, "availableBalance");
    return reply.status < 300 && balance !== undefined
      ? { ok: true, credit: [balance, field(wallet, "unit")].filter(Boolean).join(" ") }
      : { ok: false, reason: reasonOf(field(reply.body, "code") ?? reply.status, field(reply.body, "detail") ?? field(reply.body, "title")) };
  },
});
