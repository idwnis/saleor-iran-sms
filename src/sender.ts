import type { SendLog } from "./log.ts";
import { placeholdersIn } from "./messages.ts";
import { maskMobile } from "./mobile.ts";
import { catalogEntry, type PanelId } from "./panels/index.ts";
import type { Panel, SendResult } from "./panels/types.ts";
import type { MessageId, Settings } from "./settings.ts";

export interface SenderDeps {
  panels: Record<PanelId, Panel>;
  log: SendLog;
}

/** A login entry keeps only the panel's reason, with anything that could be the code taken out. */
const withoutCode = (result: Outcome, code: string) =>
  result.status === "sent" ? "" : (code ? result.reason.replaceAll(code, "•••") : result.reason).replace(/(?<!\d)\d{4,6}(?!\d)/g, "•••");

export type Outcome = SendResult | { status: "skipped"; reason: string };

/**
 * Sends one text by pattern: the main panel first, the backup panel only when the main one failed for a reason
 * other than the number. Every try is logged. Login texts are logged without anything from the panel's answer.
 */
export async function sendSms(
  { panels, log }: SenderDeps,
  settings: Settings,
  to: string,
  message: MessageId,
  values: Record<string, string>,
  { orderNumber, isTest = false }: { orderNumber?: string; isTest?: boolean } = {},
): Promise<Outcome> {
  const text = settings.messages[message].text;
  const order = placeholdersIn(text);
  const used = Object.fromEntries(order.filter((name) => name in values).map((name) => [name, values[name]!]));
  const write = (panel: PanelId | null, result: Outcome) =>
    log.add({
      at: new Date().toISOString(),
      to: maskMobile(to),
      message: isTest ? "test" : message,
      panel,
      result: result.status,
      detail: message === "login" ? withoutCode(result, values.code ?? "") : result.status === "sent" ? `id ${result.messageId}` : result.reason,
      ...(orderNumber && { orderNumber }),
    });

  const chosen = [settings.mainPanel, settings.backupPanel].filter((id): id is PanelId => id !== null);
  if (!chosen.length) {
    const skipped = { status: "skipped", reason: "پنلی انتخاب نشده است (no panel chosen)" } as const;
    await write(null, skipped);
    return skipped;
  }
  let last: Outcome = { status: "failed", reason: "" };
  for (const id of chosen) {
    const pattern = catalogEntry(id).isFake ? "fake" : settings.messages[message].patterns[id];
    last = pattern
      ? await panels[id].send(settings.panels[id].codes, { to, pattern, values: used, order })
      : { status: "failed", reason: `الگوی این پیام برای این پنل وارد نشده است (no pattern for ${id})` };
    await write(id, last);
    if (last.status !== "failed") break;
  }
  return last;
}
