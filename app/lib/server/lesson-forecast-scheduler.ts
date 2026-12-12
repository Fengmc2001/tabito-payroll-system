import { readFileSync } from 'node:fs';
import path from 'node:path';
import { Client } from 'pg';
import { dateInJapan, monthIsValid, previousMonth } from '../payroll';
import {
  DEFAULT_LESSON_FORECAST_OPTIONS,
  LessonForecastOptions,
  PlatformClassMode,
  PlatformLessonSession,
} from '../lesson-forecast';

// 课时预报 scheduler (John 2026-12-09). Runs inside the payroll server process (started from instrumentation.ts) and
// does nothing unless its configuration file exists, is enabled and names this server's data directory, so the deploy
// rehearsal and local builds never write. Once a day from 9:00 Japan time it reads the finished months' platform
// sessions (payroll_lessons.lesson_sessions_v425, a read-only function on the platform database, reached over the local
// socket with peer authentication: no password anywhere) and lets generateLessonForecasts add each session once.
// The month that is still running is never forecast: 1 日 9 点 the month that just ended, then every day the sessions
// whose recordings were processed late, back to `backfillMonths` months.

export const DEFAULT_CONFIG_PATH = '/etc/tabito-payroll/lesson-forecast.json';
const CHECK_INTERVAL_MS = 10 * 60 * 1000;
const FIRST_CHECK_DELAY_MS = 90 * 1000;

export type LessonForecastConfig = {
  enabled: boolean;
  dataDir: string;
  startMonth: string;
  backfillMonths: number;
  runHour: number;
  options: LessonForecastOptions;
  postgres: { host: string; database: string; user: string; port?: number };
};

export function parseLessonForecastConfig(text: string): LessonForecastConfig {
  const raw = JSON.parse(text) as Record<string, unknown>;
  const string = (key: string) => {
    const value = raw[key];
    if (typeof value !== 'string' || !value.trim()) throw new Error(`lesson-forecast config: ${key} is required`);
    return value.trim();
  };
  const postgres = raw.postgres as Record<string, unknown> | undefined;
  if (!postgres || typeof postgres.host !== 'string' || typeof postgres.database !== 'string' || typeof postgres.user !== 'string') {
    throw new Error('lesson-forecast config: postgres.host, postgres.database and postgres.user are required');
  }
  if ('password' in postgres || 'connectionString' in postgres) throw new Error('lesson-forecast config: no passwords; use peer authentication');
  if (typeof raw.enabled !== 'boolean') throw new Error('lesson-forecast config: enabled must be true or false');
  const startMonth = string('startMonth');
  if (!monthIsValid(startMonth)) throw new Error('lesson-forecast config: startMonth must be YYYY-MM');
  const backfillMonths = raw.backfillMonths ?? 2;
  if (!Number.isInteger(backfillMonths) || (backfillMonths as number) < 1 || (backfillMonths as number) > 12) {
    throw new Error('lesson-forecast config: backfillMonths must be a whole number from 1 to 12');
  }
  const runHour = raw.runHour ?? 9;
  if (!Number.isInteger(runHour) || (runHour as number) < 0 || (runHour as number) > 23) throw new Error('lesson-forecast config: runHour must be 0–23');
  const rawOptions = (raw.options ?? {}) as Record<string, unknown>;
  const options: LessonForecastOptions = { ...DEFAULT_LESSON_FORECAST_OPTIONS };
  if (rawOptions.unmarkedMode !== undefined) {
    if (rawOptions.unmarkedMode !== 'online' && rawOptions.unmarkedMode !== 'skip') throw new Error('lesson-forecast config: options.unmarkedMode must be online or skip');
    options.unmarkedMode = rawOptions.unmarkedMode;
  }
  for (const key of ['teacherEditable', 'submit'] as const) {
    if (rawOptions[key] === undefined) continue;
    if (typeof rawOptions[key] !== 'boolean') throw new Error(`lesson-forecast config: options.${key} must be true or false`);
    options[key] = rawOptions[key] as boolean;
  }
  return {
    enabled: raw.enabled,
    dataDir: path.resolve(/* turbopackIgnore: true */ string('dataDir')),
    startMonth,
    backfillMonths: backfillMonths as number,
    runHour: runHour as number,
    options,
    postgres: {
      host: postgres.host,
      database: postgres.database,
      user: postgres.user,
      port: typeof postgres.port === 'number' ? postgres.port : undefined,
    },
  };
}

// The finished months to look at on `now` (Japan time): the month that just ended first, then older ones, never before
// startMonth and never the month that is still running.
export function monthsToForecast(now: Date, config: Pick<LessonForecastConfig, 'startMonth' | 'backfillMonths'>) {
  const months: string[] = [];
  let month = dateInJapan(now).slice(0, 7);
  for (let index = 0; index < config.backfillMonths; index += 1) {
    month = previousMonth(month);
    if (month < config.startMonth) break;
    months.push(month);
  }
  return months;
}

export function japanHour(now: Date) {
  return Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Tokyo', hour: '2-digit', hourCycle: 'h23' }).format(now));
}

function platformClient(config: LessonForecastConfig, purpose: string) {
  return new Client({
    host: config.postgres.host,
    port: config.postgres.port,
    database: config.postgres.database,
    user: config.postgres.user,
    connectionTimeoutMillis: 10_000,
    statement_timeout: 15_000,
    application_name: `tabito-payroll-${purpose}`,
  });
}

type SessionRow = {
  session_id: unknown; course_id: unknown; course_title: unknown; course_subject: unknown; session_no: unknown;
  teacher_account_id: unknown; starts_at: unknown; ends_at: unknown; mode: unknown; cancelled: unknown;
  recording_ready_at: unknown; recording_seconds: unknown; headcount_at_end: unknown; headcount_counted_at: unknown; headcount_now: unknown;
};

const MODE_FROM_PLATFORM: Record<string, PlatformClassMode> = { online: 'online', offline: 'offline', hybrid: 'both', unknown: 'unmarked' };

const instant = (value: unknown) => {
  if (value === null || value === undefined) return null;
  const date = value instanceof Date ? value : new Date(String(value));
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
};
const count = (value: unknown) => {
  if (value === null || value === undefined) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 ? number : undefined;
};

// One platform row → one session, or null when the row is not what the feed promises (counted, never guessed at).
export function sessionFromPlatformRow(row: SessionRow): PlatformLessonSession | null {
  const text = (value: unknown) => (typeof value === 'string' ? value : null);
  const sessionId = text(row.session_id);
  const courseId = text(row.course_id);
  const teacherAccountId = text(row.teacher_account_id) ?? '';
  const startsAt = instant(row.starts_at);
  const endsAt = instant(row.ends_at);
  const mode = typeof row.mode === 'string' ? MODE_FROM_PLATFORM[row.mode] : undefined;
  const sessionNo = count(row.session_no);
  const recordingReadyAt = instant(row.recording_ready_at);
  const recordingSeconds = count(row.recording_seconds);
  const headcountAtEnd = count(row.headcount_at_end);
  const headcountAtEndCountedAt = instant(row.headcount_counted_at);
  const headcountNow = count(row.headcount_now);
  if (!sessionId || !courseId || !startsAt || !endsAt || !mode || typeof row.cancelled !== 'boolean') return null;
  if ([sessionNo, recordingReadyAt, recordingSeconds, headcountAtEnd, headcountAtEndCountedAt, headcountNow].includes(undefined)) return null;
  return {
    sessionId,
    courseId,
    courseName: text(row.course_title) ?? '',
    subjectName: text(row.course_subject) ?? '',
    sessionNo: sessionNo ?? null,
    teacherAccountId,
    startsAt,
    endsAt,
    mode,
    cancelled: row.cancelled,
    recordingReadyAt: recordingReadyAt ?? null,
    recordingSeconds: recordingSeconds ?? null,
    headcountAtEnd: headcountAtEnd ?? null,
    headcountAtEndCountedAt: headcountAtEndCountedAt ?? null,
    headcountNow: headcountNow ?? null,
  };
}

export async function fetchPlatformLessonSessions(config: LessonForecastConfig, month: string) {
  const client = platformClient(config, 'lesson-forecast');
  await client.connect();
  try {
    const result = await client.query<SessionRow>('SELECT * FROM payroll_lessons.lesson_sessions_v425($1::text)', [month]);
    const sessions: PlatformLessonSession[] = [];
    let rejected = 0;
    for (const row of result.rows) {
      const session = sessionFromPlatformRow(row);
      if (session) sessions.push(session); else rejected += 1;
    }
    return { sessions, rejected };
  } finally {
    await client.end().catch(() => undefined);
  }
}

export type PlatformTeacher = { accountId: string; displayName: string; email: string };

export async function fetchPlatformTeachers(config: LessonForecastConfig): Promise<PlatformTeacher[]> {
  const client = platformClient(config, 'lesson-forecast-teachers');
  await client.connect();
  try {
    const result = await client.query<{ account_id: unknown; display_name: unknown; email: unknown }>(
      'SELECT * FROM payroll_lessons.platform_teachers_v425()',
    );
    return result.rows.filter((row) => typeof row.account_id === 'string' && row.account_id).map((row) => ({
      accountId: String(row.account_id),
      displayName: typeof row.display_name === 'string' ? row.display_name : '',
      email: typeof row.email === 'string' ? row.email : '',
    }));
  } finally {
    await client.end().catch(() => undefined);
  }
}

export type RunDependencies = {
  now?: () => Date;
  sessions?: (config: LessonForecastConfig, month: string) => Promise<{ sessions: PlatformLessonSession[]; rejected: number }>;
};

export async function runLessonForecasts(config: LessonForecastConfig, trigger: 'scheduled' | 'manual', deps: RunDependencies = {}) {
  const now = (deps.now ?? (() => new Date()))();
  const { generateLessonForecasts, recordLessonForecastRun } = await import('./payroll-store');
  const months = monthsToForecast(now, config);
  const results = [];
  for (const month of months) {
    const { sessions, rejected } = await (deps.sessions ?? fetchPlatformLessonSessions)(config, month);
    const result = await generateLessonForecasts({ month, sessions, options: config.options, now, trigger });
    results.push({ ...result, rejected, sessions: sessions.length });
  }
  await recordLessonForecastRun({ ranAt: now.toISOString(), trigger, options: config.options, months: results });
  return results;
}

export function loadLessonForecastConfig(configPath = process.env.PAYROLL_LESSON_FORECAST_CONFIG || DEFAULT_CONFIG_PATH) {
  let text: string;
  try {
    text = readFileSync(/* turbopackIgnore: true */ configPath, 'utf8');
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return null;
    throw error;
  }
  const config = parseLessonForecastConfig(text);
  const dataDir = path.resolve(/* turbopackIgnore: true */ process.env.PAYROLL_DATA_DIR || '.local/payroll-node');
  if (!config.enabled || config.dataDir !== dataDir) return null;
  return config;
}

const schedulerState = globalThis as typeof globalThis & { __tabitoLessonForecastTimer?: NodeJS.Timeout; __tabitoLessonForecastDay?: string };

// Whether the daily run is due at `now`: from runHour Japan time, once per Japan date.
export function dailyRunDue(now: Date, runHour: number, lastRunDay: string | undefined) {
  return japanHour(now) >= runHour && dateInJapan(now) !== lastRunDay;
}

export function startLessonForecastScheduler() {
  if (schedulerState.__tabitoLessonForecastTimer) return;
  let config: LessonForecastConfig | null;
  try {
    config = loadLessonForecastConfig();
  } catch (error) {
    console.error('[lesson-forecast] configuration rejected:', error instanceof Error ? error.message : error);
    return;
  }
  if (!config) return;
  const active = config;
  let running = false;
  const tick = async () => {
    const now = new Date();
    if (running || !dailyRunDue(now, active.runHour, schedulerState.__tabitoLessonForecastDay)) return;
    running = true;
    try {
      const { lessonForecastTablesReady } = await import('./payroll-store');
      if (!(await lessonForecastTablesReady())) {
        console.error('[lesson-forecast] tables missing (payroll migration 0009 not applied); not running');
        schedulerState.__tabitoLessonForecastDay = dateInJapan(now);
        return;
      }
      const results = await runLessonForecasts(active, 'scheduled');
      schedulerState.__tabitoLessonForecastDay = dateInJapan(now);
      console.info('[lesson-forecast]', JSON.stringify(results.map(({ recordIds, ...rest }) => ({ ...rest, records: recordIds.length }))));
    } catch (error) {
      // Not marked as done for the day: the next tick tries again.
      console.error('[lesson-forecast] run failed:', error instanceof Error ? error.message : error);
    } finally {
      running = false;
    }
  };
  console.info(`[lesson-forecast] scheduler on from ${active.startMonth}, daily from ${active.runHour}:00 JST, options ${JSON.stringify(active.options)}`);
  schedulerState.__tabitoLessonForecastTimer = setInterval(tick, CHECK_INTERVAL_MS);
  schedulerState.__tabitoLessonForecastTimer.unref();
  setTimeout(tick, FIRST_CHECK_DELAY_MS).unref();
}
