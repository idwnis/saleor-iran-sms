import assert from "node:assert/strict";
import { test } from "node:test";
import { fillText, orderFacts, placeholdersIn, shopperMobile, valuesFor, type WebhookOrder } from "../src/messages.ts";

const order = (more: Partial<WebhookOrder> = {}): WebhookOrder => ({
  id: "T3JkZXI6MQ==",
  number: "1234",
  chargeStatus: "FULL",
  userEmail: "ali@example.com",
  channel: { currencyCode: "IRR" },
  total: { gross: { amount: 250_000_000 } },
  shippingAddress: { firstName: "علی", phone: "+989121234567" },
  billingAddress: { firstName: "علی", phone: "+989351112233" },
  ...more,
});

test("placeholders are filled, and unknown ones are left alone", () => {
  assert.equal(fillText("سفارش {order} از {shop} {other}", { order: "۱۲", shop: "دنا" }), "سفارش ۱۲ از دنا {other}");
});

test("placeholders are listed once each, in the order of the text", () => {
  assert.deepEqual(placeholdersIn("{name} {order} {amount} {order}"), ["name", "order", "amount"]);
});

test("an order's values use Persian digits and toman", () => {
  const values = valuesFor(orderFacts(order(), "RR123456789IR"), "موبایل دنا");
  assert.deepEqual(values, {
    order: "۱۲۳۴",
    amount: "۲۵٬۰۰۰٬۰۰۰",
    name: "علی",
    tracking: "RR123456789IR",
    shop: "موبایل دنا",
  });
});

test("a missing name and tracking code get a neutral word", () => {
  const values = valuesFor(orderFacts(order({ shippingAddress: null, billingAddress: null }), ""), "دنا");
  assert.equal(values.name, "مشتری");
  assert.equal(values.tracking, "به‌زودی");
});

test("the shopper's mobile comes from the delivery address first", () => {
  assert.equal(shopperMobile(order()), "09121234567");
});

test("then from the billing address", () => {
  assert.equal(shopperMobile(order({ shippingAddress: { firstName: "علی", phone: "+982112345678" } })), "09351112233");
});

test("then from the placeholder email of an SMS login", () => {
  const noPhones = { shippingAddress: null, billingAddress: null };
  assert.equal(shopperMobile(order({ ...noPhones, userEmail: "m09127654321@sms-login.invalid" })), "09127654321");
  assert.equal(shopperMobile(order({ ...noPhones, userEmail: "m09127654321@shop.ir" })), "09127654321");
});

test("an order with only a landline has no shopper mobile", () => {
  assert.equal(
    shopperMobile(order({ shippingAddress: { firstName: "x", phone: "+982112345678" }, billingAddress: null, userEmail: "a@b.ir" })),
    null,
  );
});
