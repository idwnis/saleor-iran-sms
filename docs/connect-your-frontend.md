# Signing in by SMS from your own frontend

Your frontend talks only to Saleor, with two mutations Saleor already has. The plugin id is `idwnis.sms-login`.
Nothing new is needed on the frontend's server, and no secret goes to the browser.

## 1. Ask for a code

```graphql
mutation AskCode($input: JSONString!) {
  externalAuthenticationUrl(pluginId: "idwnis.sms-login", input: $input) {
    authenticationData
    errors { field message code }
  }
}
```

`input` is a JSON **string**: `"{\"mobile\":\"09121234567\"}"`. The number may be written with Persian digits, spaces,
`+98` or `0098`.

`authenticationData` is a JSON string too. Its `status` says what happened:

| status | Show the shopper |
| --- | --- |
| `sent` | The code was sent. `resendSeconds` says when «ارسال دوباره» may be pressed. |
| `wait` | Too soon. `seconds` says how long to wait. |
| `limited` | Too many codes for this number or this connection. Try later. |
| `invalid_mobile` | The number is not an Iranian mobile number. |
| `disabled` | SMS login is off in the app. |
| `failed` | The text could not be sent (panel down, or the app could not be reached). |

Use `resendSeconds` for the resend timer instead of a fixed number, so the frontend follows the limits set in the
dashboard. The code has **5 digits**.

## 2. Sign in with the code

```graphql
mutation SignIn($input: JSONString!) {
  externalObtainAccessTokens(pluginId: "idwnis.sms-login", input: $input) {
    token
    refreshToken
    csrfToken
    user { id email firstName }
    errors { field message code }
  }
}
```

`input`: `"{\"mobile\":\"09121234567\",\"code\":\"12345\"}"`.

On success you get ordinary Saleor tokens. Keep and refresh them exactly as after `tokenCreate`: `tokenRefresh`
works unchanged. A first sign-in creates the customer; later ones with the same number return the same customer.

On failure `errors[0].message` is a Persian sentence you can show as it is: wrong code (with the tries left in
brackets), expired code, account switched off, or «ورود با پیامک در دسترس نیست».

## Things to know

- New customers have an address like `m09121234567@sms-login.invalid`. It receives no mail. The shopper cannot
  change it themselves: Saleor's `requestEmailChange` asks for the account's password, and SMS customers have none
  (a password reset would go to the address that receives no mail). If a customer wants a real email, staff can
  change it in the dashboard under Customers. SMS login keeps working, because it finds the customer by the number
  kept in the account's private metadata, not by the email.
- Staff accounts can never sign in this way.
- Codes and the counters behind the limits live in the app's memory. Restarting the app forgets them: codes already
  sent stop working and the counters start again.
