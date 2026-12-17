# What each SMS panel answered

On 2026-12-17 every panel was asked with **made-up keys** (`npm run probe-panels`). No account was used and **no
message was sent by any panel**. This shows that the address, the way the key is passed and the form of the answer
are right. It does not show that a real message goes out: send one test text with each panel you use
(«ارسال آزمایشی» on the log tab) before relying on it.

| Panel | Address asked | Answer to the made-up key | Built from |
| --- | --- | --- | --- |
| MeliPayamak (ملی پیامک) | `rest.payamak-panel.com/api/SendSMS/GetCredit`, `…/BaseServiceNumber` | `UserNameAndPasswordFailed`; sending: `RetStatus 35 InvalidData` | Official documents and official Node library |
| sms.ir | `api.sms.ir/v1/credit`, `…/v1/send/verify` | HTTP 401, status 10 «کلید وب سرویس نامعتبر است» | Official documents and official Node library |
| Kavenegar (کاوه‌نگار) | `api.kavenegar.com/v1/{key}/account/info.json`, `…/verify/lookup.json` | HTTP 403 «کد شناسائی معتبر نمی باشد» | Official documents and official Node library |
| Faraz SMS / IPPanel | `edge.ippanel.com/v1/api/payment/credit/mine`, `…/api/send` | HTTP 401 `Invalid token` | Official Edge documents |
| Ghasedak (قاصدک) | `gateway.ghasedak.me/rest/api/v1/WebService/GetAccountInformation`, `…/SendOtpSMS` | HTTP 401 «ApiKey معتبر نمی باشد» | Official documents and official Node library |
| MaxSMS (مکث اس‌ام‌اس) | `api.panelchi.com/account/info`, `…/sms/pattern` | HTTP 401 «توکن API نامعتبر یا غیرفعال است» | Panelchi's official documents and OpenAPI file, linked from maxsms.co |

Things the documents left open, to watch on the first real send:

- **MeliPayamak:** the variables are sent separated by `;` in the order of the approved text.
- **Kavenegar:** the values fill `token`, `token2`, `token3`, `token10`, `token20` in the order of the text. Spaces in the
  first three become half-spaces, because Kavenegar does not allow spaces there.
- **IPPanel:** only two error codes are documented, so an invalid number shows as a failure, and the backup panel is tried.
- **Ghasedak:** the documents do not pin down where the message id is in the answer; the log may show it empty.
- **MaxSMS:** the sender line `10001` is the one Panelchi's documents name for pattern sending.
