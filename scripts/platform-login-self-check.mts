// 从旅人平台一键进入 self-check: the ticket route, the account it signs in to (mapped / created / conflict / refused), the
// name rules and the profile lock, against a throw-away local database (never a copy of production) and a fake redeem
// (no platform database). Run: npx tsx scripts/platform-login-self-check.mts
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

const dataDir = mkdtempSync(path.join(tmpdir(), 'payroll-platform-login-'));
process.env.PAYROLL_DATA_DIR = dataDir;
// The payroll's public origin is the official site's (www); the platform is api.
process.env.PAYROLL_PUBLIC_ORIGIN = 'https://www.tabitoedu.com';
process.env.NEXT_PUBLIC_BASE_PATH = '/payroll';
let checks = 0;
const equal = (actual: unknown, expected: unknown, label: string) => { assert.deepEqual(actual, expected, label); checks += 1; };

const sqlite = new Database(path.join(dataDir, 'payroll.sqlite'));
for (const file of readdirSync('drizzle').filter((name) => name.endsWith('.sql')).sort()) {
  for (const statement of readFileSync(path.join('drizzle', file), 'utf8').split('--> statement-breakpoint')) {
    if (statement.trim()) sqlite.exec(statement);
  }
}
const now = new Date().toISOString();
const fullProfile = { address: '东京都', tel: '000', birthday: '1990-01-01', idType: 'passport', bankType: 'jp-bank', bankName: '测试银行',
  bankAccountNumber: '0000000', bankAccountHolder: 'TEST' };
const addUser = (id: string, values: { role?: string; workManager?: boolean; status?: string; profile?: Record<string, unknown>; email?: string } = {}) => sqlite.prepare(`INSERT INTO payroll_users
  (id, email, password_digest, profile_json, role, status, work_manager, created_at, updated_at) VALUES (?, ?, 'x', ?, ?, ?, ?, ?, ?)`)
  .run(id, values.email ?? `${id}@example.test`, JSON.stringify(values.profile ?? { lastNameCn: '测', firstNameCn: '试' }), values.role ?? 'employee',
    values.status ?? 'active', values.workManager ? 1 : 0, now, now);
addUser('user-admin-00001', { role: 'admin', profile: { lastNameCn: '管', firstNameCn: '理', ...fullProfile } });
addUser('user-manager-0001', { role: 'reviewer', workManager: true, profile: { lastNameCn: '审', firstNameCn: '核', ...fullProfile } });
addUser('user-teacher-wang', { profile: { lastNameCn: '王', firstNameCn: '老师', ...fullProfile } });
addUser('user-teacher-off', { status: 'disabled', profile: { lastNameCn: '停', firstNameCn: '用', ...fullProfile } });
addUser('user-teacher-zhang', { email: 'zhang@example.test', profile: { lastNameCn: '张', firstNameCn: '三', ...fullProfile } });
addUser('user-teacher-mori', { profile: { lastNameCn: '森川', firstNameCn: '健', ...fullProfile } });
addUser('user-teacher-free', { profile: { lastNameCn: '自', firstNameCn: '由', ...fullProfile } });
addUser('user-admin-nick', { email: 'nick@example.test', profile: { lastNameCn: '林', firstNameCn: '一鸣', ...fullProfile } });

const names = await import('../app/lib/platform-login');
const store = await import('../app/lib/server/payroll-store');
const login = await import('../app/lib/server/platform-login');
const admin = { token: 't', userId: 'user-admin-00001', email: 'user-admin-00001@example.test', role: 'admin' as const, status: 'active' as const, expiresAt: Date.now() + 60_000 };
const count = (sql: string, ...params: unknown[]) => Number((sqlite.prepare(sql).get(...params) as { n: number }).n);
const users = () => count('SELECT count(*) AS n FROM payroll_users');

// ---- The name rules ----
const split = names.splitPlatformName;
equal([split('王 小明'), split('王　小明'), split('山田・太郎'), split('Li Xiao Ming')],
  [{ lastNameCn: '王', firstNameCn: '小明' }, { lastNameCn: '王', firstNameCn: '小明' }, { lastNameCn: '山田', firstNameCn: '太郎' }, { lastNameCn: 'Li', firstNameCn: 'XiaoMing' }],
  'a separator (space, full-width space, ・) splits at the first one');
equal([split('王小明明', '王小'), split('王小明', '李'), split('王小明', '王小明')],
  [{ lastNameCn: '王小', firstNameCn: '明明' }, { lastNameCn: '王', firstNameCn: '小明' }, { lastNameCn: '王', firstNameCn: '小明' }],
  'the old surname is kept only when it is a proper prefix');
equal([split('欧阳晓晴'), split('司马光'), split('欧阳'), split('陈大文'), split('王')],
  [{ lastNameCn: '欧阳', firstNameCn: '晓晴' }, { lastNameCn: '司马', firstNameCn: '光' }, { lastNameCn: '欧', firstNameCn: '阳' }, { lastNameCn: '陈', firstNameCn: '大文' }, null],
  'compound surnames take two characters, others one; one character cannot be split');
const status = (last: string, first: string, platform: string) => names.platformNameStatus({ lastNameCn: last, firstNameCn: first }, platform);
equal([status('王', '小明', '王 小明'), status('王小', '明', '王小明'), status('森川', '健', '森川'), status('李', '四', '王小明'), status('李', '四', '王')],
  ['same', 'same', 'incomplete', 'different', 'unsplittable'], 'name status: split never matters; a prefix platform name is incomplete');
equal([status('林', '一鸣', 'John'), status('王', '小明', 'Wang Xiaoming'), status('山田', '太郎', 'やまだ たろう')],
  ['different', 'different', 'different'], 'the rules do not look at the script (one name for new teachers); the store decides which accounts they apply to');
equal(['John', '王小明', 'やまだ', '王', ''].map((name) => names.platformNameLockApplies(name)), [true, true, true, false, false], 'two characters or more lock');

// ---- The redeem call: column checks, SQLSTATEs and the transaction ----
const text = (name: string) => ({ name, dataTypeID: 25 });
const fields = ['account_id', 'display_name', 'email', 'role'].map(text);
const row = { account_id: 'acct-1', display_name: ' 王 小明 ', email: 'Wang@Example.TEST', role: 'teacher' };
equal(login.identityFromRedeemRows({ fields, rows: [row] }),
  { kind: 'ok', identity: { accountId: 'acct-1', displayName: '王 小明', email: 'wang@example.test', role: 'teacher' } }, 'one row → identity (email lowercased)');
equal(login.identityFromRedeemRows({ fields, rows: [{ ...row, email: null }] }).kind, 'ok', 'a NULL email is allowed through (refused later)');
equal(login.identityFromRedeemRows({ fields, rows: [] }), { kind: 'expired' }, '0 rows → expired');
equal([
  login.identityFromRedeemRows({ fields: [...fields.slice(0, 3), text('kind')], rows: [row] }).kind,
  login.identityFromRedeemRows({ fields: [...fields.slice(0, 3), { name: 'role', dataTypeID: 1043 }], rows: [row] }).kind,
  login.identityFromRedeemRows({ fields, rows: [row, row] }).kind,
  login.identityFromRedeemRows({ fields, rows: [{ ...row, role: 'student' }] }).kind,
  login.identityFromRedeemRows({ fields, rows: [{ ...row, display_name: '  ' }] }).kind,
], ['unavailable', 'unavailable', 'unavailable', 'unavailable', 'unavailable'], 'other columns, types, row counts or values fail closed');
const pgError = (code: string, message = 'pg') => Object.assign(new Error(message), { code });
equal([
  login.classifyRedeemError(pgError('22023'), 'query').kind,
  login.classifyRedeemError(pgError('42883'), 'query').kind,
  login.classifyRedeemError(pgError('42501'), 'query').kind,
  login.classifyRedeemError(pgError('3F000'), 'query').kind,
  login.classifyRedeemError(pgError('25006'), 'query').kind,
  login.classifyRedeemError(pgError('53300'), 'connect').kind,
  login.classifyRedeemError(new Error('timeout expired'), 'connect').kind,
  login.classifyRedeemError(pgError('ECONNREFUSED'), 'connect').kind,
  login.classifyRedeemError(new Error('something else'), 'query').kind,
], ['expired', 'unavailable', 'unavailable', 'unavailable', 'unavailable', 'busy', 'busy', 'unavailable', 'error'], 'SQLSTATE → outcome');

const fakeClient = (answer: (sql: string) => unknown, connectError?: Error) => {
  const log: string[] = [];
  const client = {
    log,
    connect: async () => { if (connectError) throw connectError; log.push('connect'); },
    query: async (sql: string) => {
      log.push(sql.startsWith('SELECT') ? 'SELECT' : sql);
      const value = answer(sql);
      if (value instanceof Error) throw value;
      return (value ?? { fields: [], rows: [] }) as { fields: typeof fields; rows: Array<Record<string, unknown>> };
    },
    end: async () => { log.push('end'); },
  };
  return client;
};
const loginConfig = {
  enabled: true, dataDir: null, defaultDepartmentKey: 'dept-teaching', defaultCheckUserId: 'user-manager-0001',
  platformOrigin: 'https://api.tabitoedu.com',
  postgres: { host: '/var/run/postgresql', database: 'platform', user: 'payroll-reader' },
};
const ticketA = 'A'.repeat(43);
let client = fakeClient((sql) => (sql.startsWith('SELECT') ? { fields, rows: [row] } : undefined));
equal((await login.redeemPlatformTicket(loginConfig, ticketA, () => client)).kind, 'ok', 'redeem ok');
equal(client.log, ['connect', 'BEGIN READ WRITE', 'SELECT', 'COMMIT', 'end'], 'BEGIN READ WRITE → call → COMMIT → close');
client = fakeClient((sql) => (sql.startsWith('SELECT') ? { fields, rows: [] } : undefined));
equal((await login.redeemPlatformTicket(loginConfig, ticketA, () => client)).kind, 'expired', '0 rows → expired');
equal(client.log, ['connect', 'BEGIN READ WRITE', 'SELECT', 'ROLLBACK', 'end'], 'nothing to keep → ROLLBACK');
client = fakeClient((sql) => (sql.startsWith('SELECT') ? pgError('42883', 'function payroll_login.redeem_ticket_v426(text) does not exist') : undefined));
equal((await login.redeemPlatformTicket(loginConfig, ticketA, () => client)).kind, 'unavailable', 'function missing → unavailable');
equal(client.log, ['connect', 'BEGIN READ WRITE', 'SELECT', 'ROLLBACK', 'end'], 'an error rolls back and closes');
client = fakeClient(() => undefined, pgError('53300', 'too many connections for role "payroll-reader"'));
equal((await login.redeemPlatformTicket(loginConfig, ticketA, () => client)).kind, 'busy', 'connection limit → busy');
equal(client.log, ['end'], 'the client is closed even when connecting failed');

// ---- Configuration ----
const configFile = path.join(dataDir, 'platform-login.json');
const writeConfig = (value: unknown) => writeFileSync(configFile, JSON.stringify(value));
equal(login.loadPlatformLoginConfig(path.join(dataDir, 'missing.json')), { on: false, reason: 'no config' }, 'no file → off');
writeConfig({ ...loginConfig, enabled: false });
equal(login.loadPlatformLoginConfig(configFile), { on: false, reason: 'disabled' }, 'enabled false → off');
writeConfig({ ...loginConfig, postgres: { ...loginConfig.postgres, password: 'x' } });
equal(login.loadPlatformLoginConfig(configFile).on, false, 'a password in the configuration is rejected');
writeConfig({ ...loginConfig, dataDir: '/somewhere/else' });
equal(login.loadPlatformLoginConfig(configFile), { on: false, reason: 'other data directory' }, 'another data directory → off');
writeConfig({ enabled: true, postgres: loginConfig.postgres, defaultDepartmentKey: 'dept-teaching', defaultCheckUserId: 'user-manager-0001' });
const loaded = login.loadPlatformLoginConfig(configFile);
equal(loaded.on && [loaded.config.defaultDepartmentKey, loaded.config.defaultCheckUserId, loaded.config.postgres.user], ['dept-teaching', 'user-manager-0001', 'payroll-reader'], 'the contract shape → on');
equal(loaded.on && loaded.config.platformOrigin, null, 'platformOrigin is optional');
writeConfig(loginConfig);
const withOrigin = login.loadPlatformLoginConfig(configFile);
equal([withOrigin.on && withOrigin.config.platformOrigin, login.platformSiteOrigins(withOrigin)], ['https://api.tabitoedu.com', ['https://api.tabitoedu.com']], 'platformOrigin read');
for (const bad of ['http://api.tabitoedu.com', 'https://api.tabitoedu.com/', 'https://api.tabitoedu.com/payroll', 'https://u:p@api.tabitoedu.com', 'api.tabitoedu.com', '*', 42, ['https://api.tabitoedu.com']]) {
  writeConfig({ ...loginConfig, platformOrigin: bad });
  const state = login.loadPlatformLoginConfig(configFile);
  equal([state.on, !state.on && state.reason, login.platformSiteOrigins(state)], [false, 'configuration rejected', []], `platformOrigin ${JSON.stringify(bad)} → rejected, 一键进入 off`);
}
equal(login.platformSiteOrigins({ on: false, reason: 'disabled' }), [], 'switched off → no extra origin');

// ---- The route ----
const platform = new Map<string, import('../app/lib/server/platform-login').RedeemResult>();
let redeemCalls = 0;
const issue = (identity: { accountId: string; displayName: string; email: string | null; role: 'teacher' | 'admin' }) => {
  const ticket = createHash('sha256').update(`${identity.accountId}-${platform.size}-${Math.random()}`).digest('base64url').slice(0, 43);
  platform.set(ticket, { kind: 'ok', identity });
  return ticket;
};
const on = () => ({ on: true as const, config: loginConfig });
const deps = (extra: Partial<import('../app/lib/server/platform-login').PlatformLoginDependencies> = {}) => ({
  config: on,
  redeem: async (_config: unknown, ticket: string) => {
    redeemCalls += 1;
    const result = platform.get(ticket) ?? { kind: 'expired' as const };
    platform.delete(ticket);
    return result;
  },
  ...extra,
});
const post = (body: string, headers: Record<string, string> = {}) => new Request('https://api.tabitoedu.com/payroll/api/auth/platform', {
  method: 'POST',
  headers: { origin: 'https://api.tabitoedu.com', 'sec-fetch-site': 'same-origin', 'content-type': 'application/x-www-form-urlencoded', ...headers },
  body,
});
const click = async (ticket: string, extra: Parameters<typeof deps>[0] = {}) => login.handlePlatformLogin(post(`ticket=${encodeURIComponent(ticket)}`), deps(extra));
const failure = (code: string) => `/payroll?platform=${code}#/account/login`;
const cookieOf = (response: Response) => response.headers.get('set-cookie')?.split(';', 1)[0] ?? '';
const sessionUser = async (response: Response) => (await store.requireSession(new Request('https://api.tabitoedu.com/payroll/api/users', { headers: { cookie: cookieOf(response) } }), undefined, true)).userId;

const bad = await login.handlePlatformLogin(post(`ticket=${ticketA}`, { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' }), deps());
equal([bad.status, bad.headers.get('x-frame-options'), bad.headers.get('cache-control'), redeemCalls], [403, 'DENY', 'no-store', 0], 'another origin → 403, nothing redeemed');
// 12-09 on the server: platformOrigin missing, so the platform's own form post (origin api) was refused as another site's.
const noPlatformOrigin = () => ({ on: true as const, config: { ...loginConfig, platformOrigin: null } });
const refused = await login.handlePlatformLogin(post(`ticket=${ticketA}`), deps({ config: noPlatformOrigin }));
equal([refused.status, redeemCalls], [403, 0], 'without platformOrigin the platform\'s post is refused');
const offEvil = await login.handlePlatformLogin(post(`ticket=${ticketA}`, { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' }), deps({ config: () => ({ on: false as const, reason: 'disabled' as const }) }));
equal([offEvil.status, offEvil.headers.get('location'), offEvil.headers.get('set-cookie'), redeemCalls], [303, failure('unavailable'), null, 0], 'switched off → 「暂未开放」 for anyone, nothing read');
const sameSite = await login.handlePlatformLogin(post(`ticket=${ticketA}`, { 'sec-fetch-site': 'same-site' }), deps());
equal([sameSite.status, redeemCalls], [403, 0], 'a sibling site (same-site) is still refused');
const fromWww = await login.handlePlatformLogin(post('ticket=short', { origin: 'https://www.tabitoedu.com' }), deps());
equal([fromWww.status, fromWww.headers.get('location'), redeemCalls], [303, failure('expired'), 0], 'the public origin still counts');
// Every other write (saving, submitting, logout) goes through requireSameOriginMutation with the configuration read at start.
const globalConfig = globalThis as typeof globalThis & { __tabitoPlatformLoginConfig?: unknown };
const write = (origin: string) => new Request('https://api.tabitoedu.com/payroll/api/users/logout', { method: 'POST', headers: { origin, 'sec-fetch-site': 'same-origin' } });
const allowed = (origin: string) => { try { store.requireSameOriginMutation(write(origin)); return true; } catch (error) { assert.equal((error as { status?: number }).status, 403); return false; } };
const savedGlobal = globalConfig.__tabitoPlatformLoginConfig;
globalConfig.__tabitoPlatformLoginConfig = { on: true, config: loginConfig };
equal(['https://api.tabitoedu.com', 'https://www.tabitoedu.com', 'https://evil.example', 'https://api.tabitoedu.com.evil.example'].map(allowed), [true, true, false, false], 'writes: platform and public origins only');
globalConfig.__tabitoPlatformLoginConfig = { on: false, reason: 'no config' };
equal(['https://api.tabitoedu.com', 'https://www.tabitoedu.com'].map(allowed), [false, true], 'writes without 一键进入: public origin only (as before)');
globalConfig.__tabitoPlatformLoginConfig = savedGlobal;
const get = await login.platformLoginMethodNotAllowed();
equal([get.status, get.headers.get('allow'), get.headers.get('x-content-type-options')], [405, 'POST', 'nosniff'], 'only POST');
const off = await click(ticketA, { config: () => ({ on: false as const, reason: 'disabled' as const }) });
equal([off.status, off.headers.get('location'), off.headers.get('set-cookie'), redeemCalls], [303, failure('unavailable'), null, 0], 'switched off → unavailable');
equal((await click('short')).headers.get('location'), failure('expired'), 'a malformed ticket → expired without asking the platform');
equal((await login.handlePlatformLogin(post(`ticket=${ticketA}&ticket=${ticketA}`), deps())).headers.get('location'), failure('expired'), 'two tickets → expired');
equal((await login.handlePlatformLogin(post(JSON.stringify({ ticket: ticketA }), { 'content-type': 'application/json' }), deps())).headers.get('location'), failure('expired'), 'not a form → expired');
equal(redeemCalls, 0, 'none of those reached the platform');
const unknown = await click(ticketA);
equal([unknown.headers.get('location'), unknown.headers.get('set-cookie'), unknown.headers.get('content-security-policy')?.includes("frame-ancestors 'none'")],
  [failure('expired'), null, true], 'redeem 0 rows → expired, with the usual headers');
for (const kind of ['unavailable', 'busy'] as const) {
  const response = await click(ticketA, { redeem: async () => ({ kind, reason: 'test' }) });
  equal([response.headers.get('location'), response.headers.get('set-cookie')], [failure(kind), null], `redeem ${kind} → ${kind}`);
}

// Mapped, active.
await store.savePlatformTeacherMapping(admin, { userId: 'user-teacher-wang', platformAccountId: 'acct-wang', platformDisplayName: '王老师', departmentKey: 'dept-special', checkUserId: 'user-manager-0001' });
const before = users();
const mappedClick = await click(issue({ accountId: 'acct-wang', displayName: '王老师', email: 'other@example.test', role: 'teacher' }));
equal([mappedClick.status, mappedClick.headers.get('location'), users()], [303, '/payroll#/', before], 'mapped → signed in, home, no account created');
equal(await sessionUser(mappedClick), 'user-teacher-wang', 'the cookie is a normal session for the mapped account');
equal(/HttpOnly; SameSite=Strict; Max-Age=86\d\d\d; .*Secure/.test(mappedClick.headers.get('set-cookie') ?? ''), true, 'same cookie as password login (24 h)');
equal(count("SELECT count(*) AS n FROM payroll_audit_logs WHERE action = 'auth.platform_login' AND subject_user_id = 'user-teacher-wang'"), 1, 'audited');
equal(count("SELECT count(*) AS n FROM payroll_audit_logs WHERE action LIKE 'profile.platform_name%' AND subject_user_id = 'user-teacher-wang'"), 0, 'same name → no name change');
equal(JSON.parse(String((sqlite.prepare("SELECT profile_json FROM payroll_users WHERE id = 'user-teacher-wang'").get() as { profile_json: string }).profile_json)).lastNameCn, '王', 'name untouched');

// Mapped, disabled.
sqlite.prepare(`INSERT INTO payroll_platform_teachers (user_id, platform_account_id, platform_display_name, department_key, check_user_id, auto_forecast,
  created_by_user_id, created_at, updated_by_user_id, updated_at) VALUES ('user-teacher-off', 'acct-off', '停用', 'dept-special', 'user-manager-0001', 1, 'user-admin-00001', ?, 'user-admin-00001', ?)`).run(now, now);
const disabled = await click(issue({ accountId: 'acct-off', displayName: '停用', email: 'off@example.test', role: 'teacher' }));
equal([disabled.headers.get('location'), disabled.headers.get('set-cookie')], [failure('disabled'), null], 'mapped to a disabled account → refused, no session');
equal(names.platformLoginMessage('disabled'), '工资账号已停用，请联系管理员。', 'message for it');

// Unmapped, new email → a new employee account with its 对应表 row.
const newTicket = issue({ accountId: 'acct-new', displayName: '欧阳晓晴', email: 'Nana@Example.test', role: 'teacher' });
const created = await click(newTicket);
equal([created.status, created.headers.get('location'), users()], [303, '/payroll#/profile/first-setting', before + 1], 'new account, sent to the first profile page');
const newId = await sessionUser(created);
const newUser = sqlite.prepare('SELECT * FROM payroll_users WHERE id = ?').get(newId) as Record<string, string | number>;
const newProfile = JSON.parse(String(newUser.profile_json));
equal([newUser.email, newUser.role, newUser.status, newUser.work_manager, newProfile.lastNameCn, newProfile.firstNameCn, newProfile.address, newProfile.tel],
  ['nana@example.test', 'employee', 'active', 0, '欧阳', '晓晴', '', ''], 'employee, active, name from the platform and nothing else');
const newMapping = sqlite.prepare('SELECT * FROM payroll_platform_teachers WHERE user_id = ?').get(newId) as Record<string, string | number>;
equal([newMapping.platform_account_id, newMapping.platform_display_name, newMapping.department_key, newMapping.check_user_id, newMapping.auto_forecast],
  ['acct-new', '欧阳晓晴', 'dept-teaching', 'user-manager-0001', 1], 'its 对应表 row with the configured defaults');
const createdAudit = sqlite.prepare("SELECT actor_user_id, detail_json FROM payroll_audit_logs WHERE action = 'user.platform_auto_create' AND subject_user_id = ?").get(newId) as { actor_user_id: string | null; detail_json: string };
equal([createdAudit.actor_user_id, Object.keys(JSON.parse(createdAudit.detail_json)).sort()], [null, ['checkUserId', 'departmentKey', 'platformAccountId', 'subjectUserId']], 'audited by the system, ids only');
await assert.rejects(store.loginUser('nana@example.test', 'a'.repeat(64)), (error: { status?: number }) => error.status === 401, 'password login impossible');
await assert.rejects(store.loginUser('nana@example.test', String(newUser.password_digest)), (error: { status?: number }) => error.status === 401, 'not even with the stored marker');
checks += 2;
await assert.rejects(store.requireSession(new Request('https://api.tabitoedu.com/payroll/api/salary-records', { headers: { cookie: cookieOf(created) } })),
  (error: { status?: number }) => error.status === 428, 'the profile gate holds the new account until name, address and contact are in');
checks += 1;
const newAccount = await store.getAccount(newId);
equal([newAccount.platformName, newAccount.passwordSet], ['欧阳晓晴', false], 'the account knows its platform name and that it has no password');
equal((await click(newTicket)).headers.get('location'), failure('expired'), 'the same ticket twice → expired');
const again = await click(issue({ accountId: 'acct-new', displayName: '欧阳晓晴', email: 'nana@example.test', role: 'teacher' }));
equal([await sessionUser(again), users()], [newId, before + 1], 'a second click signs in to the same account, no duplicate');
const newVersion = (await store.getAccount(newId)).updatedAt;
await store.adminResetPassword(admin, newId, 'b'.repeat(64), newVersion);
equal((await store.loginUser('nana@example.test', 'b'.repeat(64))).account.id, newId, 'an administrator can still set a password');
equal((await store.getAccount(newId)).passwordSet, true, 'then it has one');

// A platform administrator still gets an employee account.
const adminClick = await click(issue({ accountId: 'acct-boss', displayName: '司马光', email: 'boss@example.test', role: 'admin' }));
const bossId = await sessionUser(adminClick);
equal(sqlite.prepare('SELECT role, work_manager FROM payroll_users WHERE id = ?').get(bossId), { role: 'employee', work_manager: 0 }, 'platform admin → payroll employee');

// Unmapped, the email belongs to a payroll account → nothing happens until an administrator confirms.
const beforeConflict = users();
const conflict = await click(issue({ accountId: 'acct-zhang', displayName: '张三', email: 'ZHANG@example.test', role: 'teacher' }));
equal([conflict.headers.get('location'), conflict.headers.get('set-cookie'), users()], [failure('conflict'), null, beforeConflict], 'same email → conflict, no session, nothing created');
equal(count("SELECT count(*) AS n FROM payroll_platform_teachers WHERE platform_account_id = 'acct-zhang'"), 0, 'no 对应表 row');
const conflictAudit = sqlite.prepare("SELECT target_id, subject_user_id, detail_json FROM payroll_audit_logs WHERE action = 'auth.platform_login_conflict'").get() as Record<string, string>;
equal([conflictAudit.target_id, conflictAudit.subject_user_id, JSON.parse(conflictAudit.detail_json)],
  ['acct-zhang', 'user-teacher-zhang', { platformAccountId: 'acct-zhang', subjectUserId: 'user-teacher-zhang' }], 'conflict audited with both ids');
await click(issue({ accountId: 'acct-zhang', displayName: '张三', email: 'zhang@example.test', role: 'teacher' }));
const waiting = await store.listPlatformLoginConflicts(admin);
equal(waiting.map((item) => [item.platformAccountId, item.userId, item.userName, item.attempts, item.userMappedElsewhere]),
  [['acct-zhang', 'user-teacher-zhang', '张三', 2, false]], '「从平台进来、等你确认的」 lists it once');
await assert.rejects(store.listPlatformLoginConflicts({ ...admin, role: 'employee' as const }), (error: { status?: number }) => error.status === 403, 'administrators only');
checks += 1;
await store.savePlatformTeacherMapping(admin, { userId: 'user-teacher-zhang', platformAccountId: 'acct-zhang', departmentKey: 'dept-special', checkUserId: 'user-manager-0001' });
equal(await store.listPlatformLoginConflicts(admin), [], 'mapped → no longer waiting');
equal(await sessionUser(await click(issue({ accountId: 'acct-zhang', displayName: '张三', email: 'zhang@example.test', role: 'teacher' }))), 'user-teacher-zhang', 'then the click signs in');
equal(sqlite.prepare("SELECT platform_display_name FROM payroll_platform_teachers WHERE user_id = 'user-teacher-zhang'").get(), { platform_display_name: '张三' }, 'the 对应表 keeps the platform name current');

// No email; bad defaults.
const noEmail = await click(issue({ accountId: 'acct-nomail', displayName: '无邮箱', email: null, role: 'teacher' }));
equal([noEmail.headers.get('location'), users()], [failure('no-email'), beforeConflict], 'NULL email → refused, nothing created');
const setup = await click(issue({ accountId: 'acct-setup', displayName: '设置错', email: 'setup@example.test', role: 'teacher' }),
  { config: () => ({ on: true as const, config: { ...loginConfig, defaultCheckUserId: 'user-teacher-wang' } }) });
equal([setup.headers.get('location'), users()], [failure('setup'), beforeConflict], 'default 工作负责人 not a work manager → setup error, nothing created');
const setupDept = await click(issue({ accountId: 'acct-setup', displayName: '设置错', email: 'setup@example.test', role: 'teacher' }),
  { config: () => ({ on: true as const, config: { ...loginConfig, defaultDepartmentKey: 'dept-missing' } }) });
equal(setupDept.headers.get('location'), failure('setup'), 'unknown default department → setup error');

// ---- Names (John 2026-12-10「不要改名」「平台上的名字，不要改，两个平台都是」「新老师再做同步」) ----
const profileOf = (id: string) => JSON.parse(String((sqlite.prepare('SELECT profile_json FROM payroll_users WHERE id = ?').get(id) as { profile_json: string }).profile_json));
const nameOf = (id: string) => { const value = profileOf(id); return `${value.lastNameCn}/${value.firstNameCn}`; };
const syncAudits = (id: string, action = 'profile.platform_name_sync') => count('SELECT count(*) AS n FROM payroll_audit_logs WHERE action = ? AND subject_user_id = ?', action, id);
const save = async (id: string, lastNameCn: string, firstNameCn: string) => {
  const account = await store.getAccount(id);
  try {
    const saved = await store.saveProfile(id, { ...account.profile, lastNameCn, firstNameCn }, account.profileVersion);
    return `${saved.profile.lastNameCn}/${saved.profile.firstNameCn}`;
  } catch (error) {
    return (error as { status?: number }).status;
  }
};
const mappingOf = async (id: string) => (await store.listPlatformTeacherMappings(admin)).find((item) => item.userId === id);

// An account that existed before and was linked in the 对应表 keeps its own name, whatever the platform calls it.
const wangLogin = (displayName: string) => click(issue({ accountId: 'acct-wang', displayName, email: null, role: 'teacher' }));
for (const displayName of ['王 小明', '王小明明', '欧阳明', 'John', '王']) await wangLogin(displayName);
equal([nameOf('user-teacher-wang'), syncAudits('user-teacher-wang'), syncAudits('user-teacher-wang', 'profile.platform_name_incomplete')],
  ['王/老师', 0, 0], 'linked existing account: never synced, never flagged');
equal([(await mappingOf('user-teacher-wang'))?.platformDisplayName, (await mappingOf('user-teacher-wang'))?.nameIncomplete], ['王', false], 'the 对应表 still shows the platform name of the last click');
equal((await store.getAccount('user-teacher-wang')).platformName, null, 'the account does not follow it');
equal([await save('user-teacher-wang', '王', '大明'), await save('user-teacher-wang', '王', '老师')], ['王/大明', '王/老师'], 'its name stays the teacher\'s own to edit');
// 森川 (platform 「森川」, payroll 「森川健」) and an administrator with a nickname on the platform (「John」, payroll 林一鸣), both linked
// by an administrator.
await store.savePlatformTeacherMapping(admin, { userId: 'user-teacher-mori', platformAccountId: 'acct-mori', platformDisplayName: '森川', departmentKey: 'dept-special', checkUserId: 'user-manager-0001' });
const mori = await click(issue({ accountId: 'acct-mori', displayName: '森川', email: null, role: 'teacher' }));
equal([await sessionUser(mori), nameOf('user-teacher-mori'), syncAudits('user-teacher-mori'), syncAudits('user-teacher-mori', 'profile.platform_name_incomplete'), (await mappingOf('user-teacher-mori'))?.nameIncomplete],
  ['user-teacher-mori', '森川/健', 0, 0, false], 'existing 森川健 under platform 「森川」: kept, not flagged');
// An administrator's own row, written by that administrator, so created_by_user_id = user_id, like a row the
// platform login writes for an account it opens. Only the user.platform_auto_create audit row tells them apart.
sqlite.prepare(`INSERT INTO payroll_platform_teachers (user_id, platform_account_id, platform_display_name, department_key, check_user_id, auto_forecast,
  created_by_user_id, created_at, updated_by_user_id, updated_at) VALUES ('user-admin-nick', 'acct-nick', 'John', 'dept-special', 'user-manager-0001', 0, 'user-admin-nick', ?, 'user-admin-nick', ?)`).run(now, now);
sqlite.prepare(`INSERT INTO payroll_audit_logs (id, actor_user_id, action, target_type, target_id, detail_json, subject_user_id, business_month, created_at)
  VALUES ('audit-nick-mapping', 'user-admin-nick', 'admin.platform_teacher_save', 'platform_teacher', 'user-admin-nick', '{"subjectUserId":"user-admin-nick"}', 'user-admin-nick', NULL, ?)`).run(now);
const nick = await click(issue({ accountId: 'acct-nick', displayName: 'John', email: null, role: 'admin' }));
await click(issue({ accountId: 'acct-nick', displayName: '林 文', email: null, role: 'admin' }));
await click(issue({ accountId: 'acct-nick', displayName: 'John', email: null, role: 'admin' }));
equal([await sessionUser(nick), nameOf('user-admin-nick'), syncAudits('user-admin-nick'), (await store.getAccount('user-admin-nick')).platformName, (await mappingOf('user-admin-nick'))?.platformDisplayName],
  ['user-admin-nick', '林/一鸣', 0, null, 'John'], '「John」 → 林一鸣 stays 林一鸣, also after a Chinese platform name');
equal(await save('user-teacher-zhang', '张', '小三'), '张/小三', 'linked after a conflict: the name is free too');
equal(await save('user-teacher-free', '新', '名字'), '新/名字', 'no link: the name is free');
equal((await store.getAccount('user-teacher-free')).platformName, null, 'and the account has no platform name');

// An account the platform login opened (a new teacher) follows the platform name: synced on every click, locked in the profile.
const syncLogin = (displayName: string) => click(issue({ accountId: 'acct-sync', displayName, email: 'sync@example.test', role: 'teacher' }));
const syncId = await sessionUser(await syncLogin('王老师'));
sqlite.prepare('UPDATE payroll_users SET profile_json = json_patch(profile_json, ?) WHERE id = ?').run(JSON.stringify(fullProfile), syncId);
equal([nameOf(syncId), syncAudits(syncId), (await store.getAccount(syncId)).platformName], ['王/老师', 0, '王老师'], 'opened with the platform name, and follows it');
await syncLogin('王 小明');
equal([nameOf(syncId), syncAudits(syncId), profileOf(syncId).address], ['王/小明', 1, '东京都'], 'different → synced (split at the space), rest of the profile kept');
sqlite.prepare("UPDATE payroll_users SET profile_json = json_set(profile_json, '$.lastNameCn', '王小', '$.firstNameCn', '明') WHERE id = ?").run(syncId);
await syncLogin('王小明');
equal([nameOf(syncId), syncAudits(syncId)], ['王小/明', 1], 'same characters, own split → untouched');
await syncLogin('王小明明');
equal(nameOf(syncId), '王小/明明', 'the old surname is kept when it is a prefix');
await syncLogin('欧阳明');
equal(nameOf(syncId), '欧阳/明', 'compound surname');
await syncLogin('陈大文');
equal(nameOf(syncId), '陈/大文', 'otherwise the first character');
await syncLogin('山田・太郎');
equal([nameOf(syncId), syncAudits(syncId)], ['山田/太郎', 5], 'split at 「・」; each change audited');
equal(JSON.parse(String((sqlite.prepare("SELECT detail_json FROM payroll_audit_logs WHERE action = 'profile.platform_name_sync' AND subject_user_id = ? LIMIT 1").get(syncId) as { detail_json: string }).detail_json)),
  { subjectUserId: syncId, platformAccountId: 'acct-sync' }, 'sync audit: ids only');
equal([(await mappingOf(syncId))?.platformDisplayName, (await store.getAccount(syncId)).platformName], ['山田・太郎', '山田・太郎'], '对应表 and account follow the platform name');
equal(await save(syncId, '山', '田太郎'), '山/田太郎', 'new teacher: the split may move');
equal(await save(syncId, '山田', '花子'), 400, 'new teacher: other characters are refused');
await assert.rejects(store.saveProfile(syncId, { ...(await store.getAccount(syncId)).profile, lastNameCn: '李', firstNameCn: '四' }, (await store.getAccount(syncId)).profileVersion),
  (error: Error) => error.message === names.platformNameRule('山田・太郎'), 'with the rule as the message');
checks += 1;
// One name for new teachers whatever the script: a Latin platform name is synced and locks too.
await syncLogin('Tom');
equal([nameOf(syncId), syncAudits(syncId), await save(syncId, '汤', '姆')], ['T/om', 6, 400], 'Latin platform name → synced and locked');
await syncLogin('汤 姆');
equal([nameOf(syncId), syncAudits(syncId)], ['汤/姆', 7], 'and back to Chinese → synced');
// What makes an account a new teacher's is the auto-create audit row, nothing else: a password set later changes nothing,
await click(issue({ accountId: 'acct-new', displayName: '欧阳 菲', email: 'nana@example.test', role: 'teacher' }));
equal([nameOf(newId), syncAudits(newId)], ['欧阳/菲', 1], 'a new teacher with a password set by an administrator still follows the platform name');
// and the platform account moved to an existing account (row deleted, re-linked) does not make that account follow it.
await store.deletePlatformTeacherMapping(admin, syncId);
equal([(await store.getAccount(syncId)).platformName, await save(syncId, '李', '四')], [null, '李/四'], 'unlinked: the name is free');
await store.savePlatformTeacherMapping(admin, { userId: 'user-teacher-free', platformAccountId: 'acct-sync', departmentKey: 'dept-special', checkUserId: 'user-manager-0001' });
equal([await sessionUser(await syncLogin('赵 六')), nameOf('user-teacher-free'), syncAudits('user-teacher-free'), (await store.getAccount('user-teacher-free')).platformName],
  ['user-teacher-free', '新/名字', 0, null], 'platform account re-linked to an existing account → its name stays');
// A new teacher whose platform name became incomplete (only the surname): the payroll name is kept and flagged.
const moriNew = await sessionUser(await click(issue({ accountId: 'acct-mori-new', displayName: '森川 健', email: 'mori-new@example.test', role: 'teacher' })));
sqlite.prepare('UPDATE payroll_users SET profile_json = json_patch(profile_json, ?) WHERE id = ?').run(JSON.stringify(fullProfile), moriNew);
await click(issue({ accountId: 'acct-mori-new', displayName: '森川', email: 'mori-new@example.test', role: 'teacher' }));
const moriNewRow = await mappingOf(moriNew);
equal([nameOf(moriNew), syncAudits(moriNew), syncAudits(moriNew, 'profile.platform_name_incomplete'), moriNewRow?.nameIncomplete, moriNewRow?.payrollName, moriNewRow?.platformDisplayName],
  ['森川/健', 0, 1, true, '森川健', '森川'], 'incomplete platform name → payroll name kept, flagged in the audit and the 对应表');
equal(await save(moriNew, '森', '川健'), '森/川健', 'incomplete platform name: the payroll name\'s split may move');
equal(await save(moriNew, '森', '川'), 400, 'incomplete platform name: not shortened to the platform name either');
equal(await save(moriNew, '森川', '太'), 400, 'incomplete platform name: other characters refused');
// A one-character platform name: the new account gets it as the surname and can add the given name.
const single = await click(issue({ accountId: 'acct-single', displayName: '王', email: 'single@example.test', role: 'teacher' }));
const singleId = await sessionUser(single);
equal(nameOf(singleId), '王/', 'one character → surname only');
const singleAccount = await store.getAccount(singleId);
await store.saveProfile(singleId, { ...singleAccount.profile, lastNameCn: '王', firstNameCn: '一', address: '东京都', tel: '000' }, singleAccount.profileVersion);
equal(nameOf(singleId), '王/一', 'and can complete the name');
await click(issue({ accountId: 'acct-single', displayName: '王', email: 'single@example.test', role: 'teacher' }));
equal([nameOf(singleId), syncAudits(singleId, 'profile.platform_name_incomplete')], ['王/一', 1], 'then it is an incomplete platform name: kept, flagged');

sqlite.close();
rmSync(dataDir, { recursive: true, force: true });
console.log(`platform-login self-check: ${checks} checks passed`);
