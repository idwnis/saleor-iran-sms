/**
 * Order texts on their way, and those that did not go. Kept encrypted in DATA_DIR, because a job holds the whole
 * mobile number. A text is written here before Saleor gets its answer, so a restart loses nothing; one that was
 * already with a panel when the app stopped may have arrived, so only a person may send it again.
 */
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { decrypt, encrypt } from "./crypto.ts";
import { serialize } from "./log.ts";
import type { MessageId } from "./settings.ts";

export interface Job {
  id: string;
  /** Marks the event as handled; claimed again at start, in case the app stopped in between. */
  keys: string[];
  addedAt: string;
  to: string;
  message: MessageId;
  values: Record<string, string>;
  orderId: string;
  orderNumber: string;
  state: "waiting" | "sending" | "unsent";
  reason: string;
}

export interface Outbox {
  /** Jobs whose id is already here are left as they are. */
  add(jobs: Job[]): Promise<void>;
  list(): Promise<Job[]>;
  /** Moves a job from one state to the next; null when another call was first. */
  move(id: string, from: Job["state"], to: Job["state"], reason?: string): Promise<Job | null>;
  /** Forgets a job in this state; false when it is not there. */
  remove(id: string, state: Job["state"]): Promise<boolean>;
}

const KEEP_UNSENT_MS = 30 * 24 * 60 * 60_000;
const KEEP_UNSENT = 500;

export function fileOutbox(directory: string, secret: string, now = Date.now): Outbox {
  const path = join(directory, "outbox");
  const serial = serialize();
  let jobs: Job[] | null = null;
  const load = async () => {
    if (jobs) return jobs;
    try {
      return (jobs = JSON.parse(decrypt(await readFile(path, "utf8"), secret)) as Job[]);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      return (jobs = []);
    }
  };
  const save = async (next: Job[]) => {
    const unsent = next.filter((job) => job.state === "unsent" && now() - Date.parse(job.addedAt) < KEEP_UNSENT_MS);
    const kept = new Set(unsent.slice(-KEEP_UNSENT));
    const all = next.filter((job) => job.state !== "unsent" || kept.has(job));
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await writeFile(`${path}.new`, encrypt(JSON.stringify(all), secret), { mode: 0o600 });
    await rename(`${path}.new`, path);
    jobs = all;
  };
  return {
    add: (added) =>
      serial(async () => {
        const all = await load();
        const fresh = added.filter((job) => !all.some(({ id }) => id === job.id));
        if (fresh.length) await save([...all, ...fresh]);
      }),
    list: () => serial(async () => [...(await load())]),
    move: (id, from, to, reason = "") =>
      serial(async () => {
        const all = await load();
        const job = all.find((one) => one.id === id && one.state === from);
        if (!job) return null;
        const moved = { ...job, state: to, reason };
        await save(all.map((one) => (one === job ? moved : one)));
        return moved;
      }),
    remove: (id, state) =>
      serial(async () => {
        const all = await load();
        const rest = all.filter((one) => one.id !== id || one.state !== state);
        if (rest.length === all.length) return false;
        await save(rest);
        return true;
      }),
  };
}
