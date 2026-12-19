import { createHash } from "node:crypto";
import type { SentKeys } from "./log.ts";
import type { Job, Outbox } from "./outbox.ts";
import { orderFacts, shopperMobile, valuesFor, type WebhookOrder } from "./messages.ts";
import { maskMobile } from "./mobile.ts";
import { type Outcome, type SenderDeps, sendSms } from "./sender.ts";
import type { appMessageIds, MessageId, Settings } from "./settings.ts";

export type OrderEvent =
  | { kind: "created" | "fullyPaid" | "cancelled"; order: WebhookOrder }
  | { kind: "fulfilled" | "trackingUpdated"; order: WebhookOrder; fulfillment: { id: string; trackingNumber: string } };

/** A text another app of the shop asks for. */
export interface AppText {
  /** The app's own name for this text: the same id never brings a second text. */
  id: string;
  to: string;
  message: (typeof appMessageIds)[number];
  values: Record<string, string>;
}

export interface OrderDeps extends SenderDeps {
  keys: SentKeys;
  outbox: Outbox;
  /** Adds a line to the order's history in the dashboard. */
  note(orderId: string, text: string): Promise<void>;
}

const LABELS: Record<MessageId, string> = {
  placedPaid: "ثبت و پرداخت سفارش",
  placed: "ثبت سفارش",
  paid: "پرداخت",
  sent: "ارسال سفارش",
  tracking: "کد رهگیری",
  cancelled: "لغو سفارش",
  staffNewOrder: "سفارش تازه",
  restock: "موجود شدن کالا",
  priceDrop: "کم شدن قیمت",
  answer: "پاسخ پرسش",
  returnUpdate: "مرجوعی",
  cartReminder: "یادآوری سبد",
  partnerUpdate: "حساب همکار",
  deliveryCode: "کد تحویل",
  reservation: "رزرو",
  tradeIn: "تعویض گوشی",
  login: "کد ورود",
};

const PAID = new Set(["FULL", "OVERCHARGED"]);

/** A text older than this is no news any more; after a long stop a person decides. */
const STALE_MS = 12 * 60 * 60_000;

/**
 * Decides which texts an order event brings and puts them in the outbox. Every text is guarded by a key, so that
 * Saleor retrying a webhook, or "placed" and "fully paid" arriving together, never brings a text twice.
 * Events are taken one at a time (`serial`), because the keys are looked at first and claimed last.
 */
export async function queueOrderEvent(deps: OrderDeps, settings: Settings, event: OrderEvent): Promise<Job[]> {
  const { order } = event;
  if (order.channel.currencyCode !== "IRR") return [];
  const isOn = (message: MessageId) => settings.messages[message].enabled;
  const tracking = "fulfillment" in event ? event.fulfillment.trackingNumber : "";
  const values = valuesFor(orderFacts(order, tracking), settings.shopName);
  const keys: string[] = [];
  const texts: { to: string; message: MessageId }[] = [];
  let hasNoMobile: MessageId | null = null;

  const once = async (key: string) => {
    if (await deps.keys.has(key)) return false;
    keys.push(key);
    return true;
  };
  const toShopper = (message: MessageId) => {
    const to = shopperMobile(order);
    if (to) texts.push({ to, message });
    else hasNoMobile = message;
  };

  const decide = async () => {
    switch (event.kind) {
      case "created": {
        if (!(await once(`order:${order.id}:created`))) return;
        const isPaid = PAID.has(order.chargeStatus);
        if (isPaid && isOn("placedPaid")) {
          // The paid event may have been handled first; then its text was the one.
          if (await once(`order:${order.id}:paidNotice`)) toShopper("placedPaid");
        } else if (isOn("placed")) {
          toShopper("placed");
        }
        if (isOn("staffNewOrder")) texts.push(...settings.staff.map(({ mobile }) => ({ to: mobile, message: "staffNewOrder" as const })));
        return;
      }
      case "fullyPaid":
        if (isOn("paid") && (await once(`order:${order.id}:paidNotice`))) toShopper("paid");
        return;
      case "cancelled":
        if (isOn("cancelled") && (await once(`order:${order.id}:cancelled`))) toShopper("cancelled");
        return;
      case "fulfilled": {
        const id = event.fulfillment.id;
        // Nothing was sent when the order is, for example, a wallet charge.
        if (order.isShippingRequired === false) return;
        if (!isOn("sent") || !(await once(`fulfillment:${id}:sent`))) return;
        // A code given now needs no second text later.
        if (tracking.trim()) await once(`fulfillment:${id}:tracking`);
        toShopper("sent");
        return;
      }
      case "trackingUpdated": {
        const id = event.fulfillment.id;
        if (!tracking.trim() || !isOn("tracking")) return;
        if (!(await deps.keys.has(`fulfillment:${id}:sent`))) return;
        if (await once(`fulfillment:${id}:tracking`)) toShopper("tracking");
        return;
      }
    }
  };
  await decide();

  const addedAt = new Date().toISOString();
  const jobs = texts.map(({ to, message }, index): Job => ({
    id: createHash("sha256").update(`${keys[0]}:${index}`).digest("hex").slice(0, 24),
    keys,
    addedAt,
    to,
    message,
    values,
    orderId: order.id,
    orderNumber: order.number,
    state: "waiting",
    reason: "",
  }));
  // First the texts, then the keys: stopping in between leaves the jobs, and they carry the keys (`resume`).
  if (jobs.length) await deps.outbox.add(jobs);
  for (const key of keys) await deps.keys.claim(key);
  if (hasNoMobile) {
    await deps.log.add({
      at: addedAt,
      to: "—",
      message: hasNoMobile,
      panel: null,
      result: "skipped",
      detail: "سفارش شماره موبایل ندارد (no mobile)",
      orderNumber: order.number,
    });
  }
  return jobs;
}

/** Puts another app's text in the outbox, once for each id. Null when it was there before or this text is off. */
export async function queueAppText(deps: OrderDeps, settings: Settings, { id, to, message, values }: AppText): Promise<Job | null> {
  const key = `app:${id}`;
  if (!settings.messages[message].enabled || (await deps.keys.has(key))) return null;
  const job: Job = {
    id: createHash("sha256").update(key).digest("hex").slice(0, 24),
    keys: [key],
    addedAt: new Date().toISOString(),
    to,
    message,
    values: { ...values, shop: settings.shopName },
    orderId: "",
    orderNumber: "",
    state: "waiting",
    reason: "",
  };
  await deps.outbox.add([job]);
  await deps.keys.claim(key);
  return job;
}

/** Sends a text from the outbox. Null when it is not there in that state, as after a second click on "send again". */
export async function sendJob(deps: OrderDeps, settings: Settings, id: string, from: "waiting" | "unsent" = "waiting") {
  const job = await deps.outbox.move(id, from, "sending");
  if (!job) return null;
  let outcome: Outcome;
  try {
    outcome = await sendSms(deps, settings, job.to, job.message, job.values, { orderNumber: job.orderNumber });
  } catch (error) {
    await deps.outbox.move(id, "sending", "unsent", (error as Error).name);
    throw error;
  }
  if (outcome.status === "sent") await deps.outbox.remove(id, "sending");
  else await deps.outbox.move(id, "sending", "unsent", outcome.reason);
  if (outcome.status === "skipped" || job.message === "staffNewOrder" || !job.orderId) return outcome;
  const line =
    outcome.status === "sent"
      ? `پیامک «${LABELS[job.message]}» به ${maskMobile(job.to)} فرستاده شد.`
      : `پیامک «${LABELS[job.message]}» به ${maskMobile(job.to)} فرستاده نشد: ${outcome.reason}`;
  // The text went out; a missing note changes nothing about that.
  await deps.note(job.orderId, line).catch(() => undefined);
  return outcome;
}

/** At start: what was waiting goes now; what was with a panel, or is old, is left for a person. */
export async function resume(deps: OrderDeps, loadSettings: () => Promise<Settings>, now = Date.now()) {
  const waiting: string[] = [];
  for (const job of await deps.outbox.list()) {
    for (const key of job.keys) await deps.keys.claim(key);
    if (job.state === "sending") {
      await deps.outbox.move(job.id, "sending", "unsent", "برنامه هنگام ارسال خاموش شد؛ شاید رسیده باشد (stopped while sending)");
    } else if (job.state === "waiting") {
      if (now - Date.parse(job.addedAt) < STALE_MS) waiting.push(job.id);
      else await deps.outbox.move(job.id, "waiting", "unsent", "برنامه خاموش بود و دیر شد (too late)");
    }
  }
  if (!waiting.length) return;
  const settings = await loadSettings();
  for (const id of waiting) await sendJob(deps, settings, id);
}
