/** The send log and the list of texts already sent, as files in DATA_DIR only the app can read. */
import { appendFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { PanelId } from "./panels/index.ts";
import type { MessageId } from "./settings.ts";

export interface LogEntry {
  at: string;
  /** Masked: 0912***4567 */
  to: string;
  message: MessageId | "test";
  panel: PanelId | null;
  result: "sent" | "rejected" | "failed" | "skipped";
  detail: string;
  orderNumber?: string;
}

export interface SendLog {
  add(entry: LogEntry): Promise<void>;
  /** Newest first. `next` is where the following page starts, or null. */
  list(after: number, count: number): Promise<{ entries: LogEntry[]; next: number | null }>;
}

/** A run of 4–6 digits on its own could be a login code. */
const LOOKS_LIKE_CODE = /(?<!\d)\d{4,6}(?!\d)/;

/** Writes one task at a time, so that two webhooks never interleave a rewrite. */
export const serialize = () => {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(task: () => Promise<T>) => {
    const run = tail.then(task, task);
    tail = run.catch(() => undefined);
    return run;
  };
};

async function readLines(path: string) {
  try {
    return (await readFile(path, "utf8")).split("\n").filter(Boolean);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

async function replace(path: string, lines: string[]) {
  await writeFile(`${path}.new`, lines.map((line) => `${line}\n`).join(""), { mode: 0o600 });
  await rename(`${path}.new`, path);
}

export function fileLog(directory: string, keep = 5000): SendLog {
  const path = join(directory, "sms-log.jsonl");
  const serial = serialize();
  let count: number | null = null;
  return {
    add: (entry) =>
      serial(async () => {
        if (entry.message === "login" && LOOKS_LIKE_CODE.test(entry.detail)) throw new Error("A login entry may not carry digits.");
        await mkdir(directory, { recursive: true, mode: 0o700 });
        count ??= (await readLines(path)).length;
        await appendFile(path, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
        count += 1;
        // Trimmed now and then rather than at every send.
        if (count > keep * 1.1 || (keep < 100 && count > keep)) {
          const lines = (await readLines(path)).slice(-keep);
          await replace(path, lines);
          count = lines.length;
        }
      }),
    list: (after, size) =>
      serial(async () => {
        const all = (await readLines(path)).slice(-keep).reverse();
        const entries = all.slice(after, after + size).map((line) => JSON.parse(line) as LogEntry);
        return { entries, next: after + size < all.length ? after + size : null };
      }),
  };
}

export interface SentKeys {
  /** True the first time a key is claimed, false ever after. */
  claim(key: string): Promise<boolean>;
  has(key: string): Promise<boolean>;
}

export function fileKeys(directory: string, keep = 20000): SentKeys {
  const path = join(directory, "sent-keys.txt");
  const serial = serialize();
  let keys: string[] | null = null;
  const load = async () => (keys ??= await readLines(path));
  return {
    claim: (key) =>
      serial(async () => {
        const known = await load();
        if (known.includes(key)) return false;
        await mkdir(directory, { recursive: true, mode: 0o700 });
        known.push(key);
        if (known.length > keep) {
          known.splice(0, known.length - keep);
          await replace(path, known);
        } else {
          await appendFile(path, `${key}\n`, { mode: 0o600 });
        }
        return true;
      }),
    has: (key) => serial(async () => (await load()).includes(key)),
  };
}
