// The shopper's side of SMS login, as a frontend would do it, against Saleor's own API.
const root = document.documentElement;
const api = root.dataset.saleor;
const pluginId = root.dataset.plugin;
const $ = (id) => document.getElementById(id);

async function saleor(query, variables) {
  const response = await fetch(api, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables }),
  });
  return (await response.json()).data;
}

const say = (text) => ($("status").textContent = text);

async function showPhone() {
  const mobile = $("mobile").value;
  const { texts } = await (await fetch(`/test-login/outbox?to=${encodeURIComponent(mobile)}`)).json();
  $("texts").replaceChildren(
    ...texts.map((values) => {
      const item = document.createElement("li");
      item.textContent = Object.entries(values).map(([name, value]) => `${name}: ${value}`).join(" — ");
      return item;
    }),
  );
}

$("ask").addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = await saleor(
    `mutation($pluginId: String!, $input: JSONString!) { externalAuthenticationUrl(pluginId: $pluginId, input: $input) { authenticationData errors { message code } } }`,
    { pluginId, input: JSON.stringify({ mobile: $("mobile").value }) },
  );
  const result = data.externalAuthenticationUrl;
  if (result.errors.length) return say(result.errors[0].message);
  const answer = JSON.parse(result.authenticationData || "{}");
  const words = {
    sent: `کد فرستاده شد. کد تازه پس از ${answer.resendSeconds} ثانیه.`,
    wait: `${answer.seconds} ثانیه دیگر دوباره بخواهید.`,
    limited: "برای این شماره بیش از اندازه کد خواسته شده است.",
    invalid_mobile: "شماره موبایل درست نیست.",
    disabled: "ورود با پیامک خاموش است.",
    failed: "پیامک فرستاده نشد.",
  };
  say(words[answer.status] ?? answer.status);
  $("check").hidden = answer.status !== "sent" && answer.status !== "wait";
  await showPhone();
});

$("check").addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = await saleor(
    `mutation($pluginId: String!, $input: JSONString!) { externalObtainAccessTokens(pluginId: $pluginId, input: $input) { token refreshToken csrfToken user { email } errors { message code } } }`,
    { pluginId, input: JSON.stringify({ mobile: $("mobile").value, code: $("code").value }) },
  );
  const result = data.externalObtainAccessTokens;
  if (result.errors.length) return say(result.errors[0].message);
  const refreshed = await saleor(
    `mutation($refreshToken: String!) { tokenRefresh(refreshToken: $refreshToken) { token errors { message } } }`,
    { refreshToken: result.refreshToken },
  );
  const me = await fetch(api, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${refreshed.tokenRefresh.token}` },
    body: JSON.stringify({ query: "{ me { id email } }" }),
  });
  say("وارد شدید.");
  $("who").textContent = JSON.stringify({ signedInAs: result.user.email, afterTokenRefresh: (await me.json()).data.me }, null, 2);
});
