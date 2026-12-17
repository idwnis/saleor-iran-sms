import assert from "node:assert/strict";
import { test } from "node:test";
import { formatToman, maskMobile, normalizeMobile, persianDigits } from "../src/mobile.ts";

test("mobile numbers are read in every common form", () => {
  for (const text of [
    "09121234567",
    "۰۹۱۲۱۲۳۴۵۶۷",
    "٠٩١٢١٢٣٤٥٦٧",
    "+98 912 123 4567",
    "0098-912-1234567",
    "989121234567",
    "9121234567",
    " 0912 123 4567 ",
  ]) {
    assert.equal(normalizeMobile(text), "09121234567", text);
  }
});

test("landlines, short, long and empty numbers are refused", () => {
  for (const text of ["02112345678", "0912123456", "091212345678", "", "abc", "+1 212 555 0100", "+982112345678"]) {
    assert.equal(normalizeMobile(text), null, text);
  }
});

test("a mobile number is shown with its middle hidden", () => {
  assert.equal(maskMobile("09121234567"), "0912***4567");
});

test("rials become toman with Persian digits and separators", () => {
  assert.equal(formatToman(12_345_670), "۱٬۲۳۴٬۵۶۷");
  assert.equal(formatToman(250_000_000), "۲۵٬۰۰۰٬۰۰۰");
  assert.equal(formatToman(5), "۱");
});

test("Latin digits become Persian", () => {
  assert.equal(persianDigits("Order 1234"), "Order ۱۲۳۴");
});
