import assert from "node:assert/strict";
import { mkdtemp, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileKeys, fileLog, type LogEntry } from "../src/log.ts";

const folder = () => mkdtemp(join(tmpdir(), "sms-log-"));
const entry = (n: number, more: Partial<LogEntry> = {}): LogEntry => ({
  at: new Date(Date.UTC(2026, 11, 17, 0, 0, n)).toISOString(),
  to: "0912***4567",
  message: "paid",
  panel: "smsir",
  result: "sent",
  detail: `id ${n}`,
  ...more,
});

test("the log lists the newest entries first, a page at a time", async () => {
  const log = fileLog(await folder());
  for (let n = 1; n <= 5; n++) await log.add(entry(n));
  const first = await log.list(0, 2);
  assert.deepEqual(first.entries.map((e) => e.detail), ["id 5", "id 4"]);
  assert.equal(first.next, 2);
  const last = await log.list(4, 2);
  assert.deepEqual(last.entries.map((e) => e.detail), ["id 1"]);
  assert.equal(last.next, null);
});

test("the log keeps only the newest entries, also after reopening", async () => {
  const directory = await folder();
  const log = fileLog(directory, 3);
  for (let n = 1; n <= 5; n++) await log.add(entry(n));
  const reopened = fileLog(directory, 3);
  assert.deepEqual((await reopened.list(0, 10)).entries.map((e) => e.detail), ["id 5", "id 4", "id 3"]);
});

test("the log file can be read only by its owner", async () => {
  const directory = await folder();
  await fileLog(directory).add(entry(1));
  assert.equal((await stat(join(directory, "sms-log.jsonl"))).mode & 0o777, 0o600);
});

test("a login entry that looks like it carries a code is refused", async () => {
  const log = fileLog(await folder());
  await assert.rejects(log.add(entry(1, { message: "login", detail: "code 48213" })));
  await log.add(entry(2, { message: "login", detail: "fake-3" }));
  assert.equal((await log.list(0, 10)).entries.length, 1);
});

test("a key is claimed once, also after reopening", async () => {
  const directory = await folder();
  const keys = fileKeys(directory);
  assert.equal(await keys.claim("order:1:paid"), true);
  assert.equal(await keys.claim("order:1:paid"), false);
  assert.equal(await keys.has("order:1:paid"), true);
  assert.equal(await fileKeys(directory).claim("order:1:paid"), false);
  assert.equal(await fileKeys(directory).claim("order:2:paid"), true);
});

test("two claims of the same key at the same moment: only one wins", async () => {
  const keys = fileKeys(await folder());
  const results = await Promise.all([keys.claim("k"), keys.claim("k"), keys.claim("k")]);
  assert.deepEqual(results.filter(Boolean).length, 1);
});
