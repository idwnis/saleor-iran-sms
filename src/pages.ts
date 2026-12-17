import type { Context } from "hono";
import { html } from "hono/html";
import type { Config } from "./config.ts";

/** One empty page for every dashboard address; public/dashboard.js fills it. Only the dashboard may frame it. */
export function dashboardPage(c: Context, { dashboardOrigin }: Config) {
  c.header(
    "Content-Security-Policy",
    `default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors ${dashboardOrigin}`,
  );
  return c.html(html`<!doctype html>
<html lang="fa" dir="rtl" data-dashboard="${dashboardOrigin}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>پیامک‌ها</title>
<link rel="stylesheet" href="/static/dashboard.css">
<script type="module" src="/static/dashboard.js"></script>
</head>
<body><main id="page"></main></body>
</html>`);
}
