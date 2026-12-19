/** A whole app with a pretend Saleor: signed webhooks, staff tokens, saved settings and order notes. */
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLocalJWKSet, exportJWK, FlattenedSign, generateKeyPair, SignJWT } from "jose";
import { createApp } from "../src/app.ts";
import { encrypt } from "../src/crypto.ts";
import { fileKeys, fileLog } from "../src/log.ts";
import { fileOutbox } from "../src/outbox.ts";
import { APP_IDENTIFIER } from "../src/manifest.ts";
import { createPanels } from "../src/panels/index.ts";
import type { SaleorApi } from "../src/saleor/api.ts";
import type { Installation } from "../src/saleor/installation.ts";
import type { Settings } from "../src/settings.ts";

export const SECRET = "s".repeat(32);
export const API = "https://api.shop.ir/graphql/";
export const saleor = await generateKeyPair("RS256", { extractable: true });
export const stranger = await generateKeyPair("RS256", { extractable: true });
const keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(saleor.publicKey)), alg: "RS256", use: "sig" }] });

/** Signs like Saleor: detached, with the payload itself not encoded. */
export async function sign(body: string, key = saleor.privateKey) {
  const jws = await new FlattenedSign(new TextEncoder().encode(body))
    .setProtectedHeader({ alg: "RS256", b64: false, crit: ["b64"] })
    .sign(key);
  return `${jws.protected}..${jws.signature}`;
}

export const staffToken = (claims: object = {}, key = saleor.privateKey, expires = "5m") =>
  new SignJWT({ app: "app-1", type: "thirdparty", user_permissions: ["MANAGE_ORDERS"], ...claims })
    .setProtectedHeader({ alg: "RS256" })
    .setExpirationTime(expires)
    .sign(key);

export const sealed = (settings: Settings) => encrypt(JSON.stringify(settings), SECRET);

export async function setUp({
  installation = { appId: "app-1", token: "app-token" } as Installation | null,
  isTestLoginOn = true,
  sendSecret = "",
  now,
}: { installation?: Installation | null; isTestLoginOn?: boolean; sendSecret?: string; now?: () => number } = {}) {
  let installed = installation;
  let saved: string | null = null;
  const notes: { order: string; message: string }[] = [];
  const printed: string[] = [];
  const api = (async (token: string, query: string, variables: any) => {
    if (query.includes("updatePrivateMetadata")) {
      saved = variables.input[0].value;
      return { updatePrivateMetadata: { errors: [] } };
    }
    if (query.includes("orderNoteAdd")) {
      notes.push({ order: variables.order, message: variables.message });
      return { orderNoteAdd: { errors: [] } };
    }
    if (token !== "app-token") throw new Error("Saleor does not know this token");
    return { app: { id: "app-1", identifier: APP_IDENTIFIER, privateMetafield: saved } };
  }) as SaleorApi;
  const directory = await mkdtemp(join(tmpdir(), "sms-app-"));
  const work: Promise<unknown>[] = [];
  const sendLog = fileLog(directory);
  const app = createApp({
    config: {
      port: 0,
      appUrl: "https://sms.shop.ir",
      saleorApiUrl: API,
      dashboardOrigin: "https://admin.shop.ir",
      secretKey: SECRET,
      dataDir: directory,
      isTestLoginOn,
      sendSecret,
    },
    keys,
    api,
    store: { get: async () => installed, set: async (next) => void (installed = next) },
    panels: createPanels(fetch),
    sendLog,
    sentKeys: fileKeys(directory),
    outbox: fileOutbox(directory, SECRET),
    print: (line) => printed.push(line),
    background: (task) => void work.push(task),
    ...(now && { now }),
  });
  const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
    app.request(path, { method, headers, ...(body !== undefined && { body: typeof body === "string" ? body : JSON.stringify(body) }) });
  const asStaff = async (method: string, path: string, body?: unknown) =>
    send(method, path, body, { authorization: `Bearer ${await staffToken()}` });
  return {
    send,
    asStaff,
    notes,
    printed,
    sendLog,
    installed: () => installed,
    saved: () => saved,
    setSaved: (value: string) => void (saved = value),
    /** Waits for the texts that webhooks send after answering Saleor. */
    settle: async () => {
      while (work.length) await work.shift();
    },
  };
}
