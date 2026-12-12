import { readFileSync } from 'node:fs';
import path from 'node:path';
import { Client } from 'pg';
import { dateInJapan, monthIsValid, previousMonth } from '../payroll';

// 平台使用补贴 scheduler (John 2026-12-09). Runs inside the payroll server process (started from instrumentation.ts).
// It does nothing unless the configuration file exists, is enabled and names this server's data directory — so the
// deploy rehearsal (its own data directory) and local builds never write. When the month in Japan time has turned,
// it counts the platform's normal student accounts as of the turn (payroll_feed.platform_student_headcount_v424, a
// read-only function on the platform database, reached over the local socket with peer authentication: no
// password anywhere) and lets generatePlatformUsageSubsidy create that month's record once.

export const DEFAULT_CONFIG_PATH = '/etc/tabito-payroll/platform-subsidy.json';
const CHECK_INTERVAL_MS = 10 * 60 * 1000;
const FIRST_CHECK_DELAY_MS = 60 * 1000;

export type PlatformSubsidyConfig = {
  enabled: boolean;
  dataDir: string;
  startMonth: string;
  recipientUserId: string;
  checkUserId: string;
  departmentKey: string;
  submit: boolean;
  postgres: { host: string; database: string; user: string; port?: number };
};

export function parsePlatformSubsidyConfig(text: string): PlatformSubsidyConfig {
  const raw = JSON.parse(text) as Record<string, unknown>;
  const string = (key: string) => {
    const value = raw[key];
    if (typeof value !== 'string' || !value.trim()) throw new Error(`platform-subsidy config: ${key} is required`);
    return value.trim();
  };
  const postgres = raw.postgres as Record<string, unknown> | undefined;
  if (!postgres || typeof postgres.host !== 'string' || typeof postgres.database !== 'string' || typeof postgres.user !== 'string') {
    throw new Error('platform-subsidy config: postgres.host, postgres.database and postgres.user are required');
  }
  if ('password' in postgres || 'connectionString' in postgres) throw new Error('platform-subsidy config: no passwords; use peer authentication');
  const startMonth = string('startMonth');
  if (!monthIsValid(startMonth)) throw new Error('platform-subsidy config: startMonth must be YYYY-MM');
  if (typeof raw.enabled !== 'boolean' || typeof raw.submit !== 'boolean') throw new Error('platform-subsidy config: enabled and submit must be true or false');
  return {
    enabled: raw.enabled,
    dataDir: path.resolve(/* turbopackIgnore: true */ string('dataDir')),
    startMonth,
    recipientUserId: string('recipientUserId'),
    checkUserId: string('checkUserId'),
    departmentKey: string('departmentKey'),
    submit: raw.submit,
    postgres: {
      host: postgres.host,
      database: postgres.database,
      user: postgres.user,
      port: typeof postgres.port === 'number' ? postgres.port : undefined,
    },
  };
}

// The month to settle at `now`: the one that ended at the last turn of the month in Japan time, with the instant
// of that turn (00:00 JST on the 1st).
export function settlementFor(now: Date) {
  const today = dateInJapan(now);
  const thisMonth = today.slice(0, 7);
  return { month: previousMonth(thisMonth), cutoff: new Date(`${thisMonth}-01T00:00:00+09:00`) };
}

export async function fetchPlatformStudentHeadcount(config: PlatformSubsidyConfig, cutoff: Date) {
  const client = new Client({
    host: config.postgres.host,
    port: config.postgres.port,
    database: config.postgres.database,
    user: config.postgres.user,
    connectionTimeoutMillis: 10_000,
    statement_timeout: 15_000,
    application_name: 'tabito-payroll-platform-subsidy',
  });
  await client.connect();
  try {
    const result = await client.query<{ headcount: number }>(
      'SELECT payroll_feed.platform_student_headcount_v424($1::timestamptz)::integer AS headcount',
      [cutoff.toISOString()],
    );
    const headcount = Number(result.rows[0]?.headcount);
    if (!Number.isSafeInteger(headcount) || headcount < 0) throw new Error('platform headcount is not a count');
    return headcount;
  } finally {
    await client.end().catch(() => undefined);
  }
}

export type SettleDependencies = {
  now?: () => Date;
  headcount?: (config: PlatformSubsidyConfig, cutoff: Date) => Promise<number>;
};

export async function settlePlatformSubsidy(config: PlatformSubsidyConfig, deps: SettleDependencies = {}) {
  const now = (deps.now ?? (() => new Date()))();
  const { month, cutoff } = settlementFor(now);
  if (month < config.startMonth) return { month, status: 'before-start' as const };
  // Loaded only once the scheduler is on, so a server without the configuration never opens the store from here.
  const { generatePlatformUsageSubsidy, readPlatformUsageSubsidyClaim } = await import('./payroll-store');
  if (await readPlatformUsageSubsidyClaim(month)) return { month, status: 'already-claimed' as const };
  const headcount = await (deps.headcount ?? fetchPlatformStudentHeadcount)(config, cutoff);
  return generatePlatformUsageSubsidy({
    month,
    headcount,
    countedAt: now.toISOString(),
    recipientUserId: config.recipientUserId,
    checkUserId: config.checkUserId,
    departmentKey: config.departmentKey,
    submit: config.submit,
    trigger: 'scheduled',
  });
}

export function loadPlatformSubsidyConfig(configPath = process.env.PAYROLL_PLATFORM_SUBSIDY_CONFIG || DEFAULT_CONFIG_PATH) {
  let text: string;
  try {
    text = readFileSync(/* turbopackIgnore: true */ configPath, 'utf8');
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return null;
    throw error;
  }
  const config = parsePlatformSubsidyConfig(text);
  const dataDir = path.resolve(/* turbopackIgnore: true */ process.env.PAYROLL_DATA_DIR || '.local/payroll-node');
  if (!config.enabled || config.dataDir !== dataDir) return null;
  return config;
}

const schedulerState = globalThis as typeof globalThis & { __tabitoPlatformSubsidyTimer?: NodeJS.Timeout };

export function startPlatformSubsidyScheduler() {
  if (schedulerState.__tabitoPlatformSubsidyTimer) return;
  let config: PlatformSubsidyConfig | null;
  try {
    config = loadPlatformSubsidyConfig();
  } catch (error) {
    console.error('[platform-subsidy] configuration rejected:', error instanceof Error ? error.message : error);
    return;
  }
  if (!config) return;
  const active = config;
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const result = await settlePlatformSubsidy(active);
      if (result.status !== 'before-start' && result.status !== 'already-claimed') {
        console.info('[platform-subsidy]', JSON.stringify(result));
      }
    } catch (error) {
      console.error('[platform-subsidy] run failed:', error instanceof Error ? error.message : error);
    } finally {
      running = false;
    }
  };
  console.info(`[platform-subsidy] scheduler on from ${active.startMonth}`);
  schedulerState.__tabitoPlatformSubsidyTimer = setInterval(tick, CHECK_INTERVAL_MS);
  schedulerState.__tabitoPlatformSubsidyTimer.unref();
  setTimeout(tick, FIRST_CHECK_DELAY_MS).unref();
}
