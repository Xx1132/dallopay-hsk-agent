import { mkdirSync, readFileSync, renameSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * Tiny JSON-file store. One file, atomic rename on write, no native dependencies — the whole demo
 * has to run on an 8 GB laptop with no Docker and no local database server.
 */
export class JsonFile<T> {
  private data: T;

  constructor(private readonly file: string, initial: T) {
    this.data = this.read(initial);
  }

  private read(initial: T): T {
    try {
      if (existsSync(this.file)) return JSON.parse(readFileSync(this.file, "utf8")) as T;
    } catch {
      // a corrupt store must not take the demo down; start clean
    }
    return initial;
  }

  get(): T {
    return this.data;
  }

  update(fn: (draft: T) => void): T {
    fn(this.data);
    this.flush();
    return this.data;
  }

  flush(): void {
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    renameSync(tmp, this.file);
  }
}

export function storeFile(dataDir: string, name: string): string {
  return join(dataDir, name);
}
