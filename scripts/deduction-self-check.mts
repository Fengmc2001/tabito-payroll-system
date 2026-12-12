// Run from the repo root with node --import tsx scripts/deduction-self-check.mts.
// All users, sessions and payroll records are created in a disposable SQLite database.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { createRecord, monthlySettlement, type AccountRole, type MonthlyDeduction, type SalaryRecord } from '../app/lib/payroll';
import type { SessionActor } from '../app/lib/server/payroll-store';

const dataDir = mkdtempSync(path.join(tmpdir(), 'payroll-deduction-'));
const origin = 'https://payroll.example.test';
process.env.PAYROLL_DATA_DIR = dataDir;
process.env.PAYROLL_PUBLIC_ORIGIN = origin;
process.env.PAYROLL_PLATFORM_LOGIN_CONFIG = path.join(dataDir, 'no-platform-login.json');
process.env.PAYROLL_LESSON_FORECAST_CONFIG = path.join(dataDir, 'no-lesson-forecast.json');
process.env.PAYROLL_PLATFORM_SUBSIDY_CONFIG = path.join(dataDir, 'no-platform-subsidy.json');
const db = new Database(path.join(dataDir, 'payroll.sqlite'));
const now = new Date().toISOString();
const month = '2026-11';
let checks = 0;
function equal(actual: unknown, expected: unknown, message: string) {
  assert.deepEqual(actual, expected, message);
  checks++;
}

function user(role: AccountRole, suffix = ''): SessionActor {
  const userId = 'test-user-' + role + suffix;
  const email = userId + '@example.test';
  const profile = { lastNameCn: '测', firstNameCn: '试', address: '东京', tel: '000', birthday: '1990-01-01',
    idType: 'passport', bankType: 'jp-bank', bankName: '测试银行', bankAccountNumber: '0000000', bankAccountHolder: 'TEST' };
  db.prepare(`INSERT INTO payroll_users (id,email,password_digest,profile_json,role,status,work_manager,created_at,updated_at)
    VALUES (?,?,'test',?,?,'active',?,?,?)`).run(userId, email, JSON.stringify(profile), role, Number(role === 'reviewer'), now, now);
  const token = randomUUID();
  const expiresAt = Date.now() + 60_000;
  db.prepare('INSERT INTO payroll_sessions (token,user_id,expires_at,created_at) VALUES (?,?,?,?)')
    .run(createHash('sha256').update(token).digest('hex'), userId, expiresAt, now);
  return { token, userId, email, role, status: 'active', expiresAt };
}

try {
  const migrations = readdirSync('drizzle').filter(name => name.endsWith('.sql')).sort();
  const migrate = (name: string) => db.exec(readFileSync(path.join('drizzle', name), 'utf8'));
  migrations.filter(name => name < '0010').forEach(migrate);
  const admin = user('admin');
  const teacher = user('employee');
  const other = user('employee', '-other');
  const reviewer = user('reviewer');
  const store = await import('../app/lib/server/payroll-store');
  const { PATCH } = await import('../app/api/monthly-deductions/route');
  const { GET: proxyGet } = await import('../app/api/staff/payroll/records/route');
  const { GET: reviewGet } = await import('../app/api/review/salary-records/route');
  const { GET: salaryGet } = await import('../app/api/salary-records/route');
  const request = (actor: SessionActor, route: string, body?: unknown) => new Request(origin + route, {
    method: body === undefined ? 'GET' : 'PATCH',
    headers: { authorization: 'Bearer ' + actor.token, origin, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const proxy = (actor: SessionActor) => proxyGet(request(actor, `/api/staff/payroll/records?userId=${teacher.userId}&month=${month}`));
  const base = { userId: teacher.userId, month, currency: 'JPY', amount: 12000, reason: '  年金  ', expectedUpdatedAt: null };
  const patch = (fields: Record<string, unknown> = {}, actor = admin) =>
    PATCH(request(actor, '/api/monthly-deductions', { ...base, ...fields }));
  const updated = async (response: Response) => {
    equal(response.status, 200, 'successful PATCH');
    return (await response.json() as { deduction: MonthlyDeduction }).deduction;
  };
  const sheet = async (actor = admin, scope = 'all') =>
    (await store.getStaffTransferSheet(actor, month, scope)).find(r => r.user.id === teacher.userId)!;

  // Upgrading an existing database never fabricates a deduction or breaks sign-in.
  equal((await store.getAccount(teacher.userId)).monthlyDeductions, [], 'old installation stays readable');
  equal((await patch()).status, 503, 'unmigrated database refuses writes');
  migrations.filter(name => name >= '0010').forEach(migrate);
  for (const actor of [teacher, reviewer]) equal((await patch({}, actor)).status, 403, 'only administrators can edit');
  for (const actor of [teacher, reviewer]) {
    equal((await patch({ userId: actor.userId }, actor)).status, 403, 'only administrators can adjust their own pay');
  }
  equal((await patch({ userId: 'user-not-found' })).status, 404, 'target must exist');
  db.prepare("UPDATE payroll_users SET status = 'disabled' WHERE id = ?").run(other.userId);
  equal((await patch({ userId: other.userId })).status, 409, 'disabled accounts remain read-only');
  db.prepare("UPDATE payroll_users SET status = 'active' WHERE id = ?").run(other.userId);
  equal((await patch({ expectedUpdatedAt: undefined })).status, 400, 'missing version');
  equal((await patch({ month: '2026-13' })).status, 400, 'invalid month');
  equal((await patch({ currency: 'USD' })).status, 400, 'invalid currency');
  for (const amount of [-1, 0, 0.5, 1_000_000_000, '300', true, null]) {
    equal((await patch({ amount })).status, 400, 'invalid amount or no deduction to remove');
  }
  for (const reason of ['', ' \n ', '超'.repeat(301), 1, null]) {
    equal((await patch({ reason })).status, 400, 'nonblank reason required, maximum 300');
  }
  // The business row and audit log must succeed or fail together.
  db.exec(`CREATE TRIGGER test_audit_failure BEFORE INSERT ON payroll_audit_logs
    WHEN NEW.target_type = 'monthly_deduction' BEGIN SELECT RAISE(ABORT, 'test audit failure'); END`);
  await assert.rejects(store.setMonthlyDeduction(admin, base), /test audit failure/);
  db.exec('DROP TRIGGER test_audit_failure');
  equal((await store.getAccount(teacher.userId)).monthlyDeductions, [], 'failed audit rolls back deduction');

  const creates = await Promise.all([patch(), patch()]);
  equal(creates.map(r => r.status).sort(), [200, 409], 'only one concurrent creator wins');
  const first = await updated(creates.find(r => r.ok)!);
  equal(first.reason, '年金', 'trimmed reason');
  const account = await store.getAccount(teacher.userId);
  equal([account.salaryRecords, account.monthlyDeductions], [[], [first]], 'pre-declaration deduction without any claim');
  equal((await store.getAccount(other.userId)).monthlyDeductions, [], 'other employee is unaffected');
  equal(await (await proxy(admin)).json(), { records: [], deduction: first }, 'admin can edit before the first claim');
  equal(await (await salaryGet(request(teacher, '/api/salary-records'))).json(),
    { records: [], monthlyDeductions: [first] }, 'employee refresh includes the deduction');
  equal((await proxy(reviewer)).status, 403, 'reviewer cannot access proxy deductions');
  equal(await (await reviewGet(request(admin, '/api/review/salary-records'))).json(),
    { items: [], monthlyDeductions: [first] }, 'admin review sees the independent adjustment');
  equal(await (await reviewGet(request(reviewer, '/api/review/salary-records'))).json(), { items: [] }, 'reviewer sees no deduction reasons');
  equal((await sheet()).deduction, first, 'transfer summary includes a deduction before the first claim');
  equal((await store.getStaffEmployeeDetail(admin, teacher.userId)).monthlySummaries[0].recordCount, 0, 'month exists without wages');

  const submit = (owner: SessionActor, rate: number, currency: 'JPY' | 'CNY' = 'JPY', workMonth = month) =>
    store.saveProxySalaryRecord(admin, owner.userId, {
      ...createRecord(owner.userId), workDate: workMonth + '-15', departmentKey: 'dept-special',
      checkUserId: reviewer.userId, workContent: '物理课', memo: '准备教材', applyType: 6, currency, rate,
    }, true);
  const approve = (r: SalaryRecord) => store.reviewSalaryRecord(reviewer, r.id, 'approve', '已核对', r.updatedAt);
  const firstClaim = await submit(teacher, 5000);
  equal((await sheet()).approvedAmounts, { JPY: 0, CNY: 0 }, 'pending claim never offsets a deduction');
  await approve(firstClaim);
  await approve(await submit(teacher, 400));
  await approve(await submit(teacher, 500, 'CNY'));
  await approve(await submit(teacher, 3000, 'JPY', '2026-12'));
  await approve(await submit(other, 2000));
  const totals = await sheet();
  equal(totals.approvedAmounts, { JPY: 0, CNY: 500 }, 'deduction capped at eligible currency gross');
  equal(monthlySettlement(totals.records!, first).remaining, 6600, 'remaining balance is separate from payments');
  const audit = await store.getAuditOverview(admin, { year: '2026', month });
  equal(audit.monthSummary.approvedAmounts, { JPY: 2000, CNY: 500 }, 'no cross-employee deduction');
  equal(audit.yearSummary.approvedAmounts, { JPY: 5000, CNY: 500 }, 'no rollover across months');
  equal(audit.yearSummary.deductionAmounts, { JPY: 5400, CNY: 0 }, 'only applied portion counted');
  equal(audit.departmentSummaries[0].approvedAmounts, { JPY: 7400, CNY: 500 }, 'department reports original gross');
  equal((await sheet(reviewer)).deduction, undefined, 'reviewer without full access does not see the deduction');
  db.prepare('INSERT INTO payroll_access_grants (viewer_user_id, subject_user_id, created_by, created_at) VALUES (?, ?, ?, ?)')
    .run(reviewer.userId, teacher.userId, admin.userId, now);
  equal((await sheet(reviewer, 'granted')).approvedAmounts, { JPY: 0, CNY: 500 }, 'full employee access shows net');
  const assigned = await sheet(reviewer, 'assigned');
  equal([assigned.approvedAmounts, assigned.deduction], [{ JPY: 5400, CNY: 500 }, undefined], 'assigned-only scope stays gross');

  const additional = await approve(await submit(teacher, 10000));
  equal((await sheet()).approvedAmounts, { JPY: 3400, CNY: 500 }, 'later same-month approval offsets remaining balance once');
  const staff = (await store.listStaffEmployees(admin)).find(u => u.id === teacher.userId)!;
  equal(staff.submittedAmounts, { JPY: 18400, CNY: 500 }, 'lifetime claims remain gross');
  equal(staff.approvedAmounts, { JPY: 6400, CNY: 500 }, 'lifetime approved includes monthly adjustment once');
  const snapshot = () => db.prepare('SELECT * FROM payroll_salary_records ORDER BY id').all();
  const originals = snapshot();
  const edit = { amount: 200, currency: 'CNY', reason: '保险', expectedUpdatedAt: first.updatedAt };
  const responses = await Promise.all([patch(edit), patch(edit)]);
  equal(responses.map(r => r.status).sort(), [200, 409], 'only one concurrent edit wins');
  const edited = await updated(responses.find(r => r.ok)!);
  equal((await sheet()).approvedAmounts, { JPY: 15400, CNY: 300 }, 'switching currency replaces the sole deduction');
  equal((await patch({ ...edit, amount: 0 })).status, 409, 'stale removal refused');
  equal((await patch({ amount: 0, expectedUpdatedAt: edited.updatedAt, reason: ' ' })).status, 400, 'removal requires a reason');
  const removed = await updated(await patch({ amount: 0, expectedUpdatedAt: edited.updatedAt, reason: '已另行缴纳' }));
  equal([removed.amount, removed.currency], [0, 'CNY'], 'removal preserves the prior currency');
  equal((await sheet()).approvedAmounts, { JPY: 15400, CNY: 500 }, 'removal restores original payout');
  equal((await store.getAccount(teacher.userId)).monthlyDeductions, [], 'removed item hidden on employee account');
  equal((await (await proxy(teacher)).json() as { deduction: unknown }).deduction, null, 'removed item hidden on employee refresh');
  equal((await (await proxy(admin)).json() as { deduction: unknown }).deduction, removed, 'admin retains removal version');
  equal((await patch()).status, 409, 'stale create cannot resurrect a cancelled item');
  const logs = (await store.listAuditLogs(admin)).filter(log => log.targetType === 'monthly_deduction');
  equal(logs.map(l => [l.actorUserId, l.businessMonth, l.detail.previousAmount, l.detail.amount, l.detail.reason]), [
    [admin.userId, month, 200, 0, '已另行缴纳'], [admin.userId, month, 12000, 200, '保险'], [admin.userId, month, 0, 12000, '年金'],
  ], 'only successful changes are audited');
  await updated(await patch({ expectedUpdatedAt: removed.updatedAt, amount: 999_999_999 }));
  equal(db.prepare('SELECT count(*) FROM payroll_monthly_deductions').pluck().get(), 1, 'single row per employee and month');
  equal(snapshot(), originals, 'independent edits preserve every salary field and version');
  await store.voidSalaryRecord(admin, additional.id, additional.updatedAt, '测试作废', true);
  equal((await sheet()).approvedAmounts, { JPY: 0, CNY: 500 }, 'voiding a claim never makes pay negative');

  const self = { userId: admin.userId, amount: 1500, reason: '本人年金' };
  const selfSummary = async () => (await store.getStaffTransferSheet(admin, month, 'all')).find(r => r.user.id === admin.userId)!;
  equal((await patch({ ...self, reason: ' ' })).status, 400, 'self deduction still requires a reason');
  const own = await updated(await patch(self));
  equal((await store.getAccount(admin.userId)).monthlyDeductions, [own], 'the administrator can preset a personal deduction');
  equal((await selfSummary()).deduction, own, 'personal adjustment appears before any wages');
  equal((await patch(self)).status, 409, 'self adjustment respects the saved version');
  const ownClaim = await submit(admin, 15000);
  equal([ownClaim.source, ownClaim.createdByUserId, ownClaim.submittedByUserId, ownClaim.status],
    ['self', admin.userId, admin.userId, 2], 'self filing from the picker still needs review and identifies its owner');
  await approve(ownClaim);
  equal((await selfSummary()).approvedAmounts, { JPY: 13500, CNY: 0 }, 'admin payout subtracts the personal deduction once');
  const ownEdit = await updated(await patch({ ...self, amount: 1000, expectedUpdatedAt: own.updatedAt }));
  equal((await selfSummary()).approvedAmounts, { JPY: 14000, CNY: 0 }, 'admin edit replaces the original amount');
  equal((await sheet()).approvedAmounts, { JPY: 0, CNY: 500 }, 'another employee is unaffected');
  await updated(await patch({ ...self, amount: 0, expectedUpdatedAt: ownEdit.updatedAt, reason: '已另行缴纳' }));
  equal((await selfSummary()).approvedAmounts, { JPY: 15000, CNY: 0 }, 'admin removal restores original payout');
  equal((await store.getAccount(admin.userId)).monthlyDeductions, [], 'cancelled self deduction stays hidden');
  const ownLogs = (await store.listAuditLogs(admin)).filter(log => log.targetType === 'monthly_deduction' && log.detail.subjectUserId === admin.userId);
  equal(ownLogs.map(log => [log.actorUserId, log.detail.amount]),
    [[admin.userId, 0], [admin.userId, 1000], [admin.userId, 1500]], 'self adjustments keep the actor and subject in the audit history');

  const draft = await store.saveProxySalaryRecord(admin, admin.userId, {
    ...createRecord(admin.userId), workDate: month + '-16', departmentKey: 'dept-teaching', checkUserId: reviewer.userId,
    workContent: '授课', applyType: 2, currency: 'JPY', rate: 1000, amount: 1,
    includeTravel: true, includeSubsidies: true, travelStart: '新宿', travelEnd: '中野', travelFee: 400,
  }, false);
  equal((await store.getTravelDefaults(admin, admin.userId, 'JPY'))?.travelFee, 400, 'self draft supplies the travel default');
  const submitted = await store.saveProxySalaryRecord(admin, admin.userId, { ...draft, travelFee: 500 }, true);
  equal((await store.getTravelDefaults(admin, admin.userId, 'JPY'))?.travelFee, 500, 'direct self submission remembers the final edited fare');
  equal(submitted.status, 2, 'editing and submitting a self draft keeps it pending approval');
  await assert.rejects(store.saveProxySalaryRecord(admin, admin.userId, submitted, false), /已提交/);
  const protectedDraft = await store.saveProxySalaryRecord(admin, admin.userId,
    { ...draft, id: createRecord(admin.userId).id }, false);
  for (const source of ['platform-subsidy', 'lesson-forecast']) {
    db.prepare("UPDATE payroll_salary_records SET data_json = json_set(data_json, '$.source', ?) WHERE id = ?").run(source, protectedDraft.id);
    const auto = await store.getSalaryRecord(admin.userId, protectedDraft.id);
    await assert.rejects(store.saveProxySalaryRecord(admin, admin.userId, { ...auto, rate: 2000 }, true), /平台使用补贴|课时预报/);
    await assert.rejects(store.deleteProxySalaryRecord(admin, admin.userId, auto.id, auto.updatedAt), /平台使用补贴|课时预报/);
    checks += 2;
  }
  console.log(`Monthly deduction self-check passed: ${checks} checks`);
} finally {
  db.close();
  rmSync(dataDir, { recursive: true, force: true });
}
