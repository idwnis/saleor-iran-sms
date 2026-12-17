/**
 * MeliPayamak (ملی پیامک), shared service line with an approved text ("SendByBaseNumber").
 * Source: https://www.melipayamak.com/api/sendbybasenumber/ and https://www.melipayamak.com/api/getcredit/
 * and the official library https://github.com/Melipayamak/melipayamak-node (src/sms/rest.js: POST form to
 * rest.payamak-panel.com/api/SendSMS/BaseServiceNumber with username, password, text, to, bodyId).
 * The variables go in the order of the approved text, separated by ";".
 */
import { call, field, form, noAnswer, reasonOf } from "./call.ts";
import type { MakePanel } from "./types.ts";

const BASE = "https://rest.payamak-panel.com/api/SendSMS";
/** 18: invalid recipient; 35: the number is on the operator's blacklist. */
const BAD_NUMBER = new Set(["18", "35"]);

export const melipayamak: MakePanel = (fetcher) => ({
  async send({ username = "", password = "" }, { to, pattern, values, order }) {
    const text = order.map((name) => (values[name] ?? "").replaceAll(";", "؛")).join(";");
    const reply = await call(fetcher, `${BASE}/BaseServiceNumber`, form({ username, password, text, to, bodyId: pattern }));
    if (!reply || reply.status >= 500) return noAnswer;
    const value = String(field(reply.body, "Value") ?? "");
    // A record id is long; short numbers are error codes.
    if (/^\d{15,}$/.test(value)) return { status: "sent", messageId: value };
    const reason = reasonOf(value, field(reply.body, "StrRetStatus"));
    return BAD_NUMBER.has(value) ? { status: "rejected", reason } : { status: "failed", reason };
  },
  async check({ username = "", password = "" }) {
    const reply = await call(fetcher, `${BASE}/GetCredit`, form({ username, password }));
    if (!reply || reply.status >= 500) return { ok: false, reason: noAnswer.reason };
    const value = String(field(reply.body, "Value") ?? "");
    return field(reply.body, "RetStatus") === 1 && /^[\d.]+$/.test(value)
      ? { ok: true, credit: value }
      : { ok: false, reason: reasonOf(value, field(reply.body, "StrRetStatus")) };
  },
});
