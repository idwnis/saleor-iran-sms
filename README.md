# Iranian SMS for Saleor

A Saleor app that texts shoppers about their orders through Iranian SMS panels, and a small Saleor plugin that lets
shoppers sign in with their mobile number and a code, with no password.

- **Order texts.** The shopper gets a text when the order is placed, paid, sent (with the post tracking code when
  there is one) or cancelled. An order paid as it is placed gets one «ثبت و پرداخت» text, not two. The owner and
  chosen staff get a text for every new order. Each text is shown on the order's history in the dashboard.
- **Login by SMS code.** 5-digit codes with an expiry, a limit on tries, a wait before a new code, and limits per
  number, per connection (an IPv6 /64 counts as one) and for the whole shop per hour. Codes are never written to
  any log.
- **Panels.** MeliPayamak, sms.ir, Kavenegar, Faraz SMS / IPPanel, Ghasedak and MaxSMS, with pattern (template) sending,
  plus a backup panel used when the main one does not answer.

Only orders in rials (IRR) are texted. Amounts are written in toman.

## Which panels were really tried

**None has sent a real message.** No panel account was used. Every panel was asked with made-up keys and answered
with its documented "wrong key" error, which shows the addresses, the way the key is passed and the form of the
answers are right. The rest was built from each panel's official documents or official library, named at the top
of each file in `src/panels/`. Details and open points: [docs/panels.md](docs/panels.md).

Send one test text with each panel you use («ارسال آزمایشی» on the log tab) before relying on it.

## In the dashboard

Orders › **پیامک‌ها**, in Persian or English, with five tabs:

| Tab | What it does |
| --- | --- |
| پنل‌ها (Panels) | Shop name for `{shop}`, the main and backup panel, each panel's keys and sender line, «بررسی اتصال» |
| پیام‌ها (Messages) | On/off and text of each message, a live preview, and the pattern code for each chosen panel |
| کارکنان (Staff) | Names and numbers that get the new-order text |
| ورود با پیامک (Login) | On/off, the limits, the login text and the secret shared with the plugin |
| گزارش ارسال (Log) | A test send, the texts that did not go with a «ارسال دوباره» button, and every send with its result. Numbers are shown masked. |

Placeholders: `{order}` order number, `{amount}` amount in toman, `{name}` shopper's first name, `{tracking}` post
tracking code, `{shop}` shop name; the login text has only `{code}` and `{shop}`. Panels that send by pattern use the
text only for the preview: the approved pattern on the panel is what the shopper gets, so keep the two alike.

Keys are kept encrypted in the app's private metadata in Saleor.

## Login by SMS

The plugin (`plugin/`) adds nothing to Saleor's API: the frontend uses Saleor's own `externalAuthenticationUrl` and
`externalObtainAccessTokens`, and gets ordinary Saleor tokens. Customers are found by the number in their private
metadata; new ones get a placeholder email such as `m09121234567@sms-login.invalid`. Staff can never sign in this way.

- Putting the plugin into Saleor: [docs/plugin-image.md](docs/plugin-image.md)
- What the frontend does: [docs/connect-your-frontend.md](docs/connect-your-frontend.md)

Codes and the counters behind the limits are kept **in the app's memory**. A restart forgets them: codes already
sent stop working and the counters start again. Run one copy of the app.

## Texts for your other apps

With `SEND_SECRET` set, another app of the shop can send the texts under "Texts for the shop's other apps" (back in
stock, price went down, question answered, return status, abandoned cart):

```http
POST /api/send
Authorization: Bearer <SEND_SECRET>

{ "id": "restock:1234", "to": "09121234567", "message": "restock", "values": { "product": "…", "link": "https://…" } }
```

`id` is the caller's own name for the text. The same id never brings a second text, so a caller that got no answer can
simply ask again. `202` means the text is in this app's outbox; one the panel refuses shows up under "Texts that did
not go". Without `SEND_SECRET` the address is closed.

## Run it on this computer

Needs Node 24, and the local Saleor in Docker.

1. `cp .env.example .env`, put a random `SECRET_KEY` (at least 32 characters) in it and set `TEST_LOGIN=true`.
2. `npm install`, then `npm run dev` (port 8012).
3. Inside the Saleor container, start a relay from its port 8012 to this computer's (on `127.0.0.1` and `[::1]`), as
   for the other apps.
4. Put the plugin into the container: see [docs/plugin-image.md](docs/plugin-image.md#on-this-computer).
5. `npm run local-demo` installs the app, chooses the fake panel, adds a staff number and switches the plugin on.
6. With the shipping app running, `npm run demo-orders` places, sends and cancels orders in
   channel `iran` and prints what was texted.
7. http://localhost:8012/test-login signs in by SMS like a frontend would, with a pretend phone showing the codes.

`TEST_LOGIN=true` turns on the fake panel and the test login page. **Never set it in a real shop**: that page shows
codes.

Tests: `npm test` for the app; the plugin's tests run inside the Saleor container (see the plugin document).

## Going live

1. Run the app (the `Dockerfile` is ready) behind HTTPS, with `TEST_LOGIN=false`, a `SECRET_KEY` kept safe, and a
   volume for `/data` (the send log, the texts on their way and the guard
   against double texts; run one copy of the app only). On stop it finishes texts already on
   their way, which can take up to 16 s: give the container 30 s (`docker run --stop-timeout 30`, or
   `stop_grace_period: 30s` in Compose).
2. Install it in the dashboard from `https://<app address>/api/manifest`.
3. Enter your panel's keys and pattern codes, «بررسی اتصال», then a test send.
4. For SMS login: add the plugin to your Saleor image, make a secret on the login tab, save it in the plugin, switch
   both on. The plugin and the app sign what they send each other, so update them together.

## License

MIT
