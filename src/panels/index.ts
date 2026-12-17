import type { Fetch } from "../http.ts";
import { fake } from "./fake.ts";
import { ghasedak } from "./ghasedak.ts";
import { ippanel } from "./ippanel.ts";
import { kavenegar } from "./kavenegar.ts";
import { maxsms } from "./maxsms.ts";
import { melipayamak } from "./melipayamak.ts";
import { smsir } from "./smsir.ts";
import type { CodeRule, Panel } from "./types.ts";

const matches = (pattern: RegExp, more: Omit<CodeRule, "test"> = {}): CodeRule => ({ test: (value) => pattern.test(value), ...more });
const apiKey = matches(/^[\w.~+/=-]{8,400}$/, { isSecret: true });

export interface CatalogEntry {
  name: string;
  codes: Record<string, CodeRule>;
  /** What the owner enters as "pattern" for this panel. */
  patternHint: string;
  /** Only for the local demo and tests. */
  isFake?: boolean;
}

/** The order is the order on the settings page. */
export const panelCatalog = {
  melipayamak: {
    name: "ملی پیامک",
    codes: { username: matches(/^\S{2,100}$/), password: matches(/^.{1,200}$/, { isSecret: true }) },
    patternHint: "bodyId",
  },
  smsir: { name: "sms.ir", codes: { apiKey }, patternHint: "templateId" },
  kavenegar: { name: "کاوه‌نگار", codes: { apiKey }, patternHint: "template" },
  ippanel: { name: "فراز اس‌ام‌اس / IPPanel", codes: { apiKey, sender: matches(/^\+?\d{4,20}$/) }, patternHint: "code" },
  ghasedak: { name: "قاصدک", codes: { apiKey }, patternHint: "templateName" },
  maxsms: {
    name: "مکث اس‌ام‌اس (MaxSMS)",
    codes: { apiKey, sender: matches(/^\d{4,20}$/, { defaultValue: "10001" }) },
    patternHint: "pattern",
  },
  fake: { name: "پنل آزمایشی (fake)", codes: {}, patternHint: "—", isFake: true },
} satisfies Record<string, CatalogEntry>;

export type PanelId = keyof typeof panelCatalog;
export const panelIds = Object.keys(panelCatalog) as PanelId[];
export const isPanelId = (id: unknown): id is PanelId => panelIds.includes(id as PanelId);
export const catalogEntry = (id: PanelId): CatalogEntry => panelCatalog[id];

export function createPanels(fetcher: Fetch): Record<PanelId, Panel> {
  return { melipayamak: melipayamak(fetcher), smsir: smsir(fetcher), kavenegar: kavenegar(fetcher),
    ippanel: ippanel(fetcher),
    ghasedak: ghasedak(fetcher),
    maxsms: maxsms(fetcher),
    fake: fake(),
  };
}
