import { SETTINGS_KEY } from "./saleor/api.ts";

export const APP_IDENTIFIER = "saleor.iran-sms";
export const APP_VERSION = "0.3.0";

/** Settings travel inside each signed webhook, so no extra call is needed and they are never out of date. */
const RECIPIENT = `recipient { privateMetafield(key: "${SETTINGS_KEY}") }`;
const ORDER = `order {
  id number chargeStatus isShippingRequired userEmail
  channel { currencyCode }
  total { gross { amount } }
  shippingAddress { firstName phone }
  billingAddress { firstName phone }
}`;
const FULFILLMENT = "fulfillment { id trackingNumber }";

const query = (type: string, more = "") => `subscription { event { ... on ${type} { ${RECIPIENT} ${ORDER} ${more} } } }`;

/** Webhook path → Saleor event and its payload. */
export const orderWebhooks = {
  "order-created": { event: "ORDER_CREATED", query: query("OrderCreated"), kind: "created" },
  "order-fully-paid": { event: "ORDER_FULLY_PAID", query: query("OrderFullyPaid"), kind: "fullyPaid" },
  "order-cancelled": { event: "ORDER_CANCELLED", query: query("OrderCancelled"), kind: "cancelled" },
  "fulfillment-created": { event: "FULFILLMENT_CREATED", query: query("FulfillmentCreated", FULFILLMENT), kind: "fulfilled" },
  "fulfillment-tracking": {
    event: "FULFILLMENT_TRACKING_NUMBER_UPDATED",
    query: query("FulfillmentTrackingNumberUpdated", FULFILLMENT),
    kind: "trackingUpdated",
  },
} as const;

export function manifest(appUrl: string) {
  return {
    id: APP_IDENTIFIER,
    name: "پیامک‌های فروشگاه",
    version: APP_VERSION,
    about:
      "پیامک سفارش‌ها و ورود با کد پیامکی، با پنل‌های پیامک ایرانی. SMS order updates and login by SMS code, through Iranian SMS panels.",
    author: "idwnis",
    permissions: ["MANAGE_ORDERS"],
    appUrl: `${appUrl}/dashboard`,
    tokenTargetUrl: `${appUrl}/api/register`,
    requiredSaleorVersion: ">=3.23 <4",
    brand: { logo: { default: `${appUrl}/static/logo.png` } },
    extensions: [
      {
        label: "پیامک‌ها",
        identifier: "sms-page",
        mount: "NAVIGATION_ORDERS",
        target: "APP_PAGE",
        permissions: ["MANAGE_ORDERS"],
        url: "/sms",
      },
    ],
    webhooks: Object.entries(orderWebhooks).map(([path, { event, query }]) => ({
      name: event,
      identifier: path,
      targetUrl: `${appUrl}/api/webhooks/${path}`,
      query,
      asyncEvents: [event],
      isActive: true,
    })),
  };
}
