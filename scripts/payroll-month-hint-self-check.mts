// node --import tsx scripts/payroll-month-hint-self-check.mts
// Exercise the real routes with a simulated clock and a disposable local database.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { mock } from 'node:test';
import Database from 'better-sqlite3';

const dataDir = mkdtempSync(path.join(tmpdir(), 'payroll-month-hint-'));
const origin = 'https://payroll.example.test';
process.env.PAYROLL_DATA_DIR = dataDir;
process.env.PAYROLL_PUBLIC_ORIGIN = origin;
process.env.PAYROLL_PLATFORM_LOGIN_CONFIG = path.join(dataDir, 'no-login.json');
process.env.PAYROLL_LESSON_FORECAST_CONFIG = path.join(dataDir, 'no-lessons.json');
process.env.PAYROLL_PLATFORM_SUBSIDY_CONFIG = path.join(dataDir, 'no-subsidy.json');
const db = new Database(path.join(dataDir, 'payroll.sqlite'));
let checks = 0;
function equal(actual: unknown, expected: unknown, message: string) {
  assert.deepEqual(actual, expected, message);
  checks++;
}

try {
  for (const file of readdirSync('drizzle').filter(f => f.endsWith('.sql')).sort()) {
    db.exec(readFileSync(path.join('drizzle', file), 'utf8'));
  }
  const { POST } = await import('../app/api/users/payroll-month-hint/route');
  const { GET: readAccount } = await import('../app/api/users/route');
  const { GET: readSalary } = await import('../app/api/salary-records/route');
  const start = '2026-12-01T00:00:00+09:00';
  mock.timers.enable({ apis: ['Date'], now: Date.parse(start) });
  const at = (time: string) => mock.timers.setTime(Date.parse(time));
  const profile = JSON.stringify({ lastNameCn: '测', firstNameCn: '试', address: '东京', tel: '000' });
  for (const id of ['teacher', 'admin']) {
    db.prepare(`INSERT INTO payroll_users (id,email,password_digest,profile_json,role,status,created_at,updated_at)
      VALUES (?,?,'test',?,?,'active',?,?)`).run(id, id + '@example.test', profile, id === 'admin' ? 'admin' : 'employee', start, start);
  }
  const session = (userId: string, expiresAt = Date.parse('2027-03-01T00:00:00+09:00')) => {
    const token = randomUUID();
    db.prepare('INSERT INTO payroll_sessions (token,user_id,expires_at,created_at) VALUES (?,?,?,?)')
      .run(createHash('sha256').update(token).digest('hex'), userId, expiresAt, start);
    return token;
  };
  const phone = session('teacher');
  const desktop = session('teacher');
  const admin = session('admin');
  const dec = { userId: 'teacher', month: '2026-12' };
  const jan = { ...dec, month: '2027-01' };
  const send = (token: string, input: unknown, from = origin) => POST(new Request(origin + '/api/users/payroll-month-hint', {
    method: 'POST', headers: { origin: from, cookie: 'xly_payroll_session=' + token, 'content-type': 'application/json' },
    body: typeof input === 'string' ? input : JSON.stringify(input),
  }));
  const hint = async (token: string, input: typeof dec) => {
    const response = await send(token, input);
    assert.equal(response.status, 200);
    return await response.json() as { show: boolean; month: string };
  };
  const markers = () => db.prepare("SELECT updated_by AS userId, value AS month FROM payroll_settings WHERE key GLOB 'payroll_month_hint:*' ORDER BY userId").all();
  const users = () => db.prepare('SELECT * FROM payroll_users ORDER BY id').all();
  const sessions = () => db.prepare('SELECT * FROM payroll_sessions ORDER BY token').all();
  const userBefore = users();
  const sessionsBefore = sessions();
  equal(await hint(phone, dec), { show: false, month: dec.month }, 'first day');
  at('2026-12-03T14:59:59.999Z');
  equal(await hint(phone, dec), { show: false, month: dec.month }, 'last millisecond of day three in Tokyo');
  at('2026-12-03T15:00:00Z');
  for (const invalid of ['{', null, {}, { ...dec, userId: '' }, { ...dec, month: 12 }, { ...dec, month: '2026-13' }]) {
    equal((await send(phone, invalid)).status, 400, 'missing or invalid input');
  }
  equal((await send('', dec)).status, 401, 'signed out');
  equal((await send(session('teacher', Date.now()), dec)).status, 401, 'expired session');
  equal((await send(admin, dec)).status, 403, 'even an administrator cannot consume another user’s hint');
  equal((await send(phone, dec, 'https://other.example.test')).status, 403, 'other origin');
  equal(await hint(phone, jan), { show: false, month: dec.month }, 'future request cannot pre-claim');
  const headers = { authorization: 'Bearer ' + desktop };
  equal((await readAccount(new Request(origin + '/api/users', { headers }))).status, 200, 'account refresh');
  equal((await readSalary(new Request(origin + '/api/salary-records', { headers }))).status, 200, 'salary refresh');
  equal(markers(), [], 'background refreshes and rejected requests consume nothing');
  const concurrent = await Promise.all([phone, desktop, phone, desktop].map(token => hint(token, dec)));
  equal(concurrent.filter(r => r.show && r.month === dec.month).length, 1, 'one winner across devices at 00:00 JST on the fourth');
  equal(await hint(desktop, dec), { show: false, month: dec.month }, 'same month replay');
  equal(await hint(admin, { ...dec, userId: 'admin' }), { show: true, month: dec.month }, 'independent users');
  at('2026-12-31T15:00:00Z');
  equal(await hint(phone, dec), { show: false, month: jan.month }, 'previous month request after year rollover');
  equal(await hint(phone, jan), { show: false, month: jan.month }, 'no reminder on New Year’s Day');
  at('2027-01-03T15:00:00Z');
  equal(await hint(desktop, jan), { show: true, month: jan.month }, 'new month eligible on the fourth in Japan');
  equal(await hint(phone, jan), { show: false, month: jan.month }, 'January replay');
  equal(markers(), [{ userId: 'admin', month: dec.month }, jan], 'one marker per user, latest month only');
  equal(users(), userBefore, 'profile and login fields preserved');
  equal(sessions(), sessionsBefore, 'no valid session changed');
  console.log(`Payroll month hint self-check passed: ${checks} checks`);
} finally {
  mock.timers.reset();
  db.close();
  rmSync(dataDir, { recursive: true, force: true });
}
