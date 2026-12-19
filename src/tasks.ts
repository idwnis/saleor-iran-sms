/**
 * Work that runs after Saleor has had its answer: the texts of an order event. Its key is claimed before the
 * text goes, so a send cut off by a restart would never be tried again; on shutdown the server waits for them.
 */
export function createTasks() {
  const running = new Set<Promise<unknown>>();
  return {
    run(task: Promise<unknown>) {
      const settled = task.then(
        () => undefined,
        () => undefined,
      );
      running.add(settled);
      void settled.then(() => running.delete(settled));
    },
    /** True when every task finished within the limit. */
    async drain(limitMs: number) {
      let timer: NodeJS.Timeout | undefined;
      const timeout = new Promise<false>((resolve) => (timer = setTimeout(() => resolve(false), limitMs)));
      const done = (async () => {
        while (running.size) await Promise.all(running);
        return true as const;
      })();
      const finished = await Promise.race([done, timeout]);
      clearTimeout(timer);
      return finished;
    },
  };
}
