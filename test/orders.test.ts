import assert from "node:assert/strict";
import { mkdtemp, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileKeys, fileLog } from "../src/log.ts";
import type { WebhookOrder } from "../src/messages.ts";
import { fileOutbox } from "../src/outbox.ts";
import { type OrderDeps, type OrderEvent, queueOrderEvent, resume, sendJob } from "../src/orders.ts";
import { createPanels, type PanelId } from "../src/panels/index.ts";
import type { Panel, SendRequest, SendResult } from "../src/panels/types.ts";
import { sendSms } from "../src/sender.ts";
import { applyChanges, defaultSettings, type Settings } from "../src/settings.ts";

const SECRET = "s".repeat(32);

/** What the webhook does: queue, then send. */
async function handleOrderEvent(deps: OrderDeps, settings: Settings, event: OrderEvent) {
  for (const { id } of await queueOrderEvent(deps, settings, event)) await sendJob(deps, settings, id);
}

/** A panel that answers from a script and remembers what it was asked. */
function scripted(answer: (request: SendRequest) => SendResult) {
  const asked: SendRequest[] = [];
  const panel: Panel = {
    async send(_codes, request) {
      asked.push(request);
      return answer(request);
    },
    async check() {
      return { ok: true };
    },
  };
  return { panel, asked };
}

async function setUp(mainAnswer: (r: SendRequest) => SendResult = () => ({ status: "sent", messageId: "m1" })) {
  const directory = await mkdtemp(join(tmpdir(), "sms-orders-"));
  const main = scripted(mainAnswer);
  const backup = scripted(() => ({ status: "sent", messageId: "b1" }));
  const panels = { ...createPanels(fetch), smsir: main.panel, kavenegar: backup.panel } as Record<PanelId, Panel>;
  const notes: string[] = [];
  const log = fileLog(directory);
  const deps = { panels, log, keys: fileKeys(directory), outbox: fileOutbox(directory, SECRET), note: async (_id: string, text: string) => void notes.push(text) };
  let settings: Settings = applyChanges(defaultSettings(), {
    shopName: "دنا",
    panels: { smsir: { codes: { apiKey: "main-key-12345" } }, kavenegar: { codes: { apiKey: "backup-key-1234" } } },
    mainPanel: "smsir",
    backupPanel: "kavenegar",
    staff: [
      { name: "مدیر", mobile: "09350000001" },
      { name: "انبار", mobile: "09350000002" },
    ],
    messages: Object.fromEntries(
      ["placedPaid", "placed", "paid", "sent", "tracking", "cancelled", "staffNewOrder"].map((id) => [
        id,
        { patterns: { smsir: "100", kavenegar: "kv" } },
      ]),
    ),
  });
  const entries = async () => (await log.list(0, 100)).entries.reverse();
  /** The app after a restart: the same files, nothing in memory. */
  const restarted = () => ({ ...deps, keys: fileKeys(directory), outbox: fileOutbox(directory, SECRET) });
  return { deps, directory, restarted, main, backup, notes, entries, settings: () => settings, set: (s: Settings) => void (settings = s) };
}

const order = (more: Partial<WebhookOrder> = {}): WebhookOrder => ({
  id: "order-1",
  number: "1001",
  chargeStatus: "FULL",
  userEmail: "a@b.ir",
  channel: { currencyCode: "IRR" },
  total: { gross: { amount: 120_000_000 } },
  shippingAddress: { firstName: "سارا", phone: "+989121234567" },
  billingAddress: null,
  ...more,
});

const shopperTexts = (asked: SendRequest[]) => asked.filter((r) => r.to === "09121234567");

test("an order paid as it is placed gets one combined text, and staff get theirs", async () => {
  const t = await setUp();
  await handleOrderEvent(t.deps, t.settings(), { kind: "created", order: order() });
  const shopper = shopperTexts(t.main.asked);
  assert.equal(shopper.length, 1);
  assert.equal(shopper[0]!.pattern, "100");
  assert.deepEqual(shopper[0]!.values, { name: "سارا", order: "۱۰۰۱", amount: "۱۲٬۰۰۰٬۰۰۰", shop: "دنا" });
  assert.deepEqual(shopper[0]!.order, ["name", "order", "amount", "shop"]);
  assert.deepEqual(
    t.main.asked.filter((r) => r.to.startsWith("0935")).map((r) => r.to),
    ["09350000001", "09350000002"],
  );
  assert.equal((await t.entries()).find((e) => e.to === "0912***4567")?.message, "placedPaid");
  // Saleor's "fully paid" for the same order follows: nothing more for the shopper.
  await handleOrderEvent(t.deps, t.settings(), { kind: "fullyPaid", order: order() });
  assert.equal(shopperTexts(t.main.asked).length, 1);
});

test("when the paid event is handled first, the shopper still gets one text", async () => {
  const t = await setUp();
  await handleOrderEvent(t.deps, t.settings(), { kind: "fullyPaid", order: order() });
  await handleOrderEvent(t.deps, t.settings(), { kind: "created", order: order() });
  assert.equal(shopperTexts(t.main.asked).length, 1);
  assert.equal(t.main.asked.filter((r) => r.to.startsWith("0935")).length, 2);
});

test("an unpaid order gets 'placed', then 'paid' when it is paid", async () => {
  const t = await setUp();
  await handleOrderEvent(t.deps, t.settings(), { kind: "created", order: order({ chargeStatus: "NONE" }) });
  await handleOrderEvent(t.deps, t.settings(), { kind: "fullyPaid", order: order() });
  const messages = (await t.entries()).filter((e) => e.to === "0912***4567").map((e) => e.message);
  assert.deepEqual(messages, ["placed", "paid"]);
});

test("the same event twice sends once", async () => {
  const t = await setUp();
  await handleOrderEvent(t.deps, t.settings(), { kind: "created", order: order() });
  await handleOrderEvent(t.deps, t.settings(), { kind: "created", order: order() });
  assert.equal(t.main.asked.length, 3);
  await handleOrderEvent(t.deps, t.settings(), { kind: "cancelled", order: order() });
  await handleOrderEvent(t.deps, t.settings(), { kind: "cancelled", order: order() });
  assert.equal(t.main.asked.length, 4);
});

test("each parcel gets its own 'sent' text with its tracking code", async () => {
  const t = await setUp();
  await handleOrderEvent(t.deps, t.settings(), { kind: "fulfilled", order: order(), fulfillment: { id: "f1", trackingNumber: "RR1IR" } });
  await handleOrderEvent(t.deps, t.settings(), { kind: "fulfilled", order: order(), fulfillment: { id: "f2", trackingNumber: "RR2IR" } });
  assert.deepEqual(
    t.main.asked.map((r) => r.values.tracking),
    ["RR1IR", "RR2IR"],
  );
  // A code that was already in the "sent" text is not sent again.
  await handleOrderEvent(t.deps, t.settings(), { kind: "trackingUpdated", order: order(), fulfillment: { id: "f1", trackingNumber: "RR1IR" } });
  assert.equal(t.main.asked.length, 2);
});

test("a tracking code added after a 'sent' text without one gets its own text, once", async () => {
  const t = await setUp();
  await handleOrderEvent(t.deps, t.settings(), { kind: "fulfilled", order: order(), fulfillment: { id: "f1", trackingNumber: "" } });
  assert.equal(t.main.asked[0]!.values.tracking, "به‌زودی");
  await handleOrderEvent(t.deps, t.settings(), { kind: "trackingUpdated", order: order(), fulfillment: { id: "f1", trackingNumber: "RR9IR" } });
  await handleOrderEvent(t.deps, t.settings(), { kind: "trackingUpdated", order: order(), fulfillment: { id: "f1", trackingNumber: "RR9IR" } });
  assert.equal(t.main.asked.length, 2);
  assert.equal(t.main.asked[1]!.values.tracking, "RR9IR");
  assert.equal((await t.entries())[1]!.message, "tracking");
});

test("when the main panel fails, the backup panel sends, and both tries are logged", async () => {
  const t = await setUp(() => ({ status: "failed", reason: "no credit" }));
  await handleOrderEvent(t.deps, t.settings(), { kind: "cancelled", order: order() });
  assert.equal(t.backup.asked.length, 1);
  assert.equal(t.backup.asked[0]!.pattern, "kv");
  const entries = await t.entries();
  assert.deepEqual(
    entries.map((e) => [e.panel, e.result]),
    [
      ["smsir", "failed"],
      ["kavenegar", "sent"],
    ],
  );
  assert.equal(entries[0]!.detail, "no credit");
  assert.equal(entries[1]!.orderNumber, "1001");
});

test("a number the main panel rejects is not tried on the backup", async () => {
  const t = await setUp(() => ({ status: "rejected", reason: "invalid number" }));
  await handleOrderEvent(t.deps, t.settings(), { kind: "cancelled", order: order() });
  assert.equal(t.backup.asked.length, 0);
  assert.match(t.notes[0]!, /فرستاده نشد/);
});

test("each text to the shopper leaves a note on the order, with the number hidden", async () => {
  const t = await setUp();
  await handleOrderEvent(t.deps, t.settings(), { kind: "cancelled", order: order() });
  assert.equal(t.notes.length, 1);
  assert.match(t.notes[0]!, /لغو/);
  assert.match(t.notes[0]!, /0912\*\*\*4567/);
  assert.doesNotMatch(t.notes[0]!, /09121234567/);
});

test("orders outside rial channels and switched-off messages send nothing", async () => {
  const t = await setUp();
  await handleOrderEvent(t.deps, t.settings(), { kind: "created", order: order({ channel: { currencyCode: "USD" } }) });
  t.set(applyChanges(t.settings(), { messages: { cancelled: { enabled: false } } }));
  await handleOrderEvent(t.deps, t.settings(), { kind: "cancelled", order: order() });
  assert.equal(t.main.asked.length, 0);
  assert.equal((await t.entries()).length, 0);
});

test("an order with no mobile number is logged as skipped", async () => {
  const t = await setUp();
  await handleOrderEvent(t.deps, t.settings(), {
    kind: "cancelled",
    order: order({ shippingAddress: { firstName: "x", phone: "+982112345678" } }),
  });
  const [entry] = await t.entries();
  assert.equal(entry!.result, "skipped");
  assert.equal(t.main.asked.length, 0);
});

test("a message with no pattern for the panel is a failure that names it", async () => {
  const t = await setUp();
  t.set(applyChanges(t.settings(), { messages: { cancelled: { patterns: { smsir: "", kavenegar: "" } } } }));
  await handleOrderEvent(t.deps, t.settings(), { kind: "cancelled", order: order() });
  const entries = await t.entries();
  assert.equal(entries.length, 2);
  assert.ok(entries.every((e) => e.result === "failed" && /pattern/i.test(e.detail)));
});

test("with no panel chosen, nothing is sent and the log says why", async () => {
  const t = await setUp();
  const result = await sendSms(t.deps, { ...t.settings(), mainPanel: null, backupPanel: null }, "09121234567", "paid", {});
  assert.equal(result.status, "skipped");
  assert.equal((await t.entries())[0]!.result, "skipped");
});

test("only the placeholders in the text are sent", async () => {
  const t = await setUp();
  t.set(applyChanges(t.settings(), { messages: { cancelled: { text: "سفارش {order} لغو شد" } } }));
  await handleOrderEvent(t.deps, t.settings(), { kind: "cancelled", order: order() });
  assert.deepEqual(t.main.asked[0]!.values, { order: "۱۰۰۱" });
});

/* ---------- the outbox ---------- */

const cancelled = { kind: "cancelled", order: order() } as const;

test("a text queued before a stop goes after the restart, once", async () => {
  const t = await setUp();
  await queueOrderEvent(t.deps, t.settings(), cancelled);
  assert.equal(t.main.asked.length, 0);
  const after = t.restarted();
  await resume(after, async () => t.settings());
  await resume(after, async () => t.settings());
  await handleOrderEvent(after, t.settings(), cancelled);
  assert.equal(t.main.asked.length, 1);
  assert.deepEqual(await after.outbox.list(), []);
});

test("stopping between the outbox and the keys does not bring a second text", async () => {
  const t = await setUp();
  const noKeys = { ...t.deps, keys: { ...t.deps.keys, claim: async () => Promise.reject(new Error("stopped")) } };
  await assert.rejects(queueOrderEvent(noKeys, t.settings(), cancelled));
  const after = t.restarted();
  await resume(after, async () => t.settings());
  // Saleor had no answer, so it sends the event again.
  await handleOrderEvent(after, t.settings(), cancelled);
  assert.equal(t.main.asked.length, 1);
});

test("a text that was with a panel at the stop, or is old, waits for a person", async () => {
  const t = await setUp();
  const [first] = await queueOrderEvent(t.deps, t.settings(), cancelled);
  await t.deps.outbox.move(first!.id, "waiting", "sending");
  await queueOrderEvent(t.deps, t.settings(), { ...cancelled, order: order({ id: "order-2" }) });
  await resume(t.restarted(), async () => t.settings(), Date.now() + 13 * 60 * 60_000);
  assert.equal(t.main.asked.length, 0);
  assert.deepEqual((await t.restarted().outbox.list()).map((job) => job.state), ["unsent", "unsent"]);
});

test("a failed text can be sent again, and two clicks send one", async () => {
  let isDown = true;
  const t = await setUp(() => (isDown ? { status: "rejected", reason: "no" } : { status: "sent", messageId: "m2" }));
  await handleOrderEvent(t.deps, t.settings(), cancelled);
  const [job] = await t.deps.outbox.list();
  assert.deepEqual([job!.state, job!.reason], ["unsent", "no"]);
  isDown = false;
  const answers = await Promise.all([1, 2].map(() => sendJob(t.deps, t.settings(), job!.id, "unsent")));
  assert.equal(answers.filter((answer) => answer?.status === "sent").length, 1);
  assert.equal(answers.filter((answer) => answer === null).length, 1);
  assert.equal(t.main.asked.length, 2);
  assert.deepEqual(await t.deps.outbox.list(), []);
  assert.match(t.notes.at(-1)!, /فرستاده شد/);
});

test("the outbox file shows no number and only its owner can read it", async () => {
  const t = await setUp();
  await queueOrderEvent(t.deps, t.settings(), cancelled);
  const path = join(t.directory, "outbox");
  assert.doesNotMatch(await readFile(path, "utf8"), /0912/);
  assert.equal((await stat(path)).mode & 0o777, 0o600);
});
