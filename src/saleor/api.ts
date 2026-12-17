import type { Fetch } from "../http.ts";

export class SaleorError extends Error {}

export type SaleorApi = <T>(token: string, query: string, variables?: object) => Promise<T>;

export const saleorApi =
  (fetcher: Fetch, url: string): SaleorApi =>
  async (token, query, variables = {}) => {
    const response = await fetcher(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(15_000),
    });
    const answer = (await response.json()) as { data?: unknown; errors?: { message: string }[] };
    if (answer.errors?.length || !answer.data) throw new SaleorError(answer.errors?.[0]?.message ?? "No answer");
    return answer.data as never;
  };

export const SETTINGS_KEY = "iran-sms-settings";

export async function readOwnApp(api: SaleorApi, token: string) {
  const { app } = await api<{ app: { id: string; identifier: string; privateMetafield: string | null } | null }>(
    token,
    `query($key: String!) { app { id identifier privateMetafield(key: $key) } }`,
    { key: SETTINGS_KEY },
  );
  return app;
}

export async function saveOwnSettings(api: SaleorApi, token: string, appId: string, value: string) {
  const { updatePrivateMetadata: result } = await api<{ updatePrivateMetadata: { errors: { message: string }[] } }>(
    token,
    `mutation($id: ID!, $input: [MetadataInput!]!) {
      updatePrivateMetadata(id: $id, input: $input) { errors { message } }
    }`,
    { id: appId, input: [{ key: SETTINGS_KEY, value }] },
  );
  if (result.errors[0]) throw new SaleorError(result.errors[0].message);
}

/** A line in the order's history, written as this app. */
export async function addOrderNote(api: SaleorApi, token: string, orderId: string, message: string) {
  const { orderNoteAdd: result } = await api<{ orderNoteAdd: { errors: { message: string }[] } }>(
    token,
    `mutation($order: ID!, $message: String!) { orderNoteAdd(order: $order, input: { message: $message }) { errors { message } } }`,
    { order: orderId, message },
  );
  if (result.errors[0]) throw new SaleorError(result.errors[0].message);
}
