// Run from the repo root with node --import tsx scripts/deduction-self-check.mts.
// All users, sessions and payroll records are created in a disposable SQLite database.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { cloneAsDraft, createRecord, netSalary, type AccountRole, type SalaryRecord } from '../app/lib/payroll';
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

function user(role: AccountRole): SessionActor {
  const userId = 'test-user-' + role;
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
  for (const name of readdirSync('drizzle').filter(name => name.endsWith('.sql')).sort()) {
    db.exec(readFileSync(path.join('drizzle', name), 'utf8'));
  }
  const admin = user('admin');
  const teacher = user('employee');
  const reviewer = user('reviewer');
  const store = await import('../app/lib/server/payroll-store');
  const { PATCH } = await import('../app/api/salary-records/[id]/deduction/route');
  const patch = (r: SalaryRecord, body: unknown, actor = admin) => PATCH(
    new Request(`${origin}/api/salary-records/${r.id}/deduction`, {
      method: 'PATCH', headers: { authorization: 'Bearer ' + actor.token, origin, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }), { params: Promise.resolve({ id: r.id }) },
  );
  const change = (r: SalaryRecord, amount: unknown, reason: unknown, actor = admin) =>
    patch(r, { expectedUpdatedAt: r.updatedAt, amount, reason }, actor);
  const updated = async (response: Response): Promise<SalaryRecord> => {
    equal(response.status, 200, 'successful PATCH');
    return (await response.json() as { record: SalaryRecord }).record;
  };
  const fixture = {
    ...createRecord(teacher.userId), workDate: month + '-15', departmentKey: 'dept-special',
    checkUserId: reviewer.userId, workContent: '物理课', memo: '准备教材',
    startTime: '10:00', endTime: '12:00', rate: 5000,
    deduction: { amount: 100, reason: '草稿字段应忽略' },
  };
  const draft = await store.saveSalaryRecord(teacher.userId, fixture);
  equal(draft.deduction, undefined, 'self-service cannot set a deduction');
  equal((await change(draft, 50, '保险')).status, 409, 'draft');
  const [pending] = await store.applySalaryRecords(teacher.userId, month);
  equal((await change(pending, 50, '保险')).status, 409, 'pending');
  const approved = await store.reviewSalaryRecord(reviewer, pending.id, 'approve', '已核对', pending.updatedAt);
  equal(netSalary(approved), 10000, 'previously approved records default to gross');
  for (const actor of [teacher, reviewer]) {
    equal((await change(approved, 100, '保险', actor)).status, 403, 'admin only');
  }
  equal((await patch(approved, { amount: 500, reason: '保险' })).status, 400, 'version required');
  equal((await patch(approved, null)).status, 400, 'missing payload');
  for (const amount of [-1, 0, 0.5, 10001, '300', true, null]) {
    equal((await change(approved, amount, '保险')).status, 400, 'invalid amount or no deduction to remove');
  }
  for (const reason of ['', ' \n ', '超'.repeat(301), 1, null]) {
    equal((await change(approved, 100, reason)).status, 400, 'reason required, maximum 300');
  }
  // A failed history write must also roll back the wage and audit log.
  db.exec(`CREATE TRIGGER test_history_failure BEFORE INSERT ON payroll_record_history
    WHEN NEW.action = 'salary.deduction' BEGIN SELECT RAISE(ABORT, 'test history failure'); END`);
  await assert.rejects(store.setSalaryDeduction(admin, approved.id, {
    amount: 200, reason: '保险', expectedUpdatedAt: approved.updatedAt,
  }), /test history failure/);
  db.exec('DROP TRIGGER test_history_failure');
  equal((await store.getSalaryRecord(teacher.userId, approved.id)).updatedAt, approved.updatedAt, 'rollback leaves the original version');
  equal((await store.listAuditLogs(admin)).some(l => l.action === 'salary.deduction'), false, 'no false audit after rollback');
  const first = await updated(await change(approved, 1200, '  年金  '));
  equal(first.deduction, { amount: 1200, reason: '年金' }, 'reason trimmed');
  equal([first.finalSalary, netSalary(first), first.auditMemo, first.checkDate, first.status],
    [10000, 8800, '已核对', approved.checkDate, 3], 'original claim and approval unchanged');
  equal(db.prepare('SELECT final_salary FROM payroll_salary_records WHERE id = ?').pluck().get(first.id), 10000, 'gross stored in SQL');
  equal((await store.getAccount(teacher.userId)).salaryRecords[0].deduction, first.deduction, 'teacher sees deduction');
  equal(cloneAsDraft(first, teacher.userId).deduction, undefined, 'copies start without a deduction');
  equal((await change(approved, 700, '保险')).status, 409, 'stale edit');

  const responses = await Promise.all([change(first, 1500, '年金与保险'), change(first, 1500, '年金与保险')]);
  equal(responses.map(r => r.status).sort(), [200, 409], 'only one concurrent edit wins');
  const edited = await store.getSalaryRecord(teacher.userId, first.id);
  equal(netSalary(edited), 8500, 'an edit replaces, never adds to, the previous deduction');
  const cny = await store.saveProxySalaryRecord(admin, teacher.userId, {
    ...fixture, id: 'salary-test-cny-0001', currency: 'CNY', applyType: 6, rate: 500,
  }, true);
  equal(cny.deduction, undefined, 'proxy submission cannot inject a deduction');
  const cnyApproved = await store.reviewSalaryRecord(admin, cny.id, 'approve', '', cny.updatedAt);
  const cnyNet = await updated(await change(cnyApproved, 500, '保险'));
  equal(netSalary(cnyNet), 0, 'full deduction');
  const audit = await store.getAuditOverview(admin, { year: '2026', month, userId: teacher.userId });
  const staff = (await store.listStaffEmployees(admin)).find(u => u.id === teacher.userId)!;
  const sheet = (await store.getStaffTransferSheet(admin, month)).find(r => r.user.id === teacher.userId)!;
  const detail = await store.getStaffEmployeeDetail(admin, teacher.userId);
  for (const group of [audit.yearSummary, audit.monthSummary, audit.departmentSummaries[0], staff, detail.monthlySummaries[0]]) {
    equal(group.submittedAmounts, { JPY: 10000, CNY: 500 }, 'submitted gross totals');
    equal(group.deductionAmounts, { JPY: 1500, CNY: 500 }, 'fully deducted currencies remain visible');
    equal(group.approvedAmounts, { JPY: 8500, CNY: 0 }, 'approved net totals');
  }
  equal(sheet.approvedAmounts, { JPY: 8500, CNY: 0 }, 'transfer totals');
  equal((await change(edited, 0, '  ')).status, 400, 'removal requires a reason');
  const removed = await updated(await change(edited, 0, '已另行缴纳'));
  equal(netSalary(removed), 10000, 'removal restores full payout');
  const history = await store.getRecordHistory(teacher, first.id);
  equal(history.filter(h => h.action.startsWith('salary.deduction')).map(h => [h.action, h.record?.deduction]), [
    ['salary.deduction_remove', { amount: 0, reason: '已另行缴纳' }],
    ['salary.deduction', { amount: 1500, reason: '年金与保险' }],
    ['salary.deduction', { amount: 1200, reason: '年金' }],
  ], 'immutable history, no failed edits');
  const logs = (await store.listAuditLogs(admin)).filter(log => log.targetId === first.id && log.action.startsWith('salary.deduction'));
  equal(logs.map(l => [l.actorUserId, l.businessMonth, l.detail.previousAmount, l.detail.amount]), [
    [admin.userId, month, 1500, 0], [admin.userId, month, 1200, 1500], [admin.userId, month, 0, 1200],
  ], 'audited by actor and work month');
  await store.voidSalaryRecord(admin, cnyNet.id, cnyNet.updatedAt, '测试作废', true);
  const voided = await store.getVisibleSalaryRecord(admin, cnyNet.id);
  equal((await change(voided, 1, '保险')).status, 409, 'voided');
  const rejectedDraft = await store.saveProxySalaryRecord(admin, teacher.userId, {
    ...fixture, id: 'salary-test-rejected-001',
  }, true);
  const rejected = await store.reviewSalaryRecord(admin, rejectedDraft.id, 'reject', '请确认时间', rejectedDraft.updatedAt);
  equal((await change(rejected, 1, '保险')).status, 409, 'rejected');
  console.log(`Deduction self-check passed: ${checks} checks`);
} finally {
  db.close();
  rmSync(dataDir, { recursive: true, force: true });
}
