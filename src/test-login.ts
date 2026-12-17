/**
 * A page for trying SMS login locally, with TEST_LOGIN=true only. It plays the shopper's frontend: it asks
 * Saleor's own mutations for a code and for tokens, and shows a pretend phone with what the fake panel was
 * asked to send. Never switch it on in a real shop: the pretend phone shows login codes.
 */
import type { Context, Hono } from "hono";
import { html } from "hono/html";
import type { Config } from "./config.ts";
import { normalizeMobile } from "./mobile.ts";
import { fakeOutbox } from "./panels/fake.ts";

export const PLUGIN_ID = "idwnis.sms-login";

export function addTestLogin(app: Hono, config: Config) {
  if (!config.isTestLoginOn) return;
  app.get("/test-login", (c) => page(c, config));
  app.get("/test-login/outbox", (c) => {
    const to = normalizeMobile(c.req.query("to") ?? "");
    const texts = to
      ? fakeOutbox()
          .filter((one) => one.to === to)
          .slice(-5)
          .reverse()
          .map((one) => one.values)
      : [];
    return c.json({ texts });
  });
}

function page(c: Context, { saleorApiUrl }: Config) {
  c.header(
    "Content-Security-Policy",
    `default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; connect-src 'self' ${new URL(saleorApiUrl).origin}; form-action 'none'; base-uri 'none'; frame-ancestors 'none'`,
  );
  return c.html(html`<!doctype html>
<html lang="fa" dir="rtl" data-saleor="${saleorApiUrl}" data-plugin="${PLUGIN_ID}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>آزمایش ورود با پیامک</title>
<link rel="stylesheet" href="/static/dashboard.css">
<script type="module" src="/static/test-login.js"></script>
</head>
<body><main id="page" class="test-login">
<h1>آزمایش ورود با پیامک</h1>
<p class="hint">فقط برای آزمایش روی رایانهٔ خودتان. پیامک‌ها به پنل آزمایشی می‌روند و در «گوشی آزمایشی» پایین دیده می‌شوند.</p>
<form id="ask"><label for="mobile">شماره موبایل</label><input id="mobile" inputmode="tel" autocomplete="tel" placeholder="۰۹۱۲ ۱۲۳ ۴۵۶۷" required> <button class="btn primary">گرفتن کد</button></form>
<form id="check" hidden><label for="code">کد</label><input id="code" inputmode="numeric" autocomplete="one-time-code" required> <button class="btn primary">ورود</button></form>
<p id="status" role="status"></p>
<section id="phone"><h2>گوشی آزمایشی</h2><ul id="texts"></ul></section>
<pre id="who" dir="ltr"></pre>
</main></body>
</html>`);
}
