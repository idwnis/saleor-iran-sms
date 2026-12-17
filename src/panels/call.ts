/** One request to a panel. Never puts the address in a reason: some panels carry the key in it. */
import type { Fetch } from "../http.ts";

const TIMEOUT_MS = 8_000;

export interface Reply {
  status: number;
  body: Record<string, unknown>;
}

export async function call(fetcher: Fetch, url: string, init: RequestInit): Promise<Reply | null> {
  try {
    const response = await fetcher(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS), redirect: "error" });
    const text = await response.text();
    let body: unknown = null;
    try {
      body = JSON.parse(text);
    } catch {
      /* not JSON */
    }
    return { status: response.status, body: typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {} };
  } catch {
    return null;
  }
}

export const form = (fields: Record<string, string>): RequestInit => ({
  method: "POST",
  headers: { "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8", Accept: "application/json" },
  body: new URLSearchParams(fields).toString(),
});

export const json = (body: unknown, headers: Record<string, string> = {}): RequestInit => ({
  method: "POST",
  headers: { "Content-Type": "application/json", Accept: "application/json", ...headers },
  body: JSON.stringify(body),
});

export const noAnswer = { status: "failed", reason: "پنل پاسخ نداد (no answer)" } as const;

/** The field read case-blind, because some panels answer IsSuccess and others isSuccess. */
export function field(object: unknown, name: string): unknown {
  if (typeof object !== "object" || object === null) return undefined;
  const key = Object.keys(object).find((k) => k.toLowerCase() === name.toLowerCase());
  return key === undefined ? undefined : (object as Record<string, unknown>)[key];
}

/** "+98912…" for panels that want the international form. */
export const international = (mobile: string) => `+98${mobile.slice(1)}`;

export const reasonOf = (code: unknown, message: unknown) =>
  [code, message].filter((part) => part !== undefined && part !== null && part !== "").join(" ").slice(0, 200) || "خطای نامشخص";
