/** The token Saleor gives this app when it is installed, kept in a file only its owner can read. */
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

export interface Installation {
  appId: string;
  token: string;
}

export interface InstallationStore {
  get(): Promise<Installation | null>;
  set(installation: Installation): Promise<void>;
}

export function fileStore(directory: string): InstallationStore {
  const path = join(directory, "installation.json");
  let saved: Installation | null = null;
  return {
    async get() {
      if (saved) return saved;
      try {
        saved = JSON.parse(await readFile(path, "utf8")) as Installation;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      return saved;
    },
    async set(installation) {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      await writeFile(`${path}.new`, JSON.stringify(installation), { mode: 0o600 });
      await rename(`${path}.new`, path);
      saved = installation;
    },
  };
}
