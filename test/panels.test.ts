import assert from "node:assert/strict";
import { test } from "node:test";
import { createPanels, panelCatalog, type PanelId } from "../src/panels/index.ts";
import type { SendRequest } from "../src/panels/types.ts";

interface Seen {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string;
}

/** A fetch that answers with one prepared reply and remembers what was asked. */
function fakeFetch(reply: { status?: number; json?: unknown; text?: string } | "throw") {
  const seen: Seen[] = [];
  const fetcher = (async (url: string | URL, init: RequestInit = {}) => {
    seen.push({
      url: String(url),
      method: init.method ?? "GET",
      headers: Object.fromEntries(Object.entries((init.headers as Record<string, string>) ?? {}).map(([k, v]) => [k.toLowerCase(), v])),
      body: String(init.body ?? ""),
    });
    if (reply === "throw") throw new TypeError("fetch failed");
    return new Response(reply.text ?? JSON.stringify(reply.json ?? null), { status: reply.status ?? 200 });
  }) as typeof fetch;
  return { fetcher, seen };
}

const request: SendRequest = {
  to: "09121234567",
  pattern: "12345",
  values: { order: "۱۲۳۴", name: "علی رضایی" },
  order: ["name", "order"],
};

async function send(id: PanelId, codes: Record<string, string>, reply: Parameters<typeof fakeFetch>[0]) {
  const { fetcher, seen } = fakeFetch(reply);
  const result = await createPanels(fetcher)[id].send(codes, request);
  return { result, seen };
}

/* ---------- MeliPayamak ---------- */

const meli = { username: "shop", password: "secret-key" };

test("MeliPayamak sends the values in order to the base-number service", async () => {
  const { result, seen } = await send("melipayamak", meli, {
    json: { Value: "4568712345678901234", RetStatus: 1, StrRetStatus: "Ok" },
  });
  assert.deepEqual(result, { status: "sent", messageId: "4568712345678901234" });
  assert.equal(seen[0]!.url, "https://rest.payamak-panel.com/api/SendSMS/BaseServiceNumber");
  assert.equal(seen[0]!.method, "POST");
  const form = new URLSearchParams(seen[0]!.body);
  assert.equal(form.get("username"), "shop");
  assert.equal(form.get("password"), "secret-key");
  assert.equal(form.get("to"), "09121234567");
  assert.equal(form.get("bodyId"), "12345");
  assert.equal(form.get("text"), "علی رضایی;۱۲۳۴");
});

test("MeliPayamak: an invalid recipient is a rejection, wrong login and no credit are failures", async () => {
  assert.equal((await send("melipayamak", meli, { json: { Value: "18", RetStatus: 0 } })).result.status, "rejected");
  assert.equal((await send("melipayamak", meli, { json: { Value: "35", RetStatus: 0 } })).result.status, "rejected");
  const wrong = (await send("melipayamak", meli, { json: { Value: "0", RetStatus: 0 } })).result;
  assert.equal(wrong.status, "failed");
  assert.match((wrong as { reason: string }).reason, /0/);
  assert.equal((await send("melipayamak", meli, { json: { Value: "2", RetStatus: 0 } })).result.status, "failed");
  assert.equal((await send("melipayamak", meli, { status: 500, text: "oops" })).result.status, "failed");
  assert.equal((await send("melipayamak", meli, "throw")).result.status, "failed");
});

test("MeliPayamak's credit is read with GetCredit", async () => {
  const { fetcher, seen } = fakeFetch({ json: { Value: "1250", RetStatus: 1, StrRetStatus: "Ok" } });
  assert.deepEqual(await createPanels(fetcher).melipayamak.check(meli), { ok: true, credit: "1250" });
  assert.equal(seen[0]!.url, "https://rest.payamak-panel.com/api/SendSMS/GetCredit");
  const bad = fakeFetch({ json: { Value: "NULL", RetStatus: 0, StrRetStatus: "InvalidUserPass" } });
  assert.equal((await createPanels(bad.fetcher).melipayamak.check(meli)).ok, false);
});

/* ---------- sms.ir ---------- */

const smsir = { apiKey: "made-up-key" };

test("sms.ir sends the named values to the verify service", async () => {
  const { result, seen } = await send("smsir", smsir, {
    json: { status: 1, message: "موفق", data: { messageId: 89545112, cost: 1.0 } },
  });
  assert.deepEqual(result, { status: "sent", messageId: "89545112" });
  assert.equal(seen[0]!.url, "https://api.sms.ir/v1/send/verify");
  assert.equal(seen[0]!.headers["x-api-key"], "made-up-key");
  assert.deepEqual(JSON.parse(seen[0]!.body), {
    mobile: "09121234567",
    templateId: 12345,
    parameters: [
      { name: "order", value: "۱۲۳۴" },
      { name: "name", value: "علی رضایی" },
    ],
  });
});

test("sms.ir: an invalid mobile is a rejection, a wrong key or a missing template a failure", async () => {
  assert.equal((await send("smsir", smsir, { status: 400, json: { status: 104, message: "x" } })).result.status, "rejected");
  assert.equal((await send("smsir", smsir, { status: 401, json: { status: 10, message: "x" } })).result.status, "failed");
  assert.equal((await send("smsir", smsir, { status: 400, json: { status: 113, message: "x" } })).result.status, "failed");
});

test("sms.ir's pattern must be a number", async () => {
  const { fetcher, seen } = fakeFetch({ json: { status: 1 } });
  const result = await createPanels(fetcher).smsir.send(smsir, { ...request, pattern: "abc" });
  assert.equal(result.status, "failed");
  assert.equal(seen.length, 0);
});

test("sms.ir's credit is read from /v1/credit", async () => {
  const { fetcher, seen } = fakeFetch({ json: { status: 1, message: "موفق", data: 250.5 } });
  assert.deepEqual(await createPanels(fetcher).smsir.check(smsir), { ok: true, credit: "250.5" });
  assert.equal(seen[0]!.url, "https://api.sms.ir/v1/credit");
  assert.equal(seen[0]!.method, "GET");
});

/* ---------- Kavenegar ---------- */

const kave = { apiKey: "ABCD1234" };

test("Kavenegar sends the values in order as tokens, without spaces", async () => {
  const { result, seen } = await send("kavenegar", kave, {
    json: { return: { status: 200, message: "تایید شد" }, entries: [{ messageid: 8792343, status: 5 }] },
  });
  assert.deepEqual(result, { status: "sent", messageId: "8792343" });
  assert.equal(seen[0]!.url, "https://api.kavenegar.com/v1/ABCD1234/verify/lookup.json");
  const form = new URLSearchParams(seen[0]!.body);
  assert.equal(form.get("receptor"), "09121234567");
  assert.equal(form.get("template"), "12345");
  // token, token2 and token3 may hold no spaces: they become half-spaces.
  assert.equal(form.get("token"), "علی‌رضایی");
  assert.equal(form.get("token2"), "۱۲۳۴");
});

test("Kavenegar answers a single entry as an object too", async () => {
  const { result } = await send("kavenegar", kave, {
    json: { return: { status: 200, message: "ok" }, entries: { messageid: 55, status: 5 } },
  });
  assert.deepEqual(result, { status: "sent", messageId: "55" });
});

test("Kavenegar: an invalid receptor is a rejection, a wrong key or no credit a failure", async () => {
  assert.equal((await send("kavenegar", kave, { status: 411, json: { return: { status: 411, message: "x" } } })).result.status, "rejected");
  assert.equal((await send("kavenegar", kave, { status: 403, json: { return: { status: 403, message: "x" } } })).result.status, "failed");
  assert.equal((await send("kavenegar", kave, { status: 418, json: { return: { status: 418, message: "x" } } })).result.status, "failed");
});

test("Kavenegar's key never appears in a reason", async () => {
  const { result } = await send("kavenegar", kave, "throw");
  assert.equal(result.status, "failed");
  assert.doesNotMatch((result as { reason: string }).reason, /ABCD1234/);
});

test("Kavenegar's credit is read from account/info", async () => {
  const { fetcher, seen } = fakeFetch({ json: { return: { status: 200 }, entries: { remaincredit: 120000, type: "master" } } });
  assert.deepEqual(await createPanels(fetcher).kavenegar.check(kave), { ok: true, credit: "120000" });
  assert.equal(seen[0]!.url, "https://api.kavenegar.com/v1/ABCD1234/account/info.json");
});

/* ---------- the fake panel ---------- */

test("the fake panel keeps what it was given and fails on purpose for some numbers", async () => {
  const panels = createPanels(fetch);
  assert.deepEqual(await panels.fake.send({}, request), { status: "sent", messageId: "fake-1" });
  assert.equal((await panels.fake.send({}, { ...request, to: "09120000000" })).status, "rejected");
  assert.equal((await panels.fake.send({}, { ...request, to: "09129999999" })).status, "failed");
  const { fakeOutbox } = await import("../src/panels/fake.ts");
  assert.equal(fakeOutbox().at(-1)?.to, "09129999999");
});

test("every panel names the codes it needs", () => {
  assert.deepEqual(Object.keys(panelCatalog.melipayamak.codes), ["username", "password"]);
  assert.deepEqual(Object.keys(panelCatalog.smsir.codes), ["apiKey"]);
  assert.deepEqual(Object.keys(panelCatalog.kavenegar.codes), ["apiKey"]);
  assert.ok(panelCatalog.kavenegar.codes.apiKey!.isSecret);
});

/* ---------- Faraz SMS / IPPanel ---------- */

const ippanel = { apiKey: "made-up-ippanel-key", sender: "+983000505" };

test("IPPanel sends a pattern with named values and international numbers", async () => {
  const { result, seen } = await send("ippanel", ippanel, {
    json: { data: { message_outbox_ids: [1123594208] }, meta: { status: true, message: "انجام شد", message_code: "200-1" } },
  });
  assert.deepEqual(result, { status: "sent", messageId: "1123594208" });
  assert.equal(seen[0]!.url, "https://edge.ippanel.com/v1/api/send");
  assert.equal(seen[0]!.headers.authorization, "made-up-ippanel-key");
  assert.deepEqual(JSON.parse(seen[0]!.body), {
    sending_type: "pattern",
    from_number: "+983000505",
    code: "12345",
    recipients: ["+989121234567"],
    params: { order: "۱۲۳۴", name: "علی رضایی" },
  });
});

test("IPPanel's errors are failures with the panel's message", async () => {
  const { result } = await send("ippanel", ippanel, {
    status: 401,
    json: { data: null, meta: { status: false, message: "اطلاعات وارد شده صحیح نمی باشد", message_code: "400-1" } },
  });
  assert.equal(result.status, "failed");
  assert.match((result as { reason: string }).reason, /400-1/);
});

test("IPPanel's credit is read from payment/credit/mine", async () => {
  const { fetcher, seen } = fakeFetch({ json: { data: { credit: 6084722.5 }, meta: { status: true } } });
  assert.deepEqual(await createPanels(fetcher).ippanel.check(ippanel), { ok: true, credit: "6084722.5" });
  assert.equal(seen[0]!.url, "https://edge.ippanel.com/v1/api/payment/credit/mine");
});

/* ---------- Ghasedak ---------- */

const ghasedak = { apiKey: "made-up-ghasedak-key" };

test("Ghasedak sends a template by name with param/value inputs", async () => {
  const { result, seen } = await send("ghasedak", ghasedak, {
    json: { isSuccess: true, statusCode: 200, message: "با موفقیت انجام شد", data: { items: [{ messageId: "778899" }] } },
  });
  assert.deepEqual(result, { status: "sent", messageId: "778899" });
  assert.equal(seen[0]!.url, "https://gateway.ghasedak.me/rest/api/v1/WebService/SendOtpSMS");
  assert.equal(seen[0]!.headers.apikey, "made-up-ghasedak-key");
  const body = JSON.parse(seen[0]!.body);
  assert.equal(body.templateName, "12345");
  assert.equal(body.receptors[0].mobile, "09121234567");
  assert.deepEqual(body.inputs, [
    { param: "order", value: "۱۲۳۴" },
    { param: "name", value: "علی رضایی" },
  ]);
});

test("Ghasedak: success without a message id still counts, a wrong key or no credit is a failure", async () => {
  assert.deepEqual((await send("ghasedak", ghasedak, { json: { IsSuccess: true, StatusCode: 200, Data: {} } })).result, {
    status: "sent",
    messageId: "",
  });
  assert.equal((await send("ghasedak", ghasedak, { status: 401, json: { isSuccess: false, statusCode: 401, message: "x" } })).result.status, "failed");
  assert.equal((await send("ghasedak", ghasedak, { json: { isSuccess: false, statusCode: 418, message: "x" } })).result.status, "failed");
});

test("Ghasedak's credit is read from GetAccountInformation", async () => {
  const { fetcher, seen } = fakeFetch({ json: { isSuccess: true, statusCode: 200, data: { credit: 5000, plan: "x" } } });
  assert.deepEqual(await createPanels(fetcher).ghasedak.check(ghasedak), { ok: true, credit: "5000" });
  assert.equal(seen[0]!.url, "https://gateway.ghasedak.me/rest/api/v1/WebService/GetAccountInformation");
  assert.equal(seen[0]!.method, "GET");
});

/* ---------- MaxSMS (Panelchi API) ---------- */

const maxsms = { apiKey: "made-up-maxsms-key", sender: "10001" };

test("MaxSMS sends a pattern with variables to api.panelchi.com", async () => {
  const { result, seen } = await send("maxsms", maxsms, {
    status: 201,
    json: { data: { cost: "1540.00", message: "…", uid: "17765023114093517", status: "CREATED" }, meta: { message: "ok" } },
  });
  assert.deepEqual(result, { status: "sent", messageId: "17765023114093517" });
  assert.equal(seen[0]!.url, "https://api.panelchi.com/sms/pattern");
  assert.equal(seen[0]!.headers.authorization, "Bearer made-up-maxsms-key");
  assert.deepEqual(JSON.parse(seen[0]!.body), {
    pattern: "12345",
    variables: { order: "۱۲۳۴", name: "علی رضایی" },
    recipient: "+989121234567",
    sourceNumber: "10001",
  });
});

test("MaxSMS: a blacklisted recipient is a rejection, no balance a failure", async () => {
  const problem = (status: number, code: number) => ({ status, json: { title: "x", code, detail: "جزئیات" } });
  assert.equal((await send("maxsms", maxsms, problem(422, 3016))).result.status, "rejected");
  const broke = (await send("maxsms", maxsms, problem(400, 2001))).result;
  assert.equal(broke.status, "failed");
  assert.match((broke as { reason: string }).reason, /2001/);
  assert.equal((await send("maxsms", maxsms, problem(401, 401))).result.status, "failed");
});

test("MaxSMS's balance is read from account/info", async () => {
  const { fetcher, seen } = fakeFetch({
    json: { data: { accountInfo: {}, wallet: { availableBalance: "120.00", lockedBalance: "0", totalBalance: "120.00", unit: "SMS" } } },
  });
  assert.deepEqual(await createPanels(fetcher).maxsms.check(maxsms), { ok: true, credit: "120.00 SMS" });
  assert.equal(seen[0]!.url, "https://api.panelchi.com/account/info");
});

test("the sender line has a default where the panel names one", () => {
  assert.equal(panelCatalog.maxsms.codes.sender!.defaultValue, "10001");
  assert.deepEqual(Object.keys(panelCatalog.ippanel.codes), ["apiKey", "sender"]);
  assert.deepEqual(Object.keys(panelCatalog.ghasedak.codes), ["apiKey"]);
});
