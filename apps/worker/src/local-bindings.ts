import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import type { SQLInputValue } from 'node:sqlite';
import type {
  D1Database,
  D1PreparedStatement,
  D1Result,
  R2Bucket,
  R2HttpMetadata,
} from './bindings.ts';

const MIGRATIONS = new URL('../migrations/', import.meta.url);

/** D1 is SQLite, so an in-memory database with the real migrations stands in for it. */
export function createLocalDatabase(): D1Database {
  const database = new DatabaseSync(':memory:');
  const files = readdirSync(MIGRATIONS).filter((file) => file.endsWith('.sql'));
  for (const file of files.sort()) {
    database.exec(readFileSync(new URL(file, MIGRATIONS), 'utf8'));
  }

  return {
    prepare: (query) => new LocalStatement(database, query),
    batch(statements) {
      database.exec('BEGIN');
      try {
        const results = statements.map((statement) => (statement as LocalStatement).runNow());
        database.exec('COMMIT');
        return Promise.resolve(results);
      } catch (error) {
        database.exec('ROLLBACK');
        return Promise.reject(error instanceof Error ? error : new Error(String(error)));
      }
    },
  };
}

class LocalStatement implements D1PreparedStatement {
  readonly #database: DatabaseSync;
  readonly #query: string;
  readonly #values: readonly SQLInputValue[];

  constructor(database: DatabaseSync, query: string, values: readonly SQLInputValue[] = []) {
    this.#database = database;
    this.#query = query;
    this.#values = values;
  }

  bind(...values: readonly unknown[]): D1PreparedStatement {
    return new LocalStatement(this.#database, this.#query, values as readonly SQLInputValue[]);
  }

  first<T>(): Promise<T | null> {
    return this.#attempt(() => (this.#prepare().get(...this.#values) as T | undefined) ?? null);
  }

  all<T>(): Promise<{ readonly results: readonly T[] }> {
    return this.#attempt(() => ({ results: this.#prepare().all(...this.#values) as T[] }));
  }

  run(): Promise<D1Result> {
    return this.#attempt(() => this.runNow());
  }

  runNow(): D1Result {
    const { changes } = this.#prepare().run(...this.#values);
    return { meta: { changes: Number(changes) } };
  }

  #prepare() {
    return this.#database.prepare(this.#query);
  }

  /** SQLite answers at once and throws. D1 answers later and rejects. */
  #attempt<T>(use: () => T): Promise<T> {
    return new Promise((resolve) => {
      resolve(use());
    });
  }
}

export function createLocalArtifacts(): R2Bucket {
  const objects = new Map<string, { body: ArrayBuffer; httpMetadata?: R2HttpMetadata }>();
  const uploads = new Map<string, { httpMetadata?: R2HttpMetadata; parts: ArrayBuffer[] }>();
  /** Small, so that anything that forgets a second page fails here and not in production. */
  const pageSize = 2;

  return {
    async put(key, value, options) {
      objects.set(key, { ...options, body: await new Response(value).arrayBuffer() });
    },
    get(key) {
      const object = objects.get(key);
      if (object === undefined) return Promise.resolve(null);
      const body = new Response(object.body).body ?? new ReadableStream();
      return Promise.resolve({ ...object, body });
    },
    head: (key) => Promise.resolve(objects.get(key) ?? null),
    delete(keys) {
      for (const key of [keys].flat()) objects.delete(key);
      return Promise.resolve();
    },
    list({ prefix }) {
      const keys = [...objects.keys()].filter((key) => key.startsWith(prefix)).sort();
      return Promise.resolve({
        objects: keys.slice(0, pageSize).map((key) => ({ key })),
        truncated: keys.length > pageSize,
      });
    },
    createMultipartUpload(_key, options) {
      const uploadId = crypto.randomUUID();
      uploads.set(uploadId, { ...options, parts: [] });
      return Promise.resolve({ uploadId });
    },
    resumeMultipartUpload(key, uploadId) {
      return {
        uploadPart(partNumber, value) {
          const upload = uploads.get(uploadId);
          if (upload === undefined) return Promise.reject(new Error('Unknown upload.'));
          upload.parts[partNumber - 1] = value;
          return Promise.resolve({ partNumber, etag: `part-${String(partNumber)}` });
        },
        async complete(parts) {
          const upload = uploads.get(uploadId);
          if (upload === undefined) throw new Error('Unknown upload.');
          uploads.delete(uploadId);
          const body = await new Blob(
            parts.map((part) => upload.parts[part.partNumber - 1] ?? new ArrayBuffer(0)),
          ).arrayBuffer();
          objects.set(key, {
            body,
            ...(upload.httpMetadata === undefined ? {} : { httpMetadata: upload.httpMetadata }),
          });
        },
      };
    },
  };
}
