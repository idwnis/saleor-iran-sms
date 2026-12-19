import { serve } from "@hono/node-server";
import { createApp } from "./app.ts";
import { readConfig } from "./config.ts";
import { fileKeys, fileLog } from "./log.ts";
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
  background: (task) => tasks.run(task),
});
const server = serve({ fetch: app.fetch, port: config.port }, () => console.log(`Listening on port ${config.port}`));
// Stop taking requests and let texts already on their way finish: a main and a backup panel take up to 16 s.
// Give the container that long to stop (Docker: --stop-timeout 30, Compose: stop_grace_period: 30s).
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, async () => {
    server.close();
    if (!(await tasks.drain(25_000))) console.log("Stopped with texts still being sent.");
    process.exit(0);
  });
}
