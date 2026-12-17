# Iranian SMS for Saleor — design

Date: 2026-12-17. Status: draft for the owner's approval.

Owner's decisions: Saleor runs on the owner's own server (login approach 1); an order paid as it is placed gets one combined "placed and paid" text (Saleor fires `ORDER_CREATED` and `ORDER_FULLY_PAID` in the same request, see `saleor/order/actions.py`).

## Intent

The owner runs a phone shop in Shiraz on a self-hosted Saleor, managed from a Persian dashboard, with their own private Next.js frontend. Iranian shoppers expect two things the shop lacks:

1. **SMS order updates** — a text when the order is placed, paid, sent (with the post tracking code) or cancelled; the owner and chosen staff get a text for each new order.
2. **Login by SMS code** — a mobile number and a one-time code, no password. The frontend already has the form (5-digit code, 60-second resend wait) but nothing behind it.

Both send through Iranian SMS panels. Everything is managed inside the Saleor dashboard, like the payments app (`saleor-iran-payments`).

## Goals

- One Saleor app, `saleor-iran-sms`, sends every SMS through one interface over six panels: MeliPayamak, sms.ir, Kavenegar, Faraz SMS / IPPanel, Ghasedak, MaxSMS.
- Pattern (template) sending wherever the panel has it, because operators block free-text service messages.
- Dashboard page (Persian and English): panels, message texts with placeholders, on/off per event, staff numbers, send log, test send, login limits.
- A shopper can sign in or register with a mobile number and a code, and gets ordinary Saleor tokens.
- Tests written first; all pass without a network.

## Non-goals

- Changing Saleor itself, or any pull request to Saleor.
- Editing the owner's frontend (a guide is written instead; the owner may ask for the change later).
- Marketing / bulk SMS, quiet hours, delivery reports from operators, SMS for non-rial channels.
- Saleor Cloud support for login (the owner hosts Saleor on their own server).

## Anti-goals (a failure even if it works)

- A login code appearing in any log, page, webhook payload, order note or error message.
- A shopper getting the same text twice because Saleor retried a webhook.
- Login that can be brute-forced or used to flood a number with texts.
- A saved panel key shown again in full.

## Constraints

- Hono on Node 24, no build step, TypeScript run directly, same layout and habits as `saleor-iran-payments` (settings encrypted in the app's private metadata, signed webhooks checked with Saleor's JWKS, Persian and English pages, `node --test`).
- Local Saleor is Docker (`saleor-saleor-1`, image `saleor-dev`, http://localhost:8000/graphql/), Saleor 3.24.0-a.0. It reaches local apps only through a TCP relay started with `docker exec` on 127.0.0.1 and [::1]. Port **8012** for this app. After changing webhook queries the app must be reinstalled.
- Each panel module names its source (official API document, library or plugin) at the top. The README says plainly which panels were only built from documents. Addresses and error answers are checked with made-up keys; real sending is never tried (no accounts).
- Mobile numbers accept Persian and Arabic digits, `+98`, `0098`, `98`, `09…`, spaces and dashes; stored as `09xxxxxxxxx`.
- Same Git author as the payments app (`idwnis`). MIT. Nothing public until the owner says so.

## Approaches considered for login

Saleor accounts need an email, `tokenCreate` takes only email and password, and an app cannot issue customer tokens.

1. **Small Saleor plugin + the SMS app (chosen).** A Python package installed into the Saleor image, found through the `saleor.plugins` entry point (`saleor/settings.py`, `EXTERNAL_PLUGINS`). It implements `external_authentication_url` (ask the app to send a code) and `external_obtain_access_tokens` (ask the app to check the code, then find or create the customer and return tokens made with `saleor.core.jwt.create_access_token` / `create_refresh_token`). The app owns codes, limits and sending. Cost: ~200 lines of Python, the owner runs their own Saleor image; if Saleor later drops external plugins, this part must be redone. These hooks are not marked deprecated in 3.24.
2. **The app as an OpenID Connect provider** for Saleor's built-in OpenID Connect plugin. No custom image, but the shopper is redirected to a code page and back, the app must implement a full OIDC provider, and it leans on a built-in plugin (not marked deprecated in 3.24, but Saleor is removing built-in plugins one by one).
3. **Hidden password reset per login** (`requestPasswordReset` → webhook token → `setPassword` returns tokens). Works on Saleor Cloud, but `RESET_PASSWORD_LOCK_TIME` (15 minutes) blocks a second login, it breaks real "forgot password", and depends on a webhook arriving in time.

The owner hosts Saleor on their own server, so approach 1 was chosen.

## Design

### Parts

```
saleor-iran-sms/
  src/            Hono app (like saleor-iran-payments)
  src/panels/     one module per panel + index (one interface)
  plugin/         Python package "saleor-sms-login" (Saleor plugin)
  test/           node --test, fake panel
  docs/           setup guide, frontend guide
```

### Panels

One interface, e.g. `send({ to, pattern, values, text }) → { ok, messageId?, error? }` plus `checkConnection()` (credit/balance call where the panel has one). Each panel declares which codes it needs (key, username, password, sender line) and whether it sends by pattern. The owner chooses one main panel and an optional backup panel; the backup is tried only when the main one fails for a reason other than a rejected number.

### Order messages

Events (async webhooks, payload carries settings through `recipient { privateMetafield }` as in the payments app):

| Message | Saleor event | To |
| --- | --- | --- |
| Order placed and paid (one combined text) | `ORDER_CREATED` when the order is already fully paid | shopper |
| Order placed (not paid yet) | `ORDER_CREATED` when the order is not fully paid | shopper |
| New order alert | `ORDER_CREATED` | owner + staff list |
| Paid | `ORDER_FULLY_PAID`, unless the combined text already went for this order | shopper |
| Sent | `FULFILLMENT_CREATED` | shopper, once per parcel (fulfillment); includes `{tracking}` when present |
| Tracking code added later | `FULFILLMENT_TRACKING_NUMBER_UPDATED` | shopper, only if that parcel's "sent" text went without a code |
| Cancelled | `ORDER_CANCELLED` | shopper |

- Only orders in channels with currency `IRR`. Amount in toman = rial ÷ 10, with thousands separators and Persian digits.
- Shopper number: shipping address phone, else billing address phone, else the customer's login mobile (user metadata).
- Placeholders: `{order}` (order number), `{amount}` (toman), `{name}` (shopper first name), `{tracking}`, `{shop}` (shop name from settings). Unknown placeholders are refused when saving.
- Each message has: on/off, the text, and the pattern code for the main panel (and for the backup panel). Pattern panels get only the values; the text is shown as the thing to register at the panel and used as the preview and for any free-text sending.
- Duplicate protection: each (order, message) — (fulfillment, message) for parcels — is sent at most once; for retries the key is kept in the app's data folder.
- Every send also adds a short note to the order's history ("پیامک «پرداخت شد» به ۰۹۱۲… فرستاده شد" / failed).
- Failures are logged; the webhook still answers 200 so Saleor does not retry forever.

### Dashboard page

Under Orders › "پیامک‌ها" (SMS), for staff with `MANAGE_ORDERS`. Tabs:

- **Panels** — main and backup panel, their codes (secrets never shown again), sender line, "check connection".
- **Messages** — per event: switch, text, pattern codes, live preview with sample values.
- **Staff** — owner and staff: name + mobile.
- **Login** — on/off, login text/pattern, limits, the secret shared with the plugin (shown once, can be renewed).
- **Log** — newest first: time, number, message, panel, result, panel's message id or error. Login texts show "کد ورود" only. A "send test" box: number + message → sends with sample values.

The log is a file in `DATA_DIR`, keeping the latest 5,000 entries.

### Login by SMS code

Flow:

1. Frontend → Saleor `externalAuthenticationUrl(pluginId: "ir.sms-login", input: {mobile})`.
2. Plugin → app `POST /api/login/send` {mobile, ip}, signed with the shared secret. App checks limits, makes a 5-digit code, stores only its keyed hash, sends it by pattern. Answers ok / wait N seconds / refused. Plugin returns that to the frontend (never the code).
3. Shopper types the code. Frontend → `externalObtainAccessTokens(pluginId, input: {mobile, code})`.
4. Plugin → app `POST /api/login/check` {mobile, code, ip}. App answers ok or why not.
5. On ok, plugin finds the customer by **private** metadata `mobile` (shoppers can edit their own public metadata, so public would let anyone claim a number). If more than one account has the number, login is refused and the log says so. Otherwise it creates one: email `m<09xxxxxxxxx>@<placeholder domain from plugin settings>`, `is_active=True`, unusable password, private metadata `mobile`, `is_confirmed=True`. Returns access token, refresh token (with a `csrfToken` in its payload, as `tokenCreate` does), CSRF token and user — standard Saleor tokens, so `tokenRefresh` and every customer query work.
   - *Builder's call:* existing email accounts are not linked automatically (the shop has no real customers yet). Staff can link one later by setting the customer's private metadata `mobile` in the dashboard's metadata card.
6. Staff accounts can never sign in this way (refused if the matched user is staff).

Limits (defaults, editable in the Login tab):

- Code valid 2 minutes; dies after 5 wrong tries.
- Resend after 60 seconds (matches the frontend).
- At most 5 codes per number per hour and 10 per day.
- At most 20 code requests per IP per hour.
- Codes compared in constant time; stored hashed with a key; removed when used or expired.
- Codes never logged; requests bodies with `code` never printed.

Plugin settings (Saleor's plugin page in the dashboard): app URL, shared secret, placeholder email domain. The plugin forwards the client IP: `REMOTE_ADDR`, or the address the trusted proxy put into `X-Forwarded-For` when a "trusted proxy count" is set in the plugin settings (never the raw first hop, which anyone can fake).

*Builder's call:* the frontend guide says to call the two login mutations from the shopper's browser, not from the Next.js server; otherwise every request has the server's IP and the per-IP limit would lock the shop out.

*Builder's call:* placeholder emails use a domain that receives no mail (default `sms-login.invalid`), so Saleor's emails to these shoppers fail quietly instead of reaching a stranger. Asking shoppers for a real email is left to the frontend.

### Running

- Local: launch configuration on port 8012, relay inside `saleor-saleor-1` like the other apps; plugin installed into the container with `pip install -e` and Saleor restarted.
- Production: a three-line Dockerfile `FROM` the Saleor image adding the plugin package; app container like the payments app.

## Done means

On the local Saleor: placing and paying an order in channel `iran` sends the right texts to a fake panel (seen in the log and the order history); the owner edits texts and panels in the dashboard; a shopper signs in with a mobile code end to end through Saleor's GraphQL (shown by a small test page in the app); tests pass.

## Left to the builder

- Exact panel endpoints, field names and error codes, from each panel's official document (named in each module).
- File layout inside `src/`, names of modules, wording of Persian/English labels.
- How the fake panel is built, and the test page's look.
- Storage format of the log and duplicate keys.
