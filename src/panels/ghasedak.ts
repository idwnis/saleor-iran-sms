/**
 * Ghasedak (قاصدک), OTP template sending.
 * Source: https://ghasedak.me/docs and the official library https://github.com/ghasedakapi/ghasedak_sms_node
 * (README "sendOtpSms": {receptors: [{mobile, clientReferenceId}], templateName, inputs: [{param, value}], udh};
 * header ApiKey; GetAccountInformation for credit). The address is the one in the documents
 * (gateway.ghasedak.me); the library uses gw.ghasedak.me.
 * The answer is {IsSuccess, StatusCode, Message, Data}; field names are read case-blind.
 * 401: wrong key; 418: no credit; 428: invalid template. No code for an invalid number is documented.
 */
import { randomUUID } from "node:crypto";
import { call, field, json, noAnswer, reasonOf } from "./call.ts";
import type { MakePanel } from "./types.ts";

const BASE = "https://gateway.ghasedak.me/rest/api/v1/WebService";

/** The first messageId anywhere in the data, which the documents do not pin down. */
function findMessageId(value: unknown, depth = 0): string {
  if (depth > 4 || typeof value !== "object" || value === null) return "";
  const own = field(value, "messageId");
  if (own !== undefined && own !== null) return String(own);
  for (const inner of Object.values(value)) {
    const found = findMessageId(inner, depth + 1);
    if (found) return found;
  }
  return "";
}

export const ghasedak: MakePanel = (fetcher) => ({
  async send({ apiKey = "" }, { to, pattern, values }) {
    const reply = await call(
      fetcher,
      `${BASE}/SendOtpSMS`,
      json(
        {
          receptors: [{ mobile: to, clientReferenceId: randomUUID() }],
          templateName: pattern,
          inputs: Object.entries(values).map(([param, value]) => ({ param, value })),
          udh: false,
        },
        { ApiKey: apiKey },
      ),
    );
    if (!reply || reply.status >= 500) return noAnswer;
    if (field(reply.body, "isSuccess") === true) return { status: "sent", messageId: findMessageId(field(reply.body, "data")) };
    return { status: "failed", reason: reasonOf(field(reply.body, "statusCode") ?? reply.status, field(reply.body, "message")) };
  },
  async check({ apiKey = "" }) {
    const reply = await call(fetcher, `${BASE}/GetAccountInformation`, {
      method: "GET",
      headers: { ApiKey: apiKey, Accept: "application/json" },
    });
    if (!reply || reply.status >= 500) return { ok: false, reason: noAnswer.reason };
    const credit = field(field(reply.body, "data"), "credit");
    return field(reply.body, "isSuccess") === true && credit !== undefined
      ? { ok: true, credit: String(credit) }
      : { ok: false, reason: reasonOf(field(reply.body, "statusCode") ?? reply.status, field(reply.body, "message")) };
  },
});
