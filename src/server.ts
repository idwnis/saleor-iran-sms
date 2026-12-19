import { serve } from "@hono/node-server";
import { createApp } from "./app.ts";
import { readConfig } from "./config.ts";
import { fileKeys, fileLog } from "./log.ts";
import { fileOutbox } from "./outbox.ts";
import { createPanels } from "./panels/index.ts";
import { saleorApi } from "./saleor/api.ts";
import { fileStore } from "./saleor/installation.ts";
import { saleorKeys } from "./saleor/keys.ts";
import { createTasks } from "./tasks.ts";

const config = readConfig(process.env);
const tasks = createTasks();
const app = createApp({
  config,
  keys: saleorKeys(config.saleorApiUrl),
  api: saleorApi(fetch, config.saleorApiUrl),
  store: fileStore(config.dataDir),
  panels: createPanels(fetch),
  sendLog: fileLog(config.dataDir),
  sentKeys: fileKeys(config.dataDir),
  outbox: fileOutbox(config.dataDir, config.secretKey),
  background: (task) => tasks.run(task),
});
const server = serve({ fetch: app.fetch, port: config.port }, () => console.log(`Listening on port ${config.port}`));
// Texts left from before a stop. Saleor may be starting too, so this is tried for a while.
const resumeTexts = async (triesLeft = 20) => {
  try {
    await app.resumeTexts();
  } catch (error) {
    console.log(`Texts left from before: ${(error as Error).name}`);
    if (triesLeft) setTimeout(() => tasks.run(resumeTexts(triesLeft - 1)), 30_000).unref();
  }
};
tasks.run(resumeTexts());
// Stop taking requests and let texts already on their way finish: a main and a backup panel take up to 16 s.
// Give the container that long to stop (Docker: --stop-timeout 30, Compose: stop_grace_period: 30s).
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, async () => {
    server.close();
    if (!(await tasks.drain(25_000))) console.log("Stopped with texts still being sent.");
    process.exit(0);
  });
}
