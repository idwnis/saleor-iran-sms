import assert from "node:assert/strict";
import { test } from "node:test";
import { decrypt } from "../src/crypto.ts";
import { manifest } from "../src/manifest.ts";
import { fakeOutbox } from "../src/panels/fake.ts";
import { applyChanges, defaultSettings } from "../src/settings.ts";
import { API, SECRET, sealed, setUp, sign, staffToken, stranger } from "./helpers.ts";

const shopSettings = applyChanges(defaultSettings(), { shopName: "دنا", mainPanel: "fake" }, { allowFake: true });
const orderPayload = (id = "order-1") => ({
  recipient: { privateMetafield: sealed(shopSettings) },
  order: {
    id,
    number: "1001",
    chargeStatus: "FULL",
    userEmail: "a@b.ir",
    channel: { currencyCode: "IRR" },
    total: { gross: { amount: 120_000_000 } },
    shippingAddress: { firstName: "سارا", phone: "۰۹۱۲۷۷۷۸۸۹۹" },
    billingAddress: null,
  },
});

test("the manifest asks for order events and the orders permission only", () => {
  const m = manifest("https://sms.shop.ir");
  assert.deepEqual(m.permissions, ["MANAGE_ORDERS"]);
  const events = m.webhooks.flatMap((w) => w.asyncEvents);
  assert.deepEqual(events.sort(), [
    "FULFILLMENT_CREATED",
    "FULFILLMENT_TRACKING_NUMBER_UPDATED",
    "ORDER_CANCELLED",
    "ORDER_CREATED",
    "ORDER_FULLY_PAID",
  ]);
  for (const webhook of m.webhooks) {
    assert.match(webhook.query, /privateMetafield\(key: "iran-sms-settings"\)/);
    assert.match(webhook.query, /chargeStatus/);
  }
  assert.match(m.webhooks.find((w) => w.asyncEvents[0] === "FULFILLMENT_CREATED")!.query, /trackingNumber/);
  assert.equal(m.extensions[0]!.mount, "NAVIGATION_ORDERS");
});

test("a signed 'order created' for a paid order sends the combined text and notes it on the order", async () => {
  const t = await setUp();
  const body = JSON.stringify(orderPayload("order-77"));
  const answer = await t.send("POST", "/api/webhooks/order-created", body, { "saleor-signature": await sign(body) });
  assert.equal(answer.status, 200);
  await t.settle();
  const sent = fakeOutbox().filter((r) => r.to === "09127778899");
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.values.amount, "۱۲٬۰۰۰٬۰۰۰");
  assert.equal(t.notes[0]!.order, "order-77");
  assert.match(t.notes[0]!.message, /0912\*\*\*8899/);
});

test("the same webhook delivered twice before the first send finishes sends once", async () => {
  const t = await setUp();
  const body = JSON.stringify(orderPayload("order-twice"));
  const headers = { "saleor-signature": await sign(body) };
  await Promise.all([
    t.send("POST", "/api/webhooks/order-created", body, headers),
    t.send("POST", "/api/webhooks/order-created", body, headers),
  ]);
  await t.settle();
  assert.equal(t.notes.filter((n) => n.order === "order-twice").length, 1);
});

for (const [label, phone] of [["an empty", ""], ["a foreign", "+14155550100"]] as const) {
  test(`an order with ${label} phone and an ordinary email sends the shopper nothing and logs why`, async () => {
    const t = await setUp();
    const payload = orderPayload(`order-phone-${label}`);
    payload.order.shippingAddress.phone = phone;
    const body = JSON.stringify(payload);
    const before = fakeOutbox().length;
    await t.send("POST", "/api/webhooks/order-created", body, { "saleor-signature": await sign(body) });
    await t.settle();
    assert.equal(fakeOutbox().length, before);
    const { entries } = (await t.sendLog.list(0, 50)) as any;
    assert.deepEqual(entries.map((e: any) => [e.message, e.result, e.to]), [["placedPaid", "skipped", "—"]]);
  });
}

test("a fulfillment webhook carries the parcel's tracking code", async () => {
  const t = await setUp();
  const body = JSON.stringify({ ...orderPayload("order-78"), fulfillment: { id: "ful-78", trackingNumber: "RR78IR" } });
  await t.send("POST", "/api/webhooks/fulfillment-created", body, { "saleor-signature": await sign(body) });
  await t.settle();
  assert.equal(fakeOutbox().at(-1)!.values.tracking, "RR78IR");
});

test("a webhook Saleor did not sign is refused", async () => {
  const t = await setUp();
  const body = JSON.stringify(orderPayload());
  for (const path of ["order-created", "order-fully-paid", "order-cancelled", "fulfillment-created", "fulfillment-tracking"]) {
    for (const signature of [undefined, "a.b.c", await sign(body, stranger.privateKey), await sign("{}")]) {
      const headers: Record<string, string> = signature === undefined ? {} : { "saleor-signature": signature };
      assert.equal((await t.send("POST", `/api/webhooks/${path}`, body, headers)).status, 401);
    }
  }
});

test("installing works only for our Saleor, with a token Saleor accepts", async () => {
  const t = await setUp({ installation: null });
  assert.equal((await t.send("POST", "/api/register", { auth_token: "app-token" })).status, 403);
  assert.equal((await t.send("POST", "/api/register", { auth_token: "made-up" }, { "saleor-api-url": API })).status, 403);
  assert.equal((await t.send("POST", "/api/register", { auth_token: "app-token" }, { "saleor-api-url": API })).status, 200);
  assert.deepEqual(t.installed(), { appId: "app-1", token: "app-token" });
});

test("the settings need a signed-in staff member who may manage orders", async () => {
  const t = await setUp();
  const status = async (token: string) => (await t.send("GET", "/api/settings", undefined, { authorization: `Bearer ${token}` })).status;
  assert.equal((await t.send("GET", "/api/settings")).status, 401);
  assert.equal(await status(await staffToken({}, stranger.privateKey)), 401);
  assert.equal(await status(await staffToken({ user_permissions: ["HANDLE_PAYMENTS"] })), 403);
  assert.equal(await status(await staffToken()), 200);
});

test("saving keeps keys encrypted and never sends them back", async () => {
  const t = await setUp();
  const key = "my-real-smsir-key-123";
  const answer = await t.asStaff("PUT", "/api/settings", { panels: { smsir: { codes: { apiKey: key } } } });
  assert.equal(answer.status, 200);
  assert.ok(!(await answer.text()).includes(key));
  assert.ok(!t.saved()!.includes(key));
  assert.ok(decrypt(t.saved()!, SECRET).includes(key));
  const wrong = await t.asStaff("PUT", "/api/settings", { messages: { paid: { text: "{price}" } } });
  assert.equal(wrong.status, 422);
  assert.deepEqual(await wrong.json(), { field: "messages.paid.text", code: "unknown_placeholder" });
});

test("the fake panel is offered only in test mode", async () => {
  const shown = async (isTestLoginOn: boolean) => {
    const t = await setUp({ isTestLoginOn });
    return ((await (await t.asStaff("GET", "/api/settings")).json()) as any).panels.map((p: any) => p.id);
  };
  assert.ok((await shown(true)).includes("fake"));
  assert.ok(!(await shown(false)).includes("fake"));
  const t = await setUp({ isTestLoginOn: false });
  assert.equal((await t.asStaff("PUT", "/api/settings", { mainPanel: "fake" })).status, 422);
});

test("a fake panel saved in test mode sends nothing once test mode is off", async () => {
  const t = await setUp({ isTestLoginOn: false });
  const before = fakeOutbox().length;
  const body = JSON.stringify(orderPayload("order-fake-off"));
  await t.send("POST", "/api/webhooks/order-created", body, { "saleor-signature": await sign(body) });
  await t.settle();
  assert.equal(fakeOutbox().length, before);
  const { entries } = (await t.sendLog.list(0, 50)) as any;
  assert.ok(entries.length > 0 && entries.every((e: any) => e.result === "skipped" && e.panel === null));
  t.setSaved(sealed(shopSettings));
  assert.equal(((await (await t.asStaff("GET", "/api/settings")).json()) as any).mainPanel, null);
});

test("a new login secret is shown once and kept encrypted", async () => {
  const t = await setUp();
  const answer = await t.asStaff("POST", "/api/settings/login-secret");
  const { secret } = (await answer.json()) as { secret: string };
  assert.ok(secret.length >= 40);
  assert.ok(decrypt(t.saved()!, SECRET).includes(secret));
  assert.ok(!(await (await t.asStaff("GET", "/api/settings")).text()).includes(secret));
});

test("checking a panel asks it for its credit", async () => {
  const t = await setUp();
  await t.asStaff("PUT", "/api/settings", { mainPanel: "fake" });
  assert.deepEqual(await (await t.asStaff("POST", "/api/settings/check/fake")).json(), { ok: true, credit: "∞" });
  assert.equal((await t.asStaff("POST", "/api/settings/check/nowhere")).status, 404);
});

test("a test send reads Persian digits and is logged as a test", async () => {
  const t = await setUp();
  await t.asStaff("PUT", "/api/settings", { mainPanel: "fake", shopName: "دنا" });
  const answer = await t.asStaff("POST", "/api/test-send", { to: "۰۹۱۲۵۵۵۶۶۷۷", message: "paid" });
  assert.equal(((await answer.json()) as any).status, "sent");
  assert.equal(fakeOutbox().at(-1)!.to, "09125556677");
  const { entries } = (await (await t.asStaff("GET", "/api/log")).json()) as any;
  assert.equal(entries[0].message, "test");
  assert.equal(entries[0].to, "0912***6677");
  assert.equal((await t.asStaff("POST", "/api/test-send", { to: "021", message: "paid" })).status, 422);
  assert.equal((await t.asStaff("POST", "/api/test-send", { to: "09125556677", message: "nothing" })).status, 422);
});

test("the log is newest first and pages on", async () => {
  const t = await setUp();
  await t.asStaff("PUT", "/api/settings", { mainPanel: "fake" });
  for (let i = 0; i < 3; i++) await t.asStaff("POST", "/api/test-send", { to: `0912000000${i + 1}`, message: "paid" });
  const { entries } = (await (await t.asStaff("GET", "/api/log")).json()) as any;
  assert.deepEqual(
    entries.map((e: any) => e.to),
    ["0912***0003", "0912***0002", "0912***0001"],
  );
});

test("only the dashboard may show the pages", async () => {
  const policy = (await (await setUp()).send("GET", "/dashboard/sms")).headers.get("content-security-policy");
  assert.match(policy ?? "", /frame-ancestors https:\/\/admin\.shop\.ir$/);
});

test("staff see the texts that did not go, with the number hidden, and send or drop them", async () => {
  const t = await setUp();
  for (const id of ["order-u1", "order-u2"]) {
    const payload = { ...orderPayload(id), recipient: { privateMetafield: null } }; // no panel chosen yet
    const body = JSON.stringify(payload);
    await t.send("POST", "/api/webhooks/order-created", body, { "saleor-signature": await sign(body) });
  }
  await t.settle();
  assert.equal((await t.send("GET", "/api/unsent")).status, 401);
  const unsent = async () => ((await (await t.asStaff("GET", "/api/unsent")).json()) as any).texts;
  const [second, first] = await unsent();
  assert.equal(first.to, "0912***8899");
  assert.equal(first.orderNumber, "1001");
  t.setSaved(sealed(shopSettings));
  assert.equal(((await (await t.asStaff("POST", `/api/unsent/${first.id}/send`)).json()) as any).status, "sent");
  assert.equal((await t.asStaff("POST", `/api/unsent/${first.id}/send`)).status, 409);
  assert.equal((await t.asStaff("DELETE", `/api/unsent/${second.id}`)).status, 200);
  assert.deepEqual(await unsent(), []);
});

test("the shop's other apps send a text once for each id, and only with the secret", async () => {
  const sendSecret = "x".repeat(32);
  const t = await setUp({ sendSecret });
  t.setSaved(sealed(shopSettings));
  const text = { id: "restock:7", to: "09121112233", message: "restock", values: { product: "گوشی", link: "https://shop.ir/p", code: "1" } };
  const post = (body: object, secret = sendSecret) => t.send("POST", "/api/send", body, { authorization: `Bearer ${secret}` });
  assert.equal((await post(text, "wrong")).status, 401);
  assert.equal((await t.send("POST", "/api/send", text)).status, 401);
  for (const wrong of [{ to: "021" }, { message: "login" }, { message: "paid" }, { id: "a b" }, { values: { link: "x".repeat(301) } }, { values: null }]) {
    assert.equal((await post({ ...text, ...wrong })).status, 422, JSON.stringify(wrong));
  }
  const status = async (answer: Response) => [answer.status, ((await answer.json()) as any).status];
  assert.deepEqual(await status(await post(text)), [202, "queued"]);
  assert.deepEqual(await status(await post(text)), [202, "skipped"]);
  await t.settle();
  const { entries } = (await t.sendLog.list(0, 10)) as any;
  assert.deepEqual(entries.map((e: any) => [e.message, e.result]), [["restock", "sent"]]);
  assert.deepEqual(t.notes, []);
});

test("without a secret the address for other apps is closed", async () => {
  const t = await setUp();
  assert.equal((await t.send("POST", "/api/send", {}, { authorization: "Bearer " })).status, 401);
});
