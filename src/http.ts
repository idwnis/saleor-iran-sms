export type Fetch = typeof fetch;
/** A panel that has not answered in 8 seconds is taken as down, so the backup panel still has time. */
const TIMEOUT_MS = 8_000;

export interface CallOptions {
  headers?: Record<string, string>;
  timeout?: number;
}
export type Answer = Record<string, unknown> | null;

async function send(fetcher: Fetch, url: string, init: RequestInit, { headers, timeout = TIMEOUT_MS }: CallOptions) {
  try {
    const response = await fetcher(url, {
      ...init,
      headers: { ...(init.headers as Record<string, string>), ...headers },
      signal: AbortSignal.timeout(timeout),
      redirect: "error",
    });
    return response.status >= 500 ? null : await response.text();
  } catch {
    return null;
  }
}

function parse(text: string | null): unknown {
  try {
    return JSON.parse(text ?? "null");
  } catch {
    return null;
  }
}
export const asObject = (value: unknown) =>
  (typeof value === "object" && value !== null && !Array.isArray(value) ? value : {}) as Record<string, unknown>;
const orNull = (value: unknown): Answer => (typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null);

/** Sends JSON and returns the JSON answer, or null when there was no usable answer. */
export const postJson = async (fetcher: Fetch, url: string, body: unknown, options: CallOptions = {}): Promise<Answer> =>
  orNull(
    parse(
      await send(
        fetcher,
        url,
        { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify(body) },
        options,
      ),
    ),
  );

/** Sends a form and returns the JSON answer, which some gateways reduce to a single number. */
export const postForm = async (
  fetcher: Fetch,
  url: string,
  fields: Record<string, string>,
  options: CallOptions = {},
): Promise<unknown> =>
  parse(
    await send(
      fetcher,
      url,
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
        body: new URLSearchParams(fields).toString(),
      },
      options,
    ),
  );

export const getJson = async (fetcher: Fetch, url: string, options: CallOptions = {}): Promise<Answer> =>
  orNull(parse(await send(fetcher, url, { method: "GET", headers: { Accept: "application/json" } }, options)));

