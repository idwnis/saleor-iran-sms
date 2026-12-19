import { randomBytes } from "node:crypto";
import { latinDigits } from "./digits.ts";
import { placeholdersIn } from "./messages.ts";
import { normalizeMobile } from "./mobile.ts";
import { catalogEntry, isPanelId, type PanelId, panelIds } from "./panels/index.ts";
import type { PanelCodes } from "./panels/types.ts";

export const messageIds = ["placedPaid", "placed", "paid", "sent", "tracking", "cancelled", "staffNewOrder", "restock", "priceDrop", "answer", "returnUpdate", "cartReminder", "partnerUpdate", "deliveryCode", "reservation", "tradeIn", "login"] as const;
export type MessageId = (typeof messageIds)[number];
/** Sent for the shop's other apps, through /api/send. */
export const appMessageIds = ["restock", "priceDrop", "answer", "returnUpdate", "cartReminder", "partnerUpdate", "deliveryCode", "reservation", "tradeIn"] as const satisfies MessageId[];

export interface MessageSettings {
  enabled: boolean;
  text: string;
  /** The approved pattern at each panel: an id, a code or a name. */
  patterns: Partial<Record<PanelId, string>>;
}

export interface LoginLimits {
  codeSeconds: number;
  maxTries: number;
  resendSeconds: number;
  perHour: number;
  perDay: number;
  perIpHour: number;
  /** Login texts the whole shop may send in an hour: a ceiling on what an attack can cost. */
  perShopHour: number;
}

export interface Settings {
  shopName: string;
  mainPanel: PanelId | null;
  backupPanel: PanelId | null;
  panels: Record<PanelId, { codes: PanelCodes }>;
  messages: Record<MessageId, MessageSettings>;
  staff: { name: string; mobile: string }[];
  login: { enabled: boolean; sharedSecret: string; limits: LoginLimits };
}

export class SettingsError extends Error {
  field: string;
  code: string;
  constructor(field: string, code: string) {
    super(`${field}: ${code}`);
    this.field = field;
    this.code = code;
  }
}

const ORDER_PLACEHOLDERS = ["order", "amount", "name", "tracking", "shop"];
/** What each text may contain. */
export const PLACEHOLDERS: Record<MessageId, string[]> = {
  placedPaid: ORDER_PLACEHOLDERS,
  placed: ORDER_PLACEHOLDERS,
  paid: ORDER_PLACEHOLDERS,
  sent: ORDER_PLACEHOLDERS,
  tracking: ORDER_PLACEHOLDERS,
  cancelled: ORDER_PLACEHOLDERS,
  staffNewOrder: ORDER_PLACEHOLDERS,
  restock: ["product", "link", "shop"],
  priceDrop: ["product", "amount", "link", "shop"],
  answer: ["product", "link", "shop"],
  returnUpdate: ["order", "status", "shop"],
  cartReminder: ["name", "link", "stop", "shop"],
  partnerUpdate: ["name", "status", "link", "shop"],
  deliveryCode: ["order", "code", "shop"],
  reservation: ["product", "status", "shop"],
  tradeIn: ["product", "status", "shop"],
  login: ["code", "shop"],
};

const DEFAULT_TEXTS: Record<MessageId, string> = {
  placedPaid: "{name} عزیز، سفارش {order} به مبلغ {amount} تومان ثبت و پرداخت شد. {shop}",
  placed: "{name} عزیز، سفارش {order} به مبلغ {amount} تومان ثبت شد. {shop}",
  paid: "{name} عزیز، پرداخت سفارش {order} به مبلغ {amount} تومان انجام شد. {shop}",
  sent: "{name} عزیز، سفارش {order} ارسال شد. کد رهگیری پست: {tracking} {shop}",
  tracking: "کد رهگیری پستی سفارش {order}: {tracking} {shop}",
  cancelled: "{name} عزیز، سفارش {order} لغو شد. {shop}",
  staffNewOrder: "سفارش تازه {order} به مبلغ {amount} تومان ثبت شد.",
  restock: "{product} موجود شد: {link} {shop}",
  priceDrop: "قیمت {product} کم شد و {amount} تومان است: {link} {shop}",
  answer: "پرسش شما درباره {product} پاسخ داده شد: {link} {shop}",
  returnUpdate: "مرجوعی سفارش {order}: {status} {shop}",
  cartReminder: "{name} عزیز، خرید شما نیمه‌تمام مانده است: {link} لغو یادآوری: {stop} {shop}",
  partnerUpdate: "{name} عزیز، حساب همکاری شما: {status} {link} {shop}",
  deliveryCode: "سفارش {order} در راه است. کد تحویل: {code} این کد را فقط هنگام گرفتن کالا به پیک بگویید. {shop}",
  reservation: "رزرو {product}: {status} {shop}",
  tradeIn: "تعویض {product}: {status} {shop}",
  login: "کد ورود شما به {shop}: {code}",
};

export const LIMIT_RANGES: Record<keyof LoginLimits, [number, number]> = {
  codeSeconds: [60, 900],
  maxTries: [1, 10],
  resendSeconds: [30, 600],
  perHour: [1, 20],
  perDay: [1, 50],
  perIpHour: [1, 200],
  perShopHour: [10, 5000],
};

const forEach = <K extends string, T>(keys: readonly K[], make: (key: K) => T) =>
  Object.fromEntries(keys.map((key) => [key, make(key)])) as Record<K, T>;

const defaultCodes = (id: PanelId) =>
  Object.fromEntries(
    Object.entries(catalogEntry(id).codes).flatMap(([key, { defaultValue }]) => (defaultValue ? [[key, defaultValue]] : [])),
  );

export const defaultSettings = (): Settings => ({
  shopName: "",
  mainPanel: null,
  backupPanel: null,
  panels: forEach(panelIds, (id) => ({ codes: defaultCodes(id) })),
  messages: forEach(messageIds, (id) => ({ enabled: id !== "login", text: DEFAULT_TEXTS[id], patterns: {} })),
  staff: [],
  login: { enabled: false, sharedSecret: "", limits: { codeSeconds: 120, maxTries: 5, resendSeconds: 60, perHour: 5, perDay: 10, perIpHour: 20, perShopHour: 100 } },
});

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const missingCodes = (id: PanelId, codes: PanelCodes) => Object.keys(catalogEntry(id).codes).filter((key) => !codes[key]);

function cleanCodes(id: PanelId, saved: PanelCodes, input: unknown): PanelCodes {
  const next = { ...saved };
  if (!isObject(input)) return next;
  for (const [key, { test, isSecret }] of Object.entries(catalogEntry(id).codes)) {
    const value = input[key];
    // Empty means "keep the saved one": the page never receives a secret back.
    if (typeof value !== "string" || !value.trim()) continue;
    const clean = isSecret ? value.trim() : latinDigits(value).trim();
    if (!test(clean)) throw new SettingsError(`panels.${id}.${key}`, "invalid_code");
    next[key] = clean;
  }
  return next;
}

function cleanMessage(id: MessageId, saved: MessageSettings, input: unknown): MessageSettings {
  if (!isObject(input)) return saved;
  const next = { ...saved, patterns: { ...saved.patterns } };
  if (typeof input.enabled === "boolean") next.enabled = input.enabled;
  if (typeof input.text === "string") {
    const text = input.text.trim().slice(0, 500);
    if (!text) throw new SettingsError(`messages.${id}.text`, "required");
    if (placeholdersIn(text).some((name) => !PLACEHOLDERS[id].includes(name))) {
      throw new SettingsError(`messages.${id}.text`, "unknown_placeholder");
    }
    if (id === "login" && !placeholdersIn(text).includes("code")) throw new SettingsError(`messages.${id}.text`, "needs_code");
    next.text = text;
  }
  if (isObject(input.patterns)) {
    for (const [panel, value] of Object.entries(input.patterns)) {
      if (!isPanelId(panel) || typeof value !== "string") continue;
      const clean = latinDigits(value).trim().slice(0, 100);
      if (clean) next.patterns[panel] = clean;
      else delete next.patterns[panel];
    }
  }
  return next;
}

function cleanStaff(input: unknown, saved: Settings["staff"]) {
  if (!Array.isArray(input)) return saved;
  return input.slice(0, 20).map((person, index) => {
    const name = isObject(person) && typeof person.name === "string" ? person.name.trim().slice(0, 60) : "";
    const mobile = normalizeMobile(isObject(person) ? String(person.mobile ?? "") : "");
    if (!mobile) throw new SettingsError(`staff.${index}.mobile`, "invalid_mobile");
    return { name, mobile };
  });
}

function cleanLimits(saved: LoginLimits, input: unknown): LoginLimits {
  const next = { ...saved };
  if (!isObject(input)) return next;
  for (const key of Object.keys(LIMIT_RANGES) as (keyof LoginLimits)[]) {
    if (input[key] === undefined) continue;
    const value = Number(latinDigits(String(input[key])));
    const [low, high] = LIMIT_RANGES[key];
    if (!Number.isInteger(value) || value < low || value > high) throw new SettingsError(`login.limits.${key}`, "out_of_range");
    next[key] = value;
  }
  return next;
}

function cleanPanelChoice(field: string, value: unknown, saved: PanelId | null, allowFake: boolean): PanelId | null {
  if (value === undefined) return saved;
  if (value === null || value === "") return null;
  if (!isPanelId(value) || (catalogEntry(value).isFake && !allowFake)) throw new SettingsError(field, "invalid");
  return value;
}

/** Checks what the settings page sent and merges it into the saved settings. */
export function applyChanges(current: Settings, input: unknown, { allowFake = false } = {}): Settings {
  if (!isObject(input)) throw new SettingsError("settings", "invalid");
  const panels = isObject(input.panels) ? input.panels : {};
  const messages = isObject(input.messages) ? input.messages : {};
  const login = isObject(input.login) ? input.login : {};
  const next: Settings = {
    shopName: typeof input.shopName === "string" ? input.shopName.trim().slice(0, 40) : current.shopName,
    mainPanel: cleanPanelChoice("mainPanel", input.mainPanel, current.mainPanel, allowFake),
    backupPanel: cleanPanelChoice("backupPanel", input.backupPanel, current.backupPanel, allowFake),
    panels: forEach(panelIds, (id) => ({
      codes: cleanCodes(id, current.panels[id].codes, isObject(panels[id]) ? panels[id].codes : undefined),
    })),
    messages: forEach(messageIds, (id) => cleanMessage(id, current.messages[id], messages[id])),
    staff: cleanStaff(input.staff, current.staff),
    login: {
      enabled: typeof login.enabled === "boolean" ? login.enabled : current.login.enabled,
      sharedSecret: current.login.sharedSecret,
      limits: cleanLimits(current.login.limits, login.limits),
    },
  };
  for (const panel of [next.mainPanel, next.backupPanel]) {
    const [missing] = panel ? missingCodes(panel, next.panels[panel].codes) : [];
    if (missing) throw new SettingsError(`panels.${panel}.${missing}`, "required");
  }
  if (next.backupPanel && next.backupPanel === next.mainPanel) throw new SettingsError("backupPanel", "same_panel");
  if (next.login.enabled && !next.login.sharedSecret) throw new SettingsError("login.sharedSecret", "required");
  if (next.login.limits.resendSeconds > next.login.limits.codeSeconds) {
    throw new SettingsError("login.limits.resendSeconds", "longer_than_code");
  }
  return next;
}

/** Outside test mode a fake panel saved earlier counts as no panel: it would only pretend to send. */
export function withoutFakePanels(settings: Settings): Settings {
  const real = (id: PanelId | null) => (id && catalogEntry(id).isFake ? null : id);
  return { ...settings, mainPanel: real(settings.mainPanel), backupPanel: real(settings.backupPanel) };
}

/** A new secret for the login plugin. It is shown to the owner once, then only kept here. */
export function renewSharedSecret(settings: Settings) {
  const secret = randomBytes(32).toString("base64url");
  return { settings: { ...settings, login: { ...settings.login, sharedSecret: secret } }, secret };
}

/** Reads saved settings; anything missing falls back to the defaults. */
export function parseSettings(text: string): Settings {
  const saved = JSON.parse(text) as Partial<Settings>;
  const defaults = defaultSettings();
  return {
    shopName: saved.shopName ?? defaults.shopName,
    mainPanel: saved.mainPanel ?? null,
    backupPanel: saved.backupPanel ?? null,
    panels: forEach(panelIds, (id) => ({ codes: { ...defaults.panels[id].codes, ...saved.panels?.[id]?.codes } })),
    messages: forEach(messageIds, (id) => ({ ...defaults.messages[id], ...saved.messages?.[id] })),
    staff: saved.staff ?? [],
    login: {
      enabled: saved.login?.enabled ?? false,
      sharedSecret: saved.login?.sharedSecret ?? "",
      limits: { ...defaults.login.limits, ...saved.login?.limits },
    },
  };
}

/** What the settings page may see: secrets only as "saved", never the shared secret. */
export function publicSettings(settings: Settings, { allowFake = false } = {}) {
  const shownPanels = panelIds.filter((id) => allowFake || !catalogEntry(id).isFake);
  return {
    shopName: settings.shopName,
    mainPanel: settings.mainPanel,
    backupPanel: settings.backupPanel,
    panels: shownPanels.map((id) => ({
      id,
      name: catalogEntry(id).name,
      patternHint: catalogEntry(id).patternHint,
      codes: Object.entries(catalogEntry(id).codes).map(([key, { isSecret = false }]) => {
        const value = settings.panels[id].codes[key] ?? "";
        return { key, isSecret, isSaved: value !== "", ...(!isSecret && { value }) };
      }),
    })),
    messages: settings.messages,
    placeholders: PLACEHOLDERS,
    staff: settings.staff,
    login: { enabled: settings.login.enabled, limits: settings.login.limits, hasSecret: settings.login.sharedSecret !== "" },
    limitRanges: LIMIT_RANGES,
  };
}
