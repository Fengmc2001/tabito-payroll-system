import { readFileSync } from 'node:fs';
import path from 'node:path';
import { Client } from 'pg';
import { PlatformLoginOutcome } from '../platform-login';
import type { PlatformIdentity, PlatformLoginLanding } from './payroll-store';

// 从旅人平台一键进入工资系统 (John 2026-12-09). A teacher or administrator signed in on the platform clicks 「工资申报」; the
// platform makes a one-time ticket (60 s, single use, only its sha256 kept) and posts it here as a top-level form
// (same origin). This route redeems the ticket on the platform database — payroll_login.redeem_ticket_v426, reached over
// the local socket with peer authentication, no password anywhere — and signs the browser in to the payroll account
// linked to that platform account (completePlatformLogin in payroll-store.ts). Every failure is a 303 back to the login
// view with a short code (PLATFORM_LOGIN_MESSAGES); it never says whether a ticket existed.
// Off unless /etc/tabito-payroll/platform-login.json (or PAYROLL_PLATFORM_LOGIN_CONFIG) exists and is enabled; read once.

export const DEFAULT_CONFIG_PATH = '/etc/tabito-payroll/platform-login.json';
const TICKET_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const MAX_BODY_BYTES = 2048;
const REDEEM_SQL = 'SELECT account_id, display_name, email, role FROM payroll_login.redeem_ticket_v426($1::text)';
const REDEEM_COLUMNS = ['account_id', 'display_name', 'email', 'role'];
const PG_TEXT_TYPE = 25;

export type PlatformLoginConfig = {
  enabled: boolean;
  dataDir: string | null;
  defaultDepartmentKey: string;
  defaultCheckUserId: string;
  // The platform's own origin (https://api.tabitoedu.com). The platform posts the ticket to <platformOrigin>/payroll/…,
  // which is this same server; while 一键进入 is on, requests from that origin count as this site's own. Optional: without
  // it only PAYROLL_PUBLIC_ORIGIN does, and a ticket posted from the platform is refused as another site's.
  platformOrigin: string | null;
  postgres: { host: string; database: string; user: string; port?: number };
};

// A bare https origin ("https://host" or "https://host:port"), nothing else.
function bareHttpsOrigin(value: unknown) {
  if (typeof value !== 'string') return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  return url.protocol === 'https:' && url.origin === value && !url.username && !url.password ? value : null;
}

export function parsePlatformLoginConfig(text: string): PlatformLoginConfig {
  const raw = JSON.parse(text) as Record<string, unknown>;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('platform-login config: must be a JSON object');
  const string = (key: string) => {
    const value = raw[key];
    if (typeof value !== 'string' || !value.trim()) throw new Error(`platform-login config: ${key} is required`);
    return value.trim();
  };
  const postgres = raw.postgres as Record<string, unknown> | undefined;
  if (!postgres || typeof postgres.host !== 'string' || typeof postgres.database !== 'string' || typeof postgres.user !== 'string') {
    throw new Error('platform-login config: postgres.host, postgres.database and postgres.user are required');
  }
  if ('password' in postgres || 'connectionString' in postgres) throw new Error('platform-login config: no passwords; use peer authentication');
  if (postgres.port !== undefined && (!Number.isInteger(postgres.port) || (postgres.port as number) < 1 || (postgres.port as number) > 65535)) {
    throw new Error('platform-login config: postgres.port must be a port number');
  }
  if (typeof raw.enabled !== 'boolean') throw new Error('platform-login config: enabled must be true or false');
  // Optional, as in the scheduler configurations: when given, only the server with this data directory turns it on.
  if (raw.dataDir !== undefined && raw.dataDir !== null && typeof raw.dataDir !== 'string') throw new Error('platform-login config: dataDir must be a path');
  const platformOrigin = raw.platformOrigin === undefined || raw.platformOrigin === null ? null : bareHttpsOrigin(raw.platformOrigin);
  if (raw.platformOrigin !== undefined && raw.platformOrigin !== null && !platformOrigin) {
    throw new Error('platform-login config: platformOrigin must be a bare https origin such as https://api.tabitoedu.com');
  }
  return {
    enabled: raw.enabled,
    dataDir: typeof raw.dataDir === 'string' && raw.dataDir.trim() ? path.resolve(/* turbopackIgnore: true */ raw.dataDir.trim()) : null,
    defaultDepartmentKey: string('defaultDepartmentKey'),
    defaultCheckUserId: string('defaultCheckUserId'),
    platformOrigin,
    postgres: {
      host: postgres.host,
      database: postgres.database,
      user: postgres.user,
      port: typeof postgres.port === 'number' ? postgres.port : undefined,
    },
  };
}

export type PlatformLoginConfigState =
  | { on: true; config: PlatformLoginConfig }
  | { on: false; reason: 'no config' | 'disabled' | 'other data directory' | 'configuration rejected'; detail?: string };

export function loadPlatformLoginConfig(configPath = process.env.PAYROLL_PLATFORM_LOGIN_CONFIG || DEFAULT_CONFIG_PATH): PlatformLoginConfigState {
  let text: string;
  try {
    text = readFileSync(/* turbopackIgnore: true */ configPath, 'utf8');
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return { on: false, reason: 'no config' };
    return { on: false, reason: 'configuration rejected', detail: error instanceof Error ? error.message : String(error) };
  }
  let config: PlatformLoginConfig;
  try {
    config = parsePlatformLoginConfig(text);
  } catch (error) {
    return { on: false, reason: 'configuration rejected', detail: error instanceof Error ? error.message : String(error) };
  }
  if (!config.enabled) return { on: false, reason: 'disabled' };
  const dataDir = path.resolve(/* turbopackIgnore: true */ process.env.PAYROLL_DATA_DIR || '.local/payroll-node');
  if (config.dataDir && config.dataDir !== dataDir) return { on: false, reason: 'other data directory' };
  return { on: true, config };
}

const configState = globalThis as typeof globalThis & { __tabitoPlatformLoginConfig?: PlatformLoginConfigState };

// Read once per server process (at start, from instrumentation.ts; or on the first request if that came first).
export function currentPlatformLoginConfig() {
  configState.__tabitoPlatformLoginConfig ??= loadPlatformLoginConfig();
  return configState.__tabitoPlatformLoginConfig;
}

// The origins, besides PAYROLL_PUBLIC_ORIGIN, that count as this site's own: the platform's, only while 一键进入 is on.
export function platformSiteOrigins(state: PlatformLoginConfigState = currentPlatformLoginConfig()): string[] {
  return state.on && state.config.platformOrigin ? [state.config.platformOrigin] : [];
}

export function startPlatformLogin() {
  const state = currentPlatformLoginConfig();
  if (state.on) console.info(`[platform-login] on${state.config.platformOrigin ? ` (also ${state.config.platformOrigin})` : ''}`);
  else if (state.reason === 'configuration rejected') console.error(`[platform-login] off (configuration rejected: ${state.detail})`);
  else console.info(`[platform-login] off (${state.reason})`);
}

// ---- Redeeming a ticket on the platform database ----

export type RedeemResult =
  | { kind: 'ok'; identity: PlatformIdentity }
  | { kind: 'expired' | 'unavailable' | 'busy' | 'error'; reason?: string };

type PgField = { name: string; dataTypeID: number };
type PgRows = { fields: PgField[]; rows: Array<Record<string, unknown>> };
export type PgLikeClient = {
  connect(): Promise<unknown>;
  query(text: string, values?: unknown[]): Promise<PgRows>;
  end(): Promise<unknown>;
};

function platformClient(config: PlatformLoginConfig): PgLikeClient {
  return new Client({
    host: config.postgres.host,
    port: config.postgres.port,
    database: config.postgres.database,
    user: config.postgres.user,
    connectionTimeoutMillis: 5_000,
    statement_timeout: 10_000,
    application_name: 'tabito-payroll-platform-login',
  }) as unknown as PgLikeClient;
}

// The function's answer, checked like the lesson-forecast feed: exactly these four text columns, at most one row, every
// value what the contract promises. Anything else fails closed ('unavailable'), and the transaction is rolled back.
export function identityFromRedeemRows(result: PgRows): RedeemResult {
  const names = result.fields.map((field) => field.name);
  if (names.join(',') !== REDEEM_COLUMNS.join(',') || result.fields.some((field) => field.dataTypeID !== PG_TEXT_TYPE)) {
    return { kind: 'unavailable', reason: `unexpected columns ${names.join(',')}` };
  }
  if (result.rows.length === 0) return { kind: 'expired' };
  if (result.rows.length !== 1) return { kind: 'unavailable', reason: `${result.rows.length} rows` };
  const [row] = result.rows;
  const accountId = typeof row.account_id === 'string' ? row.account_id.trim() : '';
  const displayName = typeof row.display_name === 'string' ? row.display_name.trim() : '';
  const email = row.email === null ? null : typeof row.email === 'string' ? row.email.trim().toLowerCase() : undefined;
  const role = row.role === 'teacher' || row.role === 'admin' ? row.role : null;
  if (!accountId || accountId.length > 200 || !displayName || email === undefined || !role) return { kind: 'unavailable', reason: 'row not as promised' };
  return { kind: 'ok', identity: { accountId, displayName, email: email || null, role } };
}

const UNAVAILABLE_CODES = new Set(['42883', '42501', '3F000', '25006', '3D000', '28000', '28P01', '42P01']);
const BUSY_CODES = new Set(['53300', '57014', '57P03', '55P03', '40001', '40P01']);

// SQLSTATE → outcome. Malformed ticket (22023) reads as expired; a function that is missing or not granted, or a
// read-only transaction, as unavailable; too many connections and timeouts as busy.
export function classifyRedeemError(error: unknown, stage: 'connect' | 'query'): RedeemResult {
  const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' ? error.code : '';
  const message = error instanceof Error ? error.message : String(error);
  if (code === '22023') return { kind: 'expired' };
  if (BUSY_CODES.has(code)) return { kind: 'busy', reason: code };
  if (UNAVAILABLE_CODES.has(code)) return { kind: 'unavailable', reason: code };
  if (/timeout|timed out/i.test(message) || (stage === 'connect' && /Connection terminated/i.test(message))) return { kind: 'busy', reason: 'timeout' };
  if (stage === 'connect') return { kind: 'unavailable', reason: code || 'connect' };
  return { kind: 'error', reason: code || message.slice(0, 120) };
}

// One short-lived connection: BEGIN READ WRITE (the login role defaults to read-only; the function marks the ticket
// used), the call, COMMIT — or ROLLBACK when anything is off — and the connection is closed.
export async function redeemPlatformTicket(
  config: PlatformLoginConfig,
  ticket: string,
  makeClient: (config: PlatformLoginConfig) => PgLikeClient = platformClient,
): Promise<RedeemResult> {
  const client = makeClient(config);
  let stage: 'connect' | 'query' = 'connect';
  let open = false;
  try {
    await client.connect();
    stage = 'query';
    await client.query('BEGIN READ WRITE');
    open = true;
    const result = identityFromRedeemRows(await client.query(REDEEM_SQL, [ticket]));
    if (result.kind !== 'ok') {
      await client.query('ROLLBACK');
      open = false;
      return result;
    }
    await client.query('COMMIT');
    open = false;
    return result;
  } catch (error) {
    if (open) await client.query('ROLLBACK').catch(() => undefined);
    return classifyRedeemError(error, stage);
  } finally {
    await client.end().catch(() => undefined);
  }
}

// ---- The route ----

export type PlatformLoginDependencies = {
  config?: () => PlatformLoginConfigState;
  redeem?: (config: PlatformLoginConfig, ticket: string) => Promise<RedeemResult>;
};

const basePath = () => (process.env.NEXT_PUBLIC_BASE_PATH ?? '').replace(/\/+$/, '');

export function platformLoginFailureLocation(outcome: PlatformLoginOutcome) {
  return `${basePath() || '/'}?platform=${outcome}#/account/login`;
}

export function platformLoginLandingLocation(landing: PlatformLoginLanding) {
  const route = landing === 'first-setting' ? '/profile/first-setting' : landing === 'profile' ? '/profile/setting' : '/';
  return `${basePath() || '/'}#${route}`;
}

async function readTicket(request: Request) {
  const type = request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase();
  if (type !== 'application/x-www-form-urlencoded') return null;
  const declared = Number(request.headers.get('content-length') ?? '0');
  if (declared > MAX_BODY_BYTES) return null;
  const body = await request.text();
  if (body.length > MAX_BODY_BYTES) return null;
  const values = new URLSearchParams(body).getAll('ticket');
  return values.length === 1 && TICKET_PATTERN.test(values[0]) ? values[0] : null;
}

export async function handlePlatformLogin(request: Request, deps: PlatformLoginDependencies = {}): Promise<Response> {
  const store = await import('./payroll-store');
  const fail = (outcome: PlatformLoginOutcome) => store.redirectResponse(platformLoginFailureLocation(outcome));
  let state: PlatformLoginConfigState;
  try {
    state = (deps.config ?? currentPlatformLoginConfig)();
  } catch (error) {
    console.error('[platform-login] failed:', error instanceof Error ? error.message : error);
    return fail('error');
  }
  // Switched off: back to the login view with 「暂未开放」 — reads nothing, signs no one in, so for any origin.
  if (!state.on) return fail('unavailable');
  try {
    store.requireSameOriginMutation(request, platformSiteOrigins(state));
  } catch (error) {
    return store.errorResponse(error);
  }
  try {
    const ticket = await readTicket(request);
    if (!ticket) return fail('expired');
    const redeemed = await (deps.redeem ?? redeemPlatformTicket)(state.config, ticket);
    if (redeemed.kind !== 'ok') {
      if (redeemed.kind !== 'expired') console.error(`[platform-login] redeem ${redeemed.kind}${redeemed.reason ? ` (${redeemed.reason})` : ''}`);
      return fail(redeemed.kind);
    }
    const result = await store.completePlatformLogin(redeemed.identity, {
      departmentKey: state.config.defaultDepartmentKey,
      checkUserId: state.config.defaultCheckUserId,
    });
    if (result.outcome !== 'ok') return fail(result.outcome);
    return store.redirectResponse(platformLoginLandingLocation(result.landing), {
      headers: { 'set-cookie': store.sessionCookie(request, result.session.token, result.session.expiresAt) },
    });
  } catch (error) {
    console.error('[platform-login] failed:', error instanceof Error ? error.message : error);
    return fail('error');
  }
}

export async function platformLoginMethodNotAllowed() {
  const { json } = await import('./payroll-store');
  return json({ error: '只接受 POST。' }, { status: 405, headers: { allow: 'POST' } });
}
