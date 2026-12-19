import assert from "node:assert/strict";
import { test } from "node:test";
import { applyChanges, defaultSettings, LIMIT_RANGES, parseSettings, publicSettings, renewSharedSecret, SettingsError } from "../src/settings.ts";

const refuses = (input: unknown, field: string, code: string, options = {}) =>
  assert.throws(
    () => applyChanges(defaultSettings(), input, options),
    (error: unknown) => error instanceof SettingsError && error.field === field && error.code === code,
  );

test("every message starts with a Persian text, on, except login", () => {
  const { messages, login } = defaultSettings();
  assert.match(messages.placedPaid.text, /\{order\}/);
  assert.match(messages.placedPaid.text, /\{amount\}/);
  assert.equal(messages.placedPaid.enabled, true);
  assert.match(messages.login.text, /\{code\}/);
  assert.equal(login.enabled, false);
  assert.deepEqual(login.limits, { codeSeconds: 120, maxTries: 5, resendSeconds: 60, perHour: 5, perDay: 10, perIpHour: 20, perShopHour: 100 });
});

test("an unknown placeholder is refused", () => {
  refuses({ messages: { paid: { text: "مبلغ {price}" } } }, "messages.paid.text", "unknown_placeholder");
});

test("{code} belongs to the login text only, and the login text needs it", () => {
  refuses({ messages: { paid: { text: "کد {code}" } } }, "messages.paid.text", "unknown_placeholder");
  refuses({ messages: { login: { text: "خوش آمدید به {shop}" } } }, "messages.login.text", "needs_code");
  refuses({ messages: { login: { text: "کد {code} سفارش {order}" } } }, "messages.login.text", "unknown_placeholder");
});

test("an empty text is refused", () => {
  refuses({ messages: { paid: { text: "  " } } }, "messages.paid.text", "required");
});

test("a message keeps one pattern per panel", () => {
  const next = applyChanges(defaultSettings(), { messages: { paid: { enabled: false, patterns: { smsir: " ۱۲۳۴۵ ", nowhere: "1" } } } });
  assert.equal(next.messages.paid.enabled, false);
  assert.deepEqual(next.messages.paid.patterns, { smsir: "12345" });
});

test("staff numbers are read with Persian digits and refused when they are not mobiles", () => {
  const next = applyChanges(defaultSettings(), { staff: [{ name: "مدیر", mobile: "۰۹۱۲ ۱۲۳ ۴۵۶۷" }] });
  assert.deepEqual(next.staff, [{ name: "مدیر", mobile: "09121234567" }]);
  refuses({ staff: [{ name: "x", mobile: "02112345678" }] }, "staff.0.mobile", "invalid_mobile");
});

test("panel codes are checked, and an empty code keeps the saved one", () => {
  const first = applyChanges(defaultSettings(), { panels: { smsir: { codes: { apiKey: "real-looking-key-123" } } } });
  const second = applyChanges(first, { panels: { smsir: { codes: { apiKey: "" } } } });
  assert.equal(second.panels.smsir.codes.apiKey, "real-looking-key-123");
  refuses({ panels: { smsir: { codes: { apiKey: "a b" } } } }, "panels.smsir.apiKey", "invalid_code");
});

test("a default code fills in when the owner leaves it empty", () => {
  assert.equal(defaultSettings().panels.maxsms.codes.sender, "10001");
});

test("the main panel needs its codes, and the backup must be another panel", () => {
  refuses({ mainPanel: "smsir" }, "panels.smsir.apiKey", "required");
  const ready = applyChanges(defaultSettings(), {
    panels: { smsir: { codes: { apiKey: "real-looking-key-123" } }, kavenegar: { codes: { apiKey: "another-key-1234" } } },
    mainPanel: "smsir",
    backupPanel: "kavenegar",
  });
  assert.equal(ready.mainPanel, "smsir");
  assert.equal(ready.backupPanel, "kavenegar");
  assert.throws(() => applyChanges(ready, { backupPanel: "smsir" }), (e: unknown) => e instanceof SettingsError && e.code === "same_panel");
  assert.equal(applyChanges(ready, { backupPanel: null }).backupPanel, null);
});

test("the fake panel can be chosen only in test mode", () => {
  refuses({ mainPanel: "fake" }, "mainPanel", "invalid");
  assert.equal(applyChanges(defaultSettings(), { mainPanel: "fake" }, { allowFake: true }).mainPanel, "fake");
});

test("login limits stay within sane bounds", () => {
  refuses({ login: { limits: { maxTries: 0 } } }, "login.limits.maxTries", "out_of_range");
  refuses({ login: { limits: { codeSeconds: 59 } } }, "login.limits.codeSeconds", "out_of_range");
  refuses({ login: { limits: { perIpHour: 201 } } }, "login.limits.perIpHour", "out_of_range");
  const next = applyChanges(defaultSettings(), { login: { limits: { maxTries: "۳" } } });
  assert.equal(next.login.limits.maxTries, 3);
});

test("the resend wait may not be longer than the code lives", () => {
  const current = defaultSettings();
  assert.throws(
    () => applyChanges(current, { login: { limits: { codeSeconds: 60, resendSeconds: 90 } } }),
    (e: SettingsError) => e.field === "login.limits.resendSeconds" && e.code === "longer_than_code",
  );
  assert.equal(applyChanges(current, { login: { limits: { codeSeconds: 90, resendSeconds: 90 } } }).login.limits.resendSeconds, 90);
});

test("login can be turned on only with a shared secret", () => {
  refuses({ login: { enabled: true } }, "login.sharedSecret", "required");
  const { settings, secret } = renewSharedSecret(defaultSettings());
  assert.ok(secret.length >= 40);
  assert.equal(applyChanges(settings, { login: { enabled: true } }).login.enabled, true);
});

test("the page never sees a secret code or the shared secret", () => {
  const withKey = applyChanges(defaultSettings(), {
    panels: { smsir: { codes: { apiKey: "real-looking-key-123" } }, melipayamak: { codes: { username: "myshop", password: "p@ss" } } },
  });
  const { settings, secret } = renewSharedSecret(withKey);
  const shown = JSON.stringify(publicSettings(settings));
  assert.doesNotMatch(shown, /real-looking-key-123/);
  assert.doesNotMatch(shown, /p@ss/);
  assert.ok(!shown.includes(secret));
  assert.match(shown, /myshop/);
  assert.match(shown, /"hasSecret":true/);
});

test("saved settings are read back, and missing parts take the defaults", () => {
  const read = parseSettings(JSON.stringify({ shopName: "دنا", messages: { paid: { enabled: false } } }));
  assert.equal(read.shopName, "دنا");
  assert.equal(read.messages.paid.enabled, false);
  assert.match(read.messages.paid.text, /\{order\}/);
  assert.equal(read.login.limits.perDay, 10);
});

test("the shop-wide hourly ceiling on login texts has a default and a range", () => {
  assert.equal(defaultSettings().login.limits.perShopHour, 100);
  assert.deepEqual(LIMIT_RANGES.perShopHour, [10, 5000]);
});
