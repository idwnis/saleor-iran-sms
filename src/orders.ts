import type { SentKeys } from "./log.ts";
import { orderFacts, shopperMobile, valuesFor, type WebhookOrder } from "./messages.ts";
import { maskMobile } from "./mobile.ts";
import { type SenderDeps, sendSms } from "./sender.ts";
import type { MessageId, Settings } from "./settings.ts";

export type OrderEvent =
  | { kind: "created" | "fullyPaid" | "cancelled"; order: WebhookOrder }
  | { kind: "fulfilled" | "trackingUpdated"; order: WebhookOrder; fulfillment: { id: string; trackingNumber: string } };

export interface OrderDeps extends SenderDeps {
  keys: SentKeys;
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
  login: "کد ورود",
};

const PAID = new Set(["FULL", "OVERCHARGED"]);

/**
 * Decides which texts an order event brings and sends them. Every send is guarded by a key, so that Saleor
 * retrying a webhook, or "placed" and "fully paid" arriving together, never sends a text twice.
 */
export async function handleOrderEvent(deps: OrderDeps, settings: Settings, event: OrderEvent) {
  const { order } = event;
  if (order.channel.currencyCode !== "IRR") return;
  const isOn = (message: MessageId) => settings.messages[message].enabled;
  const tracking = "fulfillment" in event ? event.fulfillment.trackingNumber : "";
  const values = valuesFor(orderFacts(order, tracking), settings.shopName);

  const toShopper = async (message: MessageId) => {
    const mobile = shopperMobile(order);
    if (!mobile) {
      await deps.log.add({
        at: new Date().toISOString(),
        to: "—",
        message,
        panel: null,
        result: "skipped",
        detail: "سفارش شماره موبایل ندارد (no mobile)",
        orderNumber: order.number,
      });
      return;
    }
    const outcome = await sendSms(deps, settings, mobile, message, values, { orderNumber: order.number });
    if (outcome.status === "skipped") return;
    const line =
      outcome.status === "sent"
        ? `پیامک «${LABELS[message]}» به ${maskMobile(mobile)} فرستاده شد.`
        : `پیامک «${LABELS[message]}» به ${maskMobile(mobile)} فرستاده نشد: ${outcome.reason}`;
    // The text went out; a missing note must not make Saleor send the event again.
    await deps.note(order.id, line).catch(() => undefined);
  };
  const once = (key: string) => deps.keys.claim(key);

  switch (event.kind) {
    case "created": {
      if (!(await once(`order:${order.id}:created`))) return;
      const isPaid = PAID.has(order.chargeStatus);
      if (isPaid && isOn("placedPaid")) {
        // The paid event may have been handled first; then its text was the one.
        if (await once(`order:${order.id}:paidNotice`)) await toShopper("placedPaid");
      } else if (isOn("placed")) {
        await toShopper("placed");
      }
      if (isOn("staffNewOrder")) {
        for (const { mobile } of settings.staff) {
          await sendSms(deps, settings, mobile, "staffNewOrder", values, { orderNumber: order.number });
        }
      }
      return;
    }
    case "fullyPaid":
      if (isOn("paid") && (await once(`order:${order.id}:paidNotice`))) await toShopper("paid");
      return;
    case "cancelled":
      if (isOn("cancelled") && (await once(`order:${order.id}:cancelled`))) await toShopper("cancelled");
      return;
    case "fulfilled": {
      const id = event.fulfillment.id;
      if (!isOn("sent") || !(await once(`fulfillment:${id}:sent`))) return;
      // A code given now needs no second text later.
      if (tracking.trim()) await once(`fulfillment:${id}:tracking`);
      await toShopper("sent");
      return;
    }
    case "trackingUpdated": {
      const id = event.fulfillment.id;
      if (!tracking.trim() || !isOn("tracking")) return;
      if (!(await deps.keys.has(`fulfillment:${id}:sent`))) return;
      if (await once(`fulfillment:${id}:tracking`)) await toShopper("tracking");
      return;
    }
  }
}
