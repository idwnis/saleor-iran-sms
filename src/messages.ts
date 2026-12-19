import { normalizeMobile, formatToman, persianDigits } from "./mobile.ts";

/** What the order webhooks carry, as chosen in manifest.ts. */
export interface WebhookOrder {
  id: string;
  number: string;
  chargeStatus: string;
  isShippingRequired?: boolean;
  userEmail: string | null;
  channel: { currencyCode: string };
  total: { gross: { amount: number } };
  shippingAddress: { firstName: string; phone: string | null } | null;
  billingAddress: { firstName: string; phone: string | null } | null;
}

export interface OrderFacts {
  number: string;
  totalRial: number;
  firstName: string;
  tracking: string;
}

export const orderFacts = (order: WebhookOrder, tracking = ""): OrderFacts => ({
  number: order.number,
  totalRial: order.total.gross.amount,
  firstName: (order.shippingAddress?.firstName || order.billingAddress?.firstName || "").trim(),
  tracking: tracking.trim(),
});

export const valuesFor = (facts: OrderFacts, shopName: string): Record<string, string> => ({
  order: persianDigits(facts.number),
  amount: formatToman(facts.totalRial),
  name: facts.firstName || "مشتری",
  tracking: facts.tracking || "به‌زودی",
  shop: shopName,
});

export const fillText = (text: string, values: Record<string, string>) =>
  text.replace(/\{(\w+)\}/g, (whole, name: string) => values[name] ?? whole);

export const placeholdersIn = (text: string) => [...new Set([...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]!))];

/** Customers who signed in by SMS have the address m09xxxxxxxxx@<domain>. */
const LOGIN_EMAIL = /^m(09\d{9})@/;

/** Delivery address phone, then billing address phone, then the number of an SMS login. */
export function shopperMobile(order: WebhookOrder): string | null {
  for (const phone of [order.shippingAddress?.phone, order.billingAddress?.phone]) {
    const mobile = phone ? normalizeMobile(phone) : null;
    if (mobile) return mobile;
  }
  return LOGIN_EMAIL.exec(order.userEmail ?? "")?.[1] ?? null;
}
