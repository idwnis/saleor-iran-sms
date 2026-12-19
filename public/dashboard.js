/** The SMS page inside the Saleor dashboard. The dashboard sends the staff member's token, language and theme. */
import { texts } from "./texts.js";

const root = document.documentElement;
const page = document.getElementById("page");
const dashboard = root.dataset.dashboard;
const query = new URLSearchParams(location.search);

let token = "";
let language = "fa";
let tab = "panels";
let t = texts.fa;

/* ---------- small helpers ---------- */

/** Builds an element. Text is always set as text, never as HTML. */
function h(tag, props = {}, ...children) {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (name.startsWith("on")) element.addEventListener(name.slice(2), value);
    else if (name in element && name !== "list") element[name] = value;
    else element.setAttribute(name, value === true ? "" : value);
  }
  element.append(...children.flat(Infinity).filter((child) => child || child === 0));
  return element;
}
const locale = () => (language === "fa" ? "fa-IR" : "en-GB");
const digits = (text) => (language === "fa" ? String(text).replace(/\d/g, (d) => "۰۱۲۳۴۵۶۷۸۹"[d]) : String(text));
const latin = (text) => String(text).replace(/[۰-۹٠-٩]/g, (d) => String(d.charCodeAt(0) & 0xf));
const dateTime = (text) => new Date(text).toLocaleString(locale(), { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Tehran" });
const SAMPLE = { order: "۱۲۳۴", amount: "۲۵٬۰۰۰٬۰۰۰", name: "علی", tracking: "۱۲۳۴۵۶۷۸۹۰۱۲۳۴۵۶۷۸۹۰۱۲", code: "۴۸۲۱۳", product: "گوشی نمونه", link: "shop.ir/p/12", status: "تأیید شد", stop: "shop.ir/s/12" };
const fill = (text, values) => text.replace(/\{(\w+)\}/g, (whole, name) => values[name] ?? whole);

/* ---------- talking to the dashboard ---------- */

const tell = (type, payload) => parent.postMessage({ type, payload: { actionId: crypto.randomUUID(), ...payload } }, dashboard);
const toast = (status, title) => tell("notification", { status, title });

function setLanguage(code) {
  language = code?.toLowerCase().startsWith("fa") ? "fa" : "en";
  t = texts[language];
  root.lang = language;
  root.dir = language === "fa" ? "rtl" : "ltr";
  document.title = t.title;
}
const setTheme = (theme) => (root.dataset.theme = theme?.toLowerCase().includes("dark") ? "dark" : "light");

addEventListener("message", ({ origin, source, data }) => {
  if (origin !== dashboard || source !== parent) return;
  const { type, payload = {} } = data ?? {};
  if (type === "handshake" || type === "tokenRefresh") {
    const isFirst = !token;
    token = payload.token;
    if (isFirst) draw();
  } else if (type === "theme") setTheme(payload.theme);
  else if (type === "localeChanged") {
    const before = language;
    setLanguage(payload.locale);
    if (before !== language && token) draw();
  }
});

class CallError extends Error {
  constructor(answer) {
    super(answer.code ?? answer.error);
    this.answer = answer;
  }
}
async function call(method, path, body) {
  const response = await fetch(path, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body && { "Content-Type": "application/json" }) },
    body: body && JSON.stringify(body),
  });
  const answer = await response.json().catch(() => ({ error: "other" }));
  if (!response.ok) throw new CallError(answer);
  return answer;
}
const errorText = (error) => t.errors[error.message] ?? t.errors.other;

/* ---------- form pieces ---------- */

function field({ id, label, hint, wide, control }) {
  const error = h("p", { className: "error", id: `${id}-error`, role: "alert" });
  const note = hint && h("p", { className: "hint", id: `${id}-hint` }, hint);
  control.id = id;
  control.setAttribute("aria-describedby", `${id}-hint ${id}-error`);
  return h("div", { className: wide ? "field wide" : "field" }, h("label", { htmlFor: id }, label), control, note, error);
}
const toggle = (label, checked) => {
  const input = h("input", { type: "checkbox", role: "switch", checked });
  return { input, element: h("label", { className: "switch" }, input, h("span", {}, label)) };
};
const ltrInput = (props = {}) => {
  const input = h("input", { type: "text", className: "ltr", autocomplete: "off", ...props });
  input.spellcheck = false;
  return input;
};

function showError({ field: name, code }) {
  const control = document.getElementById(name);
  const box = document.getElementById(`${name}-error`);
  if (control?.closest("details")) control.closest("details").open = true;
  if (!control || !box) return toast("error", t.errors[code] ?? t.errors.other);
  box.textContent = t.errors[code] ?? t.errors.other;
  control.setAttribute("aria-invalid", "true");
  control.focus();
}
function clearErrors() {
  for (const box of document.querySelectorAll(".field .error")) box.textContent = "";
  for (const control of document.querySelectorAll("[aria-invalid]")) control.removeAttribute("aria-invalid");
}

/** A save button that sends what `collect` gathers and redraws with the answer. */
function saveBar(collect) {
  const button = h("button", { type: "submit", className: "btn primary" }, t.save);
  const form = (...content) =>
    h(
      "form",
      {
        noValidate: true,
        onsubmit: async (event) => {
          event.preventDefault();
          clearErrors();
          button.disabled = true;
          try {
            settings = await call("PUT", "/api/settings", collect());
            toast("success", t.saved);
            draw();
          } catch (error) {
            if (error.answer?.field) showError(error.answer);
            else toast("error", errorText(error));
          } finally {
            button.disabled = false;
          }
        },
      },
      ...content,
      h("div", { className: "save-bar" }, button),
    );
  return form;
}

let settings = null;
const panelName = (id) => settings.panels.find((panel) => panel.id === id)?.name ?? id;

/* ---------- tab: panels ---------- */

function panelsTab(box) {
  const shopName = h("input", { type: "text", value: settings.shopName, maxLength: 40 });
  const choice = (id, value, allowNone) =>
    h(
      "select",
      { id },
      allowNone && h("option", { value: "", selected: !value }, t.none),
      !allowNone && !value && h("option", { value: "", selected: true }, "—"),
      settings.panels.map((panel) => h("option", { value: panel.id, selected: panel.id === value }, panel.name)),
    );
  const main = choice("mainPanel", settings.mainPanel, false);
  const backup = choice("backupPanel", settings.backupPanel, true);
  const inputs = {};
  const groups = settings.panels.map((panel) => {
    inputs[panel.id] = {};
    const fields = panel.codes.map(({ key, isSecret, isSaved, value }) => {
      const control = ltrInput(
        isSecret ? { type: "password", placeholder: isSaved ? t.savedSecret : "" } : { value: value ?? "" },
      );
      inputs[panel.id][key] = control;
      return field({ id: `panels.${panel.id}.${key}`, label: t.codes[key] ?? key, control });
    });
    const result = h("p", { className: "hint", role: "status" });
    const check = h(
      "button",
      {
        type: "button",
        className: "btn",
        onclick: async () => {
          check.disabled = true;
          result.textContent = t.loading;
          try {
            const answer = await call("POST", `/api/settings/check/${panel.id}`);
            result.textContent = answer.ok ? t.checkOk(answer.credit && digits(answer.credit)) : t.checkBad(answer.reason);
          } catch (error) {
            result.textContent = errorText(error);
          } finally {
            check.disabled = false;
          }
        },
      },
      t.check,
    );
    const isChosen = panel.id === settings.mainPanel || panel.id === settings.backupPanel;
    return h(
      "details",
      { className: "group", open: isChosen },
      h("summary", {}, h("h3", {}, panel.name)),
      fields.length ? h("div", { className: "fields" }, fields) : null,
      h("div", { className: "row more" }, check, result),
    );
  });
  const form = saveBar(() => ({
    shopName: shopName.value,
    mainPanel: main.value || null,
    backupPanel: backup.value || null,
    panels: Object.fromEntries(
      Object.entries(inputs).map(([id, codes]) => [id, { codes: Object.fromEntries(Object.entries(codes).map(([key, input]) => [key, input.value])) }]),
    ),
  }));
  box.replaceChildren(
    form(
      h(
        "section",
        { className: "part" },
        h(
          "div",
          { className: "fields" },
          field({ id: "shopName", label: t.shopName, hint: t.shopNameHint, control: shopName, wide: true }),
          field({ id: "mainPanel", label: t.mainPanel, control: main }),
          field({ id: "backupPanel", label: t.backupPanel, hint: t.backupHint, control: backup }),
        ),
      ),
      h("section", { className: "part" }, h("h2", {}, t.panelCodes), groups),
    ),
  );
}

/* ---------- tab: messages ---------- */

const ORDER_MESSAGES = ["placedPaid", "placed", "paid", "sent", "tracking", "cancelled", "staffNewOrder"];
const APP_MESSAGES = ["restock", "priceDrop", "answer", "returnUpdate", "cartReminder", "partnerUpdate", "deliveryCode", "reservation", "tradeIn"];

function messageGroup(id, inputs, { withSwitch = true } = {}) {
  const saved = settings.messages[id];
  const enabled = toggle(t.on, saved.enabled);
  enabled.input.setAttribute("aria-label", `${t.messageNames[id]}: ${t.on}`);
  const text = h("textarea", { rows: 3, maxLength: 500, value: saved.text });
  const preview = h("p", { className: "hint", "aria-live": "polite" });
  const showPreview = () => (preview.textContent = `${t.preview}: ${fill(text.value, { ...SAMPLE, shop: settings.shopName || "فروشگاه" })}`);
  text.addEventListener("input", showPreview);
  showPreview();
  const names = settings.placeholders[id].map((name) => t.placeholderNames[name]).join("، ");
  const chosen = [settings.mainPanel, settings.backupPanel].filter((panel) => panel && panel !== "fake");
  const patterns = Object.fromEntries(
    chosen.map((panel) => [panel, ltrInput({ value: saved.patterns[panel] ?? "" })]),
  );
  inputs[id] = { enabled: withSwitch ? enabled.input : null, text, patterns };
  return h(
    "details",
    { className: "group" },
    h("summary", {}, h("h3", {}, t.messageNames[id]), withSwitch && h("span", { onclick: (e) => e.stopPropagation() }, enabled.element)),
    t.messageHints[id] && h("p", { className: "hint" }, t.messageHints[id]),
    h(
      "div",
      { className: "fields" },
      field({ id: `messages.${id}.text`, label: t.text, hint: t.textHint(names), control: text, wide: true }),
      h("div", { className: "wide" }, preview),
      chosen.map((panel) =>
        field({
          id: `messages.${id}.patterns.${panel}`,
          label: t.pattern(panelName(panel), settings.panels.find((p) => p.id === panel)?.patternHint ?? ""),
          control: patterns[panel],
        }),
      ),
    ),
  );
}
const collectMessages = (inputs) => ({
  messages: Object.fromEntries(
    Object.entries(inputs).map(([id, { enabled, text, patterns }]) => [
      id,
      {
        ...(enabled && { enabled: enabled.checked }),
        text: text.value,
        patterns: Object.fromEntries(Object.entries(patterns).map(([panel, input]) => [panel, input.value])),
      },
    ]),
  ),
});

function messagesTab(box) {
  const inputs = {};
  const form = saveBar(() => collectMessages(inputs));
  box.replaceChildren(form(h("section", { className: "part" }, ORDER_MESSAGES.map((id) => messageGroup(id, inputs))),
    h("section", { className: "part" }, h("h2", {}, t.appMessages), h("p", { className: "hint" }, t.appMessagesHint), APP_MESSAGES.map((id) => messageGroup(id, inputs)))));
}

/* ---------- tab: staff ---------- */

function staffTab(box) {
  const people = settings.staff.map((person) => ({ ...person }));
  const list = h("div", {});
  const drawList = () =>
    list.replaceChildren(
      ...people.map((person, index) => {
        const name = h("input", { type: "text", value: person.name, maxLength: 60, oninput: () => (person.name = name.value) });
        const mobile = ltrInput({ value: person.mobile, inputMode: "tel", oninput: () => (person.mobile = mobile.value) });
        return h(
          "div",
          { className: "fields group" },
          field({ id: `staff.${index}.name`, label: t.staffName, control: name }),
          field({ id: `staff.${index}.mobile`, label: t.mobile, control: mobile }),
          h(
            "div",
            { className: "wide" },
            h("button", { type: "button", className: "link", onclick: () => (people.splice(index, 1), drawList()) }, t.remove),
          ),
        );
      }),
    );
  drawList();
  const add = h("button", { type: "button", className: "btn more", onclick: () => (people.push({ name: "", mobile: "" }), drawList()) }, t.addPerson);
  const form = saveBar(() => ({ staff: people.map(({ name, mobile }) => ({ name, mobile: latin(mobile) })) }));
  box.replaceChildren(form(h("section", { className: "part" }, h("p", { className: "hint" }, t.staffHint), list, add)));
}

/* ---------- tab: login ---------- */

function loginTab(box) {
  const enabled = toggle(t.loginOn, settings.login.enabled);
  const limits = Object.fromEntries(
    Object.entries(settings.login.limits).map(([key, value]) => [key, ltrInput({ value: digits(value), inputMode: "numeric" })]),
  );
  const inputs = {};
  const secretBox = h("p", { className: "hint", id: "login.sharedSecret-text" }, settings.login.hasSecret ? t.secretSaved : t.secretNone);
  const renew = h(
    "button",
    {
      type: "button",
      className: "btn",
      onclick: async () => {
        if (settings.login.hasSecret && !confirm(t.newSecretConfirm)) return;
        try {
          const { secret } = await call("POST", "/api/settings/login-secret");
          settings.login.hasSecret = true;
          secretBox.replaceChildren(h("code", { className: "ltr" }, secret), h("br"), t.secretShown);
        } catch (error) {
          toast("error", errorText(error));
        }
      },
    },
    t.newSecret,
  );
  const form = saveBar(() => ({
    login: {
      enabled: enabled.input.checked,
      limits: Object.fromEntries(Object.entries(limits).map(([key, input]) => [key, latin(input.value)])),
    },
    ...collectMessages(inputs),
  }));
  enabled.input.id = "login.sharedSecret";
  box.replaceChildren(
    form(
      h(
        "section",
        { className: "part" },
        enabled.element,
        h("p", { className: "hint" }, t.loginHint),
        h("p", { className: "error", id: "login.sharedSecret-error", role: "alert" }),
        h("div", { className: "fields" }, h("div", { className: "field wide" }, h("label", {}, t.secret), secretBox, h("div", {}, renew))),
        h(
          "div",
          { className: "fields" },
          Object.entries(limits).map(([key, input]) => {
            const [low, high] = settings.limitRanges[key];
            return field({ id: `login.limits.${key}`, label: t.limits[key], hint: t.range(digits(low), digits(high)), control: input });
          }),
        ),
      ),
      h("section", { className: "part" }, messageGroup("login", inputs, { withSwitch: false })),
    ),
  );
}

/* ---------- tab: log ---------- */

async function logTab(box) {
  const to = ltrInput({ inputMode: "tel", placeholder: "09xx xxx xxxx" });
  const which = h("select", {}, [...ORDER_MESSAGES, ...APP_MESSAGES, "login"].map((id) => h("option", { value: id }, t.messageNames[id])));
  const result = h("p", { className: "hint", role: "status" });
  const send = h("button", { type: "submit", className: "btn primary" }, t.send);
  const test = h(
    "form",
    {
      className: "part",
      noValidate: true,
      onsubmit: async (event) => {
        event.preventDefault();
        clearErrors();
        send.disabled = true;
        try {
          const answer = await call("POST", "/api/test-send", { to: latin(to.value), message: which.value });
          result.textContent = `${t.testDone[answer.status]} ${answer.reason ?? ""}`;
          rows.replaceChildren();
          await load(0);
        } catch (error) {
          if (error.answer?.field === "to") showError({ field: "test-to", code: error.answer.code });
          else result.textContent = errorText(error);
        } finally {
          send.disabled = false;
        }
      },
    },
    h("h2", {}, t.testSend),
    h("p", { className: "hint" }, t.testHint),
    h(
      "div",
      { className: "fields" },
      field({ id: "test-to", label: t.mobile, control: to }),
      field({ id: "test-message", label: t.message, control: which }),
    ),
    h("div", { className: "row more" }, send, result),
  );
  const rows = h("tbody", {});
  const table = h("table", { className: "table" }, h("thead", {}, h("tr", {}, t.columns.map((name) => h("th", {}, name)))), rows);
  const more = h("button", { type: "button", className: "btn more" }, t.more);
  const empty = h("p", { className: "empty" }, t.empty);
  const statusClass = { sent: "good", rejected: "bad", failed: "bad", skipped: "plain" };
  const load = async (after) => {
    const { entries, next } = await call("GET", `/api/log?after=${after}`);
    rows.append(
      ...entries.map((entry) =>
        h(
          "tr",
          {},
          h("td", {}, dateTime(entry.at)),
          h("td", { className: "ltr" }, entry.to),
          h("td", {}, entry.message === "test" ? t.testMessage : (t.messageNames[entry.message] ?? entry.message), entry.orderNumber && h("div", { className: "hint" }, t.order(digits(entry.orderNumber)))),
          h("td", {}, entry.panel ? panelName(entry.panel) : "—"),
          h("td", {}, h("span", { className: `status ${statusClass[entry.result]}` }, t.results[entry.result])),
          h("td", { className: "reason" }, entry.detail),
        ),
      ),
    );
    more.hidden = next === null;
    more.onclick = () => load(next);
    table.hidden = !rows.children.length;
    empty.hidden = rows.children.length > 0;
  };
  const unsentBox = h("section", { className: "part" });
  const loadUnsent = async (message = "") => {
    const { texts } = await call("GET", "/api/unsent");
    const act = (method, path) => async (event) => {
      event.currentTarget.disabled = true;
      let answer;
      try {
        const { status, reason = "" } = await call(method, path);
        answer = status ? `${t.testDone[status]} ${reason}` : "";
      } catch (error) {
        answer = error.answer?.error === "gone" ? t.unsentGone : errorText(error);
      }
      rows.replaceChildren();
      await Promise.all([loadUnsent(answer), load(0)]);
    };
    unsentBox.hidden = !texts.length && !message;
    unsentBox.replaceChildren(
      h("h2", {}, t.unsent),
      h("p", { className: "hint" }, t.unsentHint),
      h("p", { className: "hint", role: "status" }, message),
      h(
        "table",
        { className: "table", hidden: !texts.length },
        h(
          "tbody",
          {},
          texts.map((text) =>
            h(
              "tr",
              {},
              h("td", {}, dateTime(text.at)),
              h("td", { className: "ltr" }, text.to),
              h("td", {}, t.messageNames[text.message], text.orderNumber && h("div", { className: "hint" }, t.order(digits(text.orderNumber)))),
              h("td", { className: "reason" }, text.reason),
              h(
                "td",
                {},
                h(
                  "div",
                  { className: "row" },
                  h("button", { type: "button", className: "btn primary", onclick: act("POST", `/api/unsent/${text.id}/send`) }, t.sendAgain),
                  h("button", { type: "button", className: "btn", onclick: act("DELETE", `/api/unsent/${text.id}`) }, t.drop),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  };
  box.replaceChildren(test, unsentBox, h("section", { className: "part" }, h("h2", {}, t.tabs.log), table, empty, more));
  await Promise.all([loadUnsent(), load(0)]);
}

/* ---------- drawing ---------- */

async function draw() {
  const box = h("div", {}, h("p", { className: "muted" }, t.loading));
  const tabs = Object.keys(t.tabs).map((name) =>
    h("button", { type: "button", role: "tab", "aria-selected": String(tab === name), onclick: () => ((tab = name), draw()) }, t.tabs[name]),
  );
  page.replaceChildren(h("div", { className: "page" }, h("div", { className: "tabs", role: "tablist", "aria-label": t.title }, tabs), box));
  try {
    settings ??= await call("GET", "/api/settings");
    const content = { panels: panelsTab, messages: messagesTab, staff: staffTab, login: loginTab, log: logTab }[tab];
    await content(box);
  } catch (error) {
    box.replaceChildren(
      h("p", { className: "notice bad", role: "alert" }, errorText(error)),
      h("button", { type: "button", className: "btn more", onclick: () => ((settings = null), draw()) }, t.retry),
    );
  }
}

setTheme(query.get("theme"));
setLanguage("fa");
if (parent === window) page.replaceChildren(h("p", { className: "page muted" }, t.errors.outside));
else tell("notifyReady", {});
