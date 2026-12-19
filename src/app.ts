import { serveStatic } from "@hono/node-server/serve-static";
import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { createHash, timingSafeEqual } from "node:crypto";
import type { JWTVerifyGetKey } from "jose";
import type { Config } from "./config.ts";
import { decrypt, encrypt } from "./crypto.ts";
import { type SendLog, type SentKeys, serialize } from "./log.ts";
import { answerSignature, createLoginCodes, type LoginRoute, pluginSignature, SIGNATURE_HEADER } from "./login.ts";
import { APP_IDENTIFIER, manifest, orderWebhooks } from "./manifest.ts";
import type { WebhookOrder } from "./messages.ts";
import { maskMobile, normalizeMobile } from "./mobile.ts";
import { type AppText, type OrderEvent, queueAppText, queueOrderEvent, resume, sendJob } from "./orders.ts";
import type { Outbox } from "./outbox.ts";
import { dashboardPage } from "./pages.ts";
import { catalogEntry, isPanelId, type PanelId } from "./panels/index.ts";
import type { Panel } from "./panels/types.ts";
import { addOrderNote, readOwnApp, type SaleorApi, SaleorError, saveOwnSettings } from "./saleor/api.ts";
import type { Installation, InstallationStore } from "./saleor/installation.ts";
import { checkStaff, isSignedBySaleor } from "./saleor/keys.ts";
import { sendSms } from "./sender.ts";
import { addTestLogin } from "./test-login.ts";
import {
  appMessageIds,
  applyChanges,
  defaultSettings,
  type MessageId,
  messageIds,
  PLACEHOLDERS,
  parseSettings,
  publicSettings,
  renewSharedSecret,
  type Settings,
  SettingsError,
  withoutFakePanels,
} from "./settings.ts";

export interface Deps {
  config: Config;
  keys: JWTVerifyGetKey;
  api: SaleorApi;
  store: InstallationStore;
  panels: Record<PanelId, Panel>;
  sendLog: SendLog;
  sentKeys: SentKeys;
  outbox: Outbox;
  /** Server log. Never receives codes, keys or full numbers. */
  print?: (line: string) => void;
  /** Runs work after the answer to Saleor has gone. */
  background?: (task: Promise<unknown>) => void;
  now?: () => number;
}

interface OrderWebhookBody {
  recipient: { privateMetafield: string | null } | null;
  order?: WebhookOrder | null;
  fulfillment?: { id: string; trackingNumber: string | null } | null;
}

/** Example values for a test send; the code is not a real one. */
const SAMPLE = { order: "۱۲۳۴", amount: "۲۵٬۰۰۰٬۰۰۰", name: "علی", tracking: "۱۲۳۴۵۶۷۸۹۰۱۲۳۴۵۶۷۸۹۰۱۲", code: "۰۰۰۰۰", product: "گوشی نمونه", link: "https://example.ir/p", status: "تأیید شد", stop: "https://example.ir/s" };

const digest = (text: string) => createHash("sha256").update(text).digest();

/** Null when anything about the text is not as it should be. */
function readAppText(input: unknown): AppText | null {
  const { id, to, message, values } = (input ?? {}) as Record<string, unknown>;
  const mobile = typeof to === "string" ? normalizeMobile(to) : null;
  const known = appMessageIds.find((one) => one === message);
  if (typeof id !== "string" || !/^[\w:.-]{4,120}$/.test(id) || !mobile || !known) return null;
  if (typeof values !== "object" || values === null) return null;
  const clean = Object.entries(values).filter(([name]) => name !== "shop" && PLACEHOLDERS[known].includes(name));
  if (clean.some(([, value]) => typeof value !== "string" || value.length > 300)) return null;
  return { id, to: mobile, message: known, values: Object.fromEntries(clean) as Record<string, string> };
}

const sameAddress = (a: string | undefined, b: string) => {
  try {
    return new URL(a ?? "").href.replace(/\/$/, "") === b.replace(/\/$/, "");
  } catch {
    return false;
  }
};

export function createApp(deps: Deps) {
  const { config, keys, api, store, panels, sendLog, sentKeys, outbox, print = console.log } = deps;
  const background = deps.background ?? ((task) => void task.catch(() => undefined));
  const allowFake = config.isTestLoginOn;
  const app = new Hono();
  const openSettings = (saved: string | null | undefined): Settings => {
    const settings = saved ? parseSettings(decrypt(saved, config.secretKey)) : defaultSettings();
    return allowFake ? settings : withoutFakePanels(settings);
  };

  app.onError((error, c) => {
    // Only the kind of error: messages from libraries may repeat what was sent.
    print(`${c.req.method} ${c.req.path} failed: ${error instanceof SaleorError ? error.message : error.name}`);
    return c.json({ error: error instanceof SaleorError ? "saleor" : "unexpected" }, 500);
  });
  app.use("*", async (c, next) => {
    await next();
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Referrer-Policy", "no-referrer");
  });
  app.use("/api/*", bodyLimit({ maxSize: 256 * 1024 }));
  app.get("/health", (c) => c.json({ status: "ok" }));
  addTestLogin(app, config);
  app.use("/static/*", serveStatic({ root: "public", rewriteRequestPath: (path) => path.replace(/^\/static/, "") }));

  /* ---------- installing ---------- */

  app.get("/api/manifest", (c) => c.json(manifest(config.appUrl)));

  app.post("/api/register", async (c) => {
    if (!sameAddress(c.req.header("saleor-api-url"), config.saleorApiUrl)) {
      print("Installation refused: it did not come from SALEOR_API_URL.");
      return c.json({ error: "unknown_saleor" }, 403);
    }
    const { auth_token: token } = (await c.req.json().catch(() => ({}))) as { auth_token?: unknown };
    if (typeof token !== "string" || !token) return c.json({ error: "no_token" }, 400);
    // Anyone can call this address, so Saleor itself has to say whom the token belongs to.
    const own = await readOwnApp(api, token).catch(() => null);
    if (own?.identifier !== APP_IDENTIFIER) return c.json({ error: "wrong_token" }, 403);
    await store.set({ appId: own.id, token });
    print("Installed.");
    return c.json({ success: true });
  });

  /* ---------- order events from Saleor ---------- */

  const note = async (orderId: string, text: string) => {
    const installation = await store.get();
    if (installation) await addOrderNote(api, installation.token, orderId, text);
  };
  const orderDeps = { panels, log: sendLog, keys: sentKeys, outbox, note };
  const oneEvent = serialize();

  for (const [path, { kind }] of Object.entries(orderWebhooks)) {
    app.post(`/api/webhooks/${path}`, async (c) => {
      const body = await c.req.text();
      if (!(await isSignedBySaleor(keys, body, c.req.header("saleor-signature")))) return c.json({ error: "signature" }, 401);
      const payload = JSON.parse(body) as OrderWebhookBody;
      if (!payload.order) return c.json({});
      const settings = openSettings(payload.recipient?.privateMetafield);
      const fulfillment = { id: payload.fulfillment?.id ?? "", trackingNumber: payload.fulfillment?.trackingNumber ?? "" };
      const event = (kind === "fulfilled" || kind === "trackingUpdated"
        ? { kind, order: payload.order, fulfillment }
        : { kind, order: payload.order }) as OrderEvent;
      // The texts are safe in the outbox before Saleor gets its answer; the panels may take seconds after it.
      const jobs = await oneEvent(() => queueOrderEvent(orderDeps, settings, event));
      const sendAll = async () => {
        for (const { id } of jobs) await sendJob(orderDeps, settings, id).catch((error: Error) => print(`${path}: ${error.name}`));
      };
      background(sendAll());
      return c.json({});
    });
  }

  /** Settings for login requests come from Saleor; kept 30 seconds so that a burst of logins asks once. */
  let cached: { settings: Settings; until: number } | null = null;
  const loadSettings = async ({ token }: Installation) => openSettings((await readOwnApp(api, token))?.privateMetafield);
  const save = async (installation: Installation, settings: Settings) => {
    await saveOwnSettings(api, installation.token, installation.appId, encrypt(JSON.stringify(settings), config.secretKey));
    cached = null;
  };

  /* ---------- login codes, asked for by the Saleor plugin ---------- */

  const now = deps.now ?? Date.now;
  const codes = createLoginCodes({ secretKey: config.secretKey, now });
  const loginSettings = async (installation: Installation) => {
    if (!cached || cached.until < now()) cached = { settings: await loadSettings(installation), until: now() + 30_000 };
    return cached.settings;
  };
  type PluginAnswer = (c: Context, settings: Settings, input: Record<string, unknown>) => Promise<Response>;
  const fromPlugin = (route: LoginRoute, answer: PluginAnswer) => async (c: Context) => {
    const installation = await store.get();
    if (!installation) return c.json({ error: "not_installed" }, 409);
    const body = await c.req.text();
    const settings = await loginSettings(installation);
    const secret = settings.login.sharedSecret;
    const requestMac = pluginSignature(secret, route, body, c.req.header(SIGNATURE_HEADER), now());
    if (!requestMac) return c.json({ error: "signature" }, 401);
    const answered = await (async () => {
      let input: unknown = null;
      try {
        input = JSON.parse(body);
      } catch {
        /* answered below */
      }
      if (typeof input !== "object" || input === null) return c.json({ error: "body" }, 400);
      if (!settings.login.enabled) return c.json({ status: "disabled" });
      return answer(c, settings, input as Record<string, unknown>);
    })();
    const text = await answered.text();
    return new Response(text, {
      status: answered.status,
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
        [SIGNATURE_HEADER]: answerSignature(secret, requestMac, text),
      },
    });
  };

  app.post(
    "/api/login/send",
    fromPlugin("send", async (c, settings, input) => {
      const mobile = normalizeMobile(String(input.mobile ?? ""));
      if (!mobile) return c.json({ status: "invalid_mobile" });
      const asked = codes.request(mobile, String(input.ip ?? "unknown").slice(0, 64), settings.login.limits);
      if (asked.status !== "ok") return c.json(asked);
      const outcome = await sendSms(orderDeps, settings, mobile, "login", { code: asked.code, shop: settings.shopName });
      if (outcome.status !== "sent") {
        codes.forget(mobile);
        return c.json({ status: "failed" });
      }
      return c.json({ status: "sent", resendSeconds: settings.login.limits.resendSeconds });
    }),
  );

  app.post(
    "/api/login/check",
    fromPlugin("check", async (c, settings, input) => {
      const mobile = normalizeMobile(String(input.mobile ?? ""));
      if (!mobile) return c.json({ status: "invalid_mobile" });
      const checked = codes.check(mobile, String(input.code ?? ""), settings.login.limits);
      return c.json(checked.status === "ok" ? { status: "ok", mobile } : checked);
    }),
  );

  /* ---------- pages in the dashboard ---------- */

  app.get("/dashboard/*", (c) => dashboardPage(c, config));
  app.get("/dashboard", (c) => dashboardPage(c, config));

  type StaffAnswer = (c: Context, installation: Installation) => Promise<Response>;
  const forStaff = (answer: StaffAnswer) => async (c: Context) => {
    const installation = await store.get();
    if (!installation) return c.json({ error: "not_installed" }, 409);
    const token = /^Bearer (.+)$/.exec(c.req.header("authorization") ?? "")?.[1] ?? "";
    const check = await checkStaff(keys, token, installation.appId);
    if (check !== "ok") return c.json({ error: check }, check === "signed_out" ? 401 : 403);
    c.header("Cache-Control", "no-store");
    return answer(c, installation);
  };

  app.get(
    "/api/settings",
    forStaff(async (c, installation) => c.json(publicSettings(await loadSettings(installation), { allowFake }))),
  );

  app.put(
    "/api/settings",
    forStaff(async (c, installation) => {
      try {
        const next = applyChanges(await loadSettings(installation), await c.req.json().catch(() => null), { allowFake });
        await save(installation, next);
        return c.json(publicSettings(next, { allowFake }));
      } catch (error) {
        if (error instanceof SettingsError) return c.json({ field: error.field, code: error.code }, 422);
        throw error;
      }
    }),
  );

  app.post(
    "/api/settings/login-secret",
    forStaff(async (c, installation) => {
      const { settings, secret } = renewSharedSecret(await loadSettings(installation));
      await save(installation, settings);
      return c.json({ secret });
    }),
  );

  app.post(
    "/api/settings/check/:panel",
    forStaff(async (c, installation) => {
      const id = c.req.param("panel");
      if (!isPanelId(id) || (catalogEntry(id).isFake && !allowFake)) return c.json({ error: "panel" }, 404);
      const settings = await loadSettings(installation);
      return c.json(await panels[id].check(settings.panels[id].codes));
    }),
  );

  app.post(
    "/api/test-send",
    forStaff(async (c, installation) => {
      const input = (await c.req.json().catch(() => ({}))) as { to?: unknown; message?: unknown };
      const to = normalizeMobile(String(input.to ?? ""));
      if (!to) return c.json({ field: "to", code: "invalid_mobile" }, 422);
      if (!messageIds.includes(input.message as MessageId)) return c.json({ field: "message", code: "invalid" }, 422);
      const settings = await loadSettings(installation);
      const outcome = await sendSms(orderDeps, settings, to, input.message as MessageId, { ...SAMPLE, shop: settings.shopName }, {
        isTest: true,
      });
      return c.json(outcome);
    }),
  );

  app.get(
    "/api/log",
    forStaff(async (c) => {
      const after = Math.max(0, Number(c.req.query("after")) || 0);
      return c.json(await sendLog.list(after, 50));
    }),
  );

  /* ---------- texts that did not go ---------- */

  app.get(
    "/api/unsent",
    forStaff(async (c) => {
      const unsent = (await outbox.list()).filter((job) => job.state === "unsent").reverse();
      return c.json({
        texts: unsent.map(({ id, addedAt, to, message, orderNumber, reason }) => ({
          id,
          at: addedAt,
          to: maskMobile(to),
          message,
          orderNumber,
          reason,
        })),
      });
    }),
  );

  app.post(
    "/api/unsent/:id/send",
    forStaff(async (c, installation) => {
      const outcome = await sendJob(orderDeps, await loadSettings(installation), c.req.param("id") ?? "", "unsent");
      return outcome ? c.json(outcome) : c.json({ error: "gone" }, 409);
    }),
  );

  app.delete(
    "/api/unsent/:id",
    forStaff(async (c) => ((await outbox.remove(c.req.param("id") ?? "", "unsent")) ? c.json({}) : c.json({ error: "gone" }, 409))),
  );

  /* ---------- texts for the shop's other apps ---------- */

  app.post("/api/send", async (c) => {
    const given = /^Bearer (.+)$/.exec(c.req.header("authorization") ?? "")?.[1] ?? "";
    if (!config.sendSecret || !timingSafeEqual(digest(given), digest(config.sendSecret))) return c.json({ error: "secret" }, 401);
    const text = readAppText(await c.req.json().catch(() => null));
    if (!text) return c.json({ error: "body" }, 422);
    const installation = await store.get();
    if (!installation) return c.json({ error: "not_installed" }, 409);
    const settings = await loginSettings(installation);
    const job = await oneEvent(() => queueAppText(orderDeps, settings, text));
    if (job) background(sendJob(orderDeps, settings, job.id).catch((error: Error) => print(`send: ${error.name}`)));
    // Accepted: from here on the text is in this app's own outbox.
    return c.json({ status: job ? "queued" : "skipped" }, 202);
  });

  /** Called once at start, before any request. */
  const resumeTexts = () =>
    resume(orderDeps, async () => {
      const installation = await store.get();
      if (!installation) throw new SaleorError("Not installed");
      return loadSettings(installation);
    });

  return Object.assign(app, { resumeTexts });
}
