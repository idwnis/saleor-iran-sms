import type { Fetch } from "../http.ts";

/** One thing the panel gave the shop: a key, a username, a sender line. */
export interface CodeRule {
  test: (value: string) => boolean;
  /** Keys and passwords are never shown again, not even their end. */
  isSecret?: boolean;
  /** Filled in when the owner leaves it empty. */
  defaultValue?: string;
}

export type PanelCodes = Record<string, string>;

export interface SendRequest {
  /** 09xxxxxxxxx */
  to: string;
  /** The panel's id or name of the approved pattern. */
  pattern: string;
  /** Placeholder name without braces → value. */
  values: Record<string, string>;
  /** Placeholder names in the order they appear in the text, for panels that number their variables. */
  order: string[];
}

export type SendResult =
  | { status: "sent"; messageId: string }
  /** The panel refused this number: another panel would refuse it too. */
  | { status: "rejected"; reason: string }
  /** Network, key, credit, pattern or server: the backup panel may do better. */
  | { status: "failed"; reason: string };

export type CheckResult = { ok: true; credit?: string } | { ok: false; reason: string };

export interface Panel {
  send(codes: PanelCodes, request: SendRequest): Promise<SendResult>;
  check(codes: PanelCodes): Promise<CheckResult>;
}

export type MakePanel = (fetcher: Fetch) => Panel;
