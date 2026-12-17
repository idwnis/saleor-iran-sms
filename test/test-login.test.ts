import assert from "node:assert/strict";
import { test } from "node:test";
import { fake } from "../src/panels/fake.ts";
import { setUp } from "./helpers.ts";

test("the test login page and the pretend phone are not there unless TEST_LOGIN is on", async () => {
  const { send } = await setUp({ isTestLoginOn: false });
  assert.equal((await send("GET", "/test-login")).status, 404);
  assert.equal((await send("GET", "/test-login/outbox")).status, 404);
});

test("the test login page talks only to this app and to Saleor's API", async () => {
  const { send } = await setUp();
  const response = await send("GET", "/test-login");
  assert.equal(response.status, 200);
  const policy = response.headers.get("content-security-policy") ?? "";
  assert.match(policy, /connect-src 'self' https:\/\/api\.shop\.ir(;|$)/);
  assert.match(policy, /frame-ancestors 'none'/);
  const page = await response.text();
  assert.match(page, /data-saleor="https:\/\/api\.shop\.ir\/graphql\/"/);
  assert.match(page, /data-plugin="idwnis\.sms-login"/);
});

test("the pretend phone shows the latest texts for one number, newest first", async () => {
  const { send } = await setUp();
  const panel = fake();
  await panel.send({}, { to: "09121112233", pattern: "fake", values: { code: "11111" }, order: ["code"] });
  await panel.send({}, { to: "09125556677", pattern: "fake", values: { code: "33333" }, order: ["code"] });
  await panel.send({}, { to: "09121112233", pattern: "fake", values: { code: "22222", shop: "دنا" }, order: ["code", "shop"] });
  const answer = (await (await send("GET", "/test-login/outbox?to=۰۹۱۲۱۱۱۲۲۳۳")).json()) as { texts: object[] };
  assert.deepEqual(answer.texts.slice(0, 2), [{ code: "22222", shop: "دنا" }, { code: "11111" }]);
  assert.deepEqual(await (await send("GET", "/test-login/outbox?to=bad")).json(), { texts: [] });
});
