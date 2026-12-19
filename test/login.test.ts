import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { createLoginCodes, type LoginRoute, signatureHeader } from "../src/login.ts";
import { fakeOutbox } from "../src/panels/fake.ts";
import { applyChanges, defaultSettings, type LoginLimits, renewSharedSecret } from "../src/settings.ts";
import { SECRET, sealed, setUp } from "./helpers.ts";

const LIMITS: LoginLimits = defaultSettings().login.limits;
const MINUTE = 60_000;

function clock(start = Date.UTC(2026, 11, 17, 8)) {
  let now = start;
  return { now: () => now, pass: (ms: number) => void (now += ms) };
}

const codes = (time = clock()) => ({ time, login: createLoginCodes({ secretKey: SECRET, now: time.now }) });
const request = (login: ReturnType<typeof createLoginCodes>, mobile = "09121234567", ip = "5.6.7.8") => login.request(mobile, ip, LIMITS);

test("a code has five digits and works once", () => {
  const { login } = codes();
  const first = request(login);
  assert.equal(first.status, "ok");
  const code = (first as { code: string }).code;
  assert.match(code, /^\d{5}$/);
  assert.deepEqual(login.check("09121234567", code, LIMITS), { status: "ok" });
  assert.deepEqual(login.check("09121234567", code, LIMITS), { status: "expired" });
});

test("a code typed in Persian digits is accepted", () => {
  const { login } = codes();
  const code = (request(login) as { code: string }).code;
  const persian = code.replace(/\d/g, (d) => "۰۱۲۳۴۵۶۷۸۹"[Number(d)]!);
  assert.deepEqual(login.check("09121234567", persian, LIMITS), { status: "ok" });
});

test("a new code cannot be asked for within the resend wait", () => {
  const { login, time } = codes();
  request(login);
  time.pass(20_000);
  assert.deepEqual(request(login), { status: "wait", seconds: 40 });
  time.pass(40_000);
  assert.equal(request(login).status, "ok");
});

test("a new code makes the old one useless", () => {
  const { login, time } = codes();
  const old = (request(login) as { code: string }).code;
  time.pass(MINUTE);
  const fresh = (request(login) as { code: string }).code;
  if (old !== fresh) assert.equal(login.check("09121234567", old, LIMITS).status, "wrong");
  assert.equal(login.check("09121234567", fresh, LIMITS).status, "ok");
});

test("a code expires after two minutes", () => {
  const { login, time } = codes();
  const code = (request(login) as { code: string }).code;
  time.pass(121_000);
  assert.deepEqual(login.check("09121234567", code, LIMITS), { status: "expired" });
});

test("five wrong tries end the code, even the right one after them", () => {
  const { login } = codes();
  const code = (request(login) as { code: string }).code;
  const wrong = code === "00000" ? "11111" : "00000";
  for (let left = 4; left >= 1; left--) assert.deepEqual(login.check("09121234567", wrong, LIMITS), { status: "wrong", triesLeft: left });
  assert.deepEqual(login.check("09121234567", wrong, LIMITS), { status: "expired" });
  assert.deepEqual(login.check("09121234567", code, LIMITS), { status: "expired" });
});

test("a number gets at most five codes an hour and ten a day", () => {
  const { login, time } = codes();
  for (let i = 0; i < 5; i++) {
    assert.equal(request(login).status, "ok", `code ${i + 1}`);
    time.pass(MINUTE);
  }
  assert.deepEqual(request(login), { status: "limited" });
  time.pass(60 * MINUTE);
  for (let i = 0; i < 5; i++) {
    assert.equal(request(login).status, "ok", `code ${i + 6}`);
    time.pass(MINUTE);
  }
  time.pass(60 * MINUTE);
  assert.deepEqual(request(login), { status: "limited" });
  time.pass(24 * 60 * MINUTE);
  assert.equal(request(login).status, "ok");
});

test("one address asks for at most twenty codes an hour, over any numbers", () => {
  const { login, time } = codes();
  for (let i = 0; i < 20; i++) assert.equal(request(login, `091200000${String(i).padStart(2, "0")}`).status, "ok");
  assert.deepEqual(request(login, "09129999998"), { status: "limited" });
  assert.equal(request(login, "09129999998", "9.9.9.9").status, "ok");
  time.pass(61 * MINUTE);
  assert.equal(request(login, "09129999997").status, "ok");
});

test("there is no code for a number that never asked", () => {
  const { login } = codes();
  assert.deepEqual(login.check("09121234567", "12345", LIMITS), { status: "expired" });
});

/* ---------- through HTTP, as the Saleor plugin calls it ---------- */

async function loginApp(change: object = {}) {
  const time = clock();
  const t = await setUp({ now: time.now });
  const { settings, secret } = renewSharedSecret(
    applyChanges(defaultSettings(), { shopName: "دنا", mainPanel: "fake" }, { allowFake: true }),
  );
  t.setSaved(sealed({ ...settings, login: { ...settings.login, enabled: (change as any).login?.enabled ?? true } }));
  const call = async (path: LoginRoute, body: object, key = secret, at = time.now(), signedFor: LoginRoute = path) => {
    const text = JSON.stringify(body);
    const header = signatureHeader(key, signedFor, text, at);
    const answer = await t.send("POST", `/api/login/${path}`, text, { "x-sms-login-signature": header });
    const answerText = await answer.text();
    return { status: answer.status, json: JSON.parse(answerText) as any, header, answerText, signed: answer.headers.get("x-sms-login-signature") };
  };
  return { t, time, call, secret };
}

const lastCode = () => fakeOutbox().at(-1)!.values.code!;

test("the plugin's signature is HMAC-SHA256 of time, route and body", () => {
  const header = signatureHeader("k", "send", '{"a":1}', 1_700_000_000_000);
  const expected = createHmac("sha256", "k").update('1700000000.send.{"a":1}').digest("hex");
  assert.equal(header, `t=1700000000,v2=${expected}`);
});

test("a body signed for /send is refused at /check", async () => {
  const { call } = await loginApp();
  const replayed = await call("check", { mobile: "09121234567", code: "12345", ip: "1.2.3.4" }, undefined, undefined, "send");
  assert.equal(replayed.status, 401);
});

test("the app signs its answer, bound to the request it answers", async () => {
  const { call, secret } = await loginApp();
  const sent = await call("send", { mobile: "09121234567", ip: "5.6.7.8" });
  const requestMac = /v2=([0-9a-f]{64})$/.exec(sent.header)![1];
  const expected = createHmac("sha256", secret).update(`answer.${requestMac}.${sent.answerText}`).digest("hex");
  assert.equal(sent.signed, `v2=${expected}`);
  const disabled = await call("check", { mobile: "bad", ip: "5.6.7.8" });
  assert.ok(disabled.signed?.startsWith("v2="));
});

test("a shopper gets a code by SMS and signs in with it", async () => {
  const { call } = await loginApp();
  const sent = await call("send", { mobile: "۰۹۱۲ ۱۲۳ ۴۵۶۷", ip: "5.6.7.8" });
  assert.deepEqual({ status: sent.status, json: sent.json }, { status: 200, json: { status: "sent", resendSeconds: 60 } });
  assert.equal(fakeOutbox().at(-1)!.to, "09121234567");
  assert.match(lastCode(), /^\d{5}$/);
  assert.deepEqual((await call("check", { mobile: "09121234567", code: lastCode(), ip: "5.6.7.8" })).json, {
    status: "ok",
    mobile: "09121234567",
  });
});

test("wrong, expired and limited answers reach the plugin", async () => {
  const { call, time } = await loginApp();
  await call("send", { mobile: "09121234567", ip: "1.1.1.1" });
  assert.deepEqual((await call("send", { mobile: "09121234567", ip: "1.1.1.1" })).json, { status: "wait", seconds: 60 });
  const wrong = lastCode() === "00000" ? "11111" : "00000";
  assert.deepEqual((await call("check", { mobile: "09121234567", code: wrong, ip: "1.1.1.1" })).json, { status: "wrong", triesLeft: 4 });
  time.pass(3 * MINUTE);
  assert.deepEqual((await call("check", { mobile: "09121234567", code: lastCode(), ip: "1.1.1.1" })).json, { status: "expired" });
  assert.deepEqual((await call("send", { mobile: "0212345678", ip: "1.1.1.1" })).json, { status: "invalid_mobile" });
});

test("requests the plugin did not sign, signed long ago or with another secret are refused", async () => {
  const { t, call, time } = await loginApp();
  const body = { mobile: "09121234567", ip: "1.1.1.1" };
  assert.equal((await t.send("POST", "/api/login/send", JSON.stringify(body))).status, 401);
  assert.equal((await call("send", body, "another-secret-entirely-000000000000000")).status, 401);
  assert.equal((await call("send", body, undefined, time.now() - 61_000)).status, 401);
  assert.equal((await call("check", { ...body, code: "12345" }, undefined, time.now() + 61_000)).status, 401);
  assert.equal((await call("send", body, undefined, time.now() - 30_000)).status, 200);
});

test("with login switched off, no code is sent", async () => {
  const { call } = await loginApp({ login: { enabled: false } });
  const before = fakeOutbox().length;
  assert.deepEqual((await call("send", { mobile: "09121234567", ip: "1.1.1.1" })).json, { status: "disabled" });
  assert.equal(fakeOutbox().length, before);
});

test("when no panel can send, the plugin hears 'failed' and the number may ask again at once", async () => {
  const { call } = await loginApp();
  assert.deepEqual((await call("send", { mobile: "09129999999", ip: "1.1.1.1" })).json, { status: "failed" });
  assert.deepEqual((await call("send", { mobile: "09129999999", ip: "1.1.1.1" })).json, { status: "failed" });
});

test("no code reaches the send log or the server log", async () => {
  const { t, call } = await loginApp();
  await call("send", { mobile: "09121234567", ip: "1.1.1.1" });
  const code = lastCode();
  await call("check", { mobile: "09121234567", code: code === "00000" ? "11111" : "00000", ip: "1.1.1.1" });
  await call("check", { mobile: "09121234567", code, ip: "1.1.1.1" });
  await call("send", { mobile: "09129999999", ip: "1.1.1.1" });
  const { entries } = await t.sendLog.list(0, 100);
  assert.ok(entries.length >= 2);
  assert.ok(entries.every((e) => e.message === "login"));
  const everything = JSON.stringify(entries) + t.printed.join("\n");
  assert.ok(!everything.includes(code), "the code is in a log");
});

test("all addresses in one IPv6 /64 count as one connection for the per-IP limit", () => {
  const { login } = codes();
  for (let i = 0; i < LIMITS.perIpHour; i++) {
    assert.equal(request(login, `0912000${String(i).padStart(4, "0")}`, `2001:db8:1:2::${i.toString(16)}`).status, "ok");
  }
  assert.equal(request(login, "09129999998", "2001:db8:1:2:ffff:1:2:3").status, "limited");
  assert.equal(request(login, "09129999998", "2001:0db8:0001:0003::1").status, "ok");
  assert.equal(request(login, "09129999997", "::ffff:5.6.7.8").status, "ok");
});

test("no more login texts than the shop-wide hourly ceiling, from any numbers and addresses", () => {
  const { login, time } = codes();
  const limits = { ...LIMITS, perShopHour: 3 };
  for (let i = 0; i < 3; i++) assert.equal(login.request(`0912000000${i}`, `5.6.7.${i}`, limits).status, "ok");
  assert.equal(login.request("09120000009", "9.9.9.9", limits).status, "limited");
  time.pass(61 * MINUTE);
  assert.equal(login.request("09120000009", "9.9.9.9", limits).status, "ok");
});

test("a new code after wrong tries resets only the tries, not the counters", () => {
  const { login, time } = codes();
  const limits = { ...LIMITS, perHour: 2, maxTries: 3 };
  login.request("09121234567", "5.6.7.8", limits);
  assert.deepEqual(login.check("09121234567", "00000", limits), { status: "wrong", triesLeft: 2 });
  time.pass(limits.resendSeconds * 1000);
  const second = login.request("09121234567", "5.6.7.8", limits) as { code: string };
  assert.match(second.code, /^\d{5}$/);
  assert.deepEqual(login.check("09121234567", "00000", limits), { status: "wrong", triesLeft: 2 });
  time.pass(limits.resendSeconds * 1000);
  assert.equal(login.request("09121234567", "5.6.7.8", limits).status, "limited");
  assert.deepEqual(login.check("09121234567", second.code, limits), { status: "ok" });
});
