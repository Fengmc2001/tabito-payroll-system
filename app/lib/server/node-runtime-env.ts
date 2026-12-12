import Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import {
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

type QueryResult<T> = {
  success: true;
  results: T[];
  meta: {
    changes: number;
    duration: number;
    last_row_id: number | bigint;
  };
};

class NodePreparedStatement {
  constructor(
    private readonly database: Database.Database,
    private readonly query: string,
    private readonly bindings: unknown[] = [],
  ) {}

  bind(...bindings: unknown[]) {
    return new NodePreparedStatement(this.database, this.query, bindings.map(normalizeBinding));
  }

  async run(): Promise<QueryResult<never>> {
    return this.runSync();
  }

  async first<T = Record<string, unknown>>(columnName?: string): Promise<T | null> {
    const row = this.database.prepare(this.query).get(...this.bindings) as Record<string, unknown> | undefined;
    if (!row) return null;
    if (columnName) return (row[columnName] ?? null) as T | null;
    return row as T;
  }

  async all<T = Record<string, unknown>>(): Promise<QueryResult<T>> {
    const startedAt = performance.now();
    const results = this.database.prepare(this.query).all(...this.bindings) as T[];
    return queryResult(results, 0, 0, startedAt);
  }

  runSync(): QueryResult<never> {
    const startedAt = performance.now();
    const statement = this.database.prepare(this.query);
    if (/^\s*(SELECT|PRAGMA)\b/i.test(this.query)) {
      const results = statement.all(...this.bindings) as never[];
      return queryResult(results, 0, 0, startedAt);
    }
    const result = statement.run(...this.bindings);
    return queryResult([], result.changes, result.lastInsertRowid, startedAt);
  }
}

class NodeD1Database {
  private readonly database: Database.Database;

  constructor(filename: string) {
    this.database = new Database(filename, { timeout: 5_000 });
    this.database.pragma('journal_mode = WAL');
    this.database.pragma('synchronous = FULL');
    this.database.pragma('foreign_keys = ON');
    this.database.pragma('busy_timeout = 5000');
  }

  prepare(query: string) {
    return new NodePreparedStatement(this.database, query);
  }

  async batch(statements: NodePreparedStatement[]) {
    const execute = this.database.transaction((items: NodePreparedStatement[]) => (
      items.map((statement) => statement.runSync())
    ));
    return execute(statements);
  }
}

class NodeFileBucket {
  constructor(private readonly root: string) {}

  async put(key: string, value: ArrayBuffer) {
    const destination = this.objectPath(key);
    mkdirSync(path.dirname(destination), { recursive: true, mode: 0o700 });
    const temporary = `${destination}.${randomUUID()}.tmp`;
    try {
      writeFileSync(temporary, Buffer.from(value), { mode: 0o600 });
      renameSync(temporary, destination);
    } finally {
      rmSync(temporary, { force: true });
    }
  }

  async get(key: string) {
    try {
      return { body: readFileSync(this.objectPath(key)) };
    } catch (error) {
      if (isMissingFile(error)) return null;
      throw error;
    }
  }

  async delete(key: string) {
    rmSync(this.objectPath(key), { force: true });
  }

  private objectPath(key: string) {
    const destination = path.resolve(this.root, ...key.split('/'));
    const rootPrefix = `${path.resolve(this.root)}${path.sep}`;
    if (!destination.startsWith(rootPrefix)) throw new Error('Invalid file-storage key.');
    return destination;
  }
}

function queryResult<T>(
  results: T[],
  changes: number,
  lastRowId: number | bigint,
  startedAt: number,
): QueryResult<T> {
  return {
    success: true,
    results,
    meta: {
      changes,
      duration: performance.now() - startedAt,
      last_row_id: lastRowId,
    },
  };
}

function normalizeBinding(value: unknown) {
  if (value === undefined) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (value instanceof ArrayBuffer) return Buffer.from(value);
  if (ArrayBuffer.isView(value)) {
    return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  }
  return value;
}

function isMissingFile(error: unknown) {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

const dataDirectory = path.resolve(
  /* turbopackIgnore: true */ process.env.PAYROLL_DATA_DIR || '.local/payroll-node',
);
const objectDirectory = path.join(dataDirectory, 'files');
mkdirSync(objectDirectory, { recursive: true, mode: 0o700 });

export const env = {
  DB: new NodeD1Database(path.join(dataDirectory, 'payroll.sqlite')),
  FILES: new NodeFileBucket(objectDirectory),
  BOOTSTRAP_SECRET: process.env.BOOTSTRAP_SECRET ?? process.env.PAYROLL_BOOTSTRAP_TOKEN ?? '',
  DEPLOYMENT_STAGE: process.env.DEPLOYMENT_STAGE ?? '',
  GRAY_ENVIRONMENT_ID: process.env.GRAY_ENVIRONMENT_ID ?? '',
} as unknown as {
  DB: D1Database;
  FILES: R2Bucket;
  BOOTSTRAP_SECRET?: string;
  DEPLOYMENT_STAGE?: string;
  GRAY_ENVIRONMENT_ID?: string;
};
