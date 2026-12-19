import assert from "node:assert/strict";
import { test } from "node:test";
import { createTasks } from "../src/tasks.ts";

const later = (ms: number, done: () => void) => new Promise<void>((resolve) => setTimeout(() => (done(), resolve()), ms));

test("on shutdown, sends already running are waited for", async () => {
  const tasks = createTasks();
  let finished = false;
  tasks.run(later(30, () => (finished = true)));
  assert.equal(await tasks.drain(1000), true);
  assert.equal(finished, true);
});

test("a send that fails does not stop the wait for the others", async () => {
  const tasks = createTasks();
  let finished = false;
  tasks.run(Promise.reject(new Error("panel down")));
  tasks.run(later(20, () => (finished = true)));
  assert.equal(await tasks.drain(1000), true);
  assert.equal(finished, true);
});

test("the wait has a limit", async () => {
  const tasks = createTasks();
  tasks.run(new Promise(() => undefined));
  const started = Date.now();
  assert.equal(await tasks.drain(50), false);
  assert.ok(Date.now() - started < 500);
});
