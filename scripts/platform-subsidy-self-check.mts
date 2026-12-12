// 平台使用补贴 self-check: the monthly record, its once-per-month claim and the scheduler's guards, against a
// throw-away local database (never a copy of production). Run: npx tsx scripts/platform-subsidy-self-check.mts
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

const dataDir = mkdtempSync(path.join(tmpdir(), 'payroll-subsidy-'));
process.env.PAYROLL_DATA_DIR = dataDir;
let checks = 0;
const equal = (actual: unknown, expected: unknown, label: string) => { assert.deepEqual(actual, expected, label); checks += 1; };

const sqlite = new Database(path.join(dataDir, 'payroll.sqlite'));
for (const file of readdirSync('drizzle').filter((name) => name.endsWith('.sql')).sort()) {
  for (const statement of readFileSync(path.join('drizzle', file), 'utf8').split('--> statement-breakpoint')) {
    if (statement.trim()) sqlite.exec(statement);
  }
}
const now = new Date().toISOString();
const addUser = (id: string, values: { workManager?: boolean; status?: string; profile?: Record<string, unknown> } = {}) => sqlite.prepare(`INSERT INTO payroll_users
  (id, email, password_digest, profile_json, role, status, work_manager, created_at, updated_at)
  VALUES (?, ?, 'x', ?, 'employee', ?, ?, ?, ?)`)
  .run(id, `${id}@example.test`, JSON.stringify(values.profile ?? { lastNameCn: '测', firstNameCn: '试' }), values.status ?? 'active',
    values.workManager ? 1 : 0, now, now);
addUser('user-manager-0001', { workManager: true });
addUser('user-recipient-01');

const payroll = await import('../app/lib/payroll');
const store = await import('../app/lib/server/payroll-store');
const scheduler = await import('../app/lib/server/platform-subsidy-scheduler');

// The rule: 20 accounts → CNY 1,000; +100 for each above 20; under 20 nothing. No ×0.7 since John 12-10「不乘0.7了」.
equal([0, 19, 20, 21, 36, 43, 99, -1, 20.5].map(payroll.platformUsageSubsidyAmount), [0, 0, 1000, 1100, 2600, 3300, 8900, 0, 0], 'amount rule');
equal([payroll.previousMonth('2027-01'), payroll.previousMonth('2026-12')], ['2026-12', '2026-11'], 'previous month');
const turn = scheduler.settlementFor(new Date('2027-01-01T00:05:00+09:00'));
equal([turn.month, turn.cutoff.toISOString()], ['2026-12', '2026-12-31T15:00:00.000Z'], 'just after the turn settles the month that ended');
equal(scheduler.settlementFor(new Date('2026-12-31T23:59:00+09:00')).month, '2026-11', 'before the turn in Japan time, the month is still running');

const base = { recipientUserId: 'user-recipient-01', checkUserId: 'user-manager-0001', departmentKey: 'dept-special', submit: false, trigger: 'manual' as const };
const records = (month: string) => sqlite.prepare("SELECT * FROM payroll_salary_records WHERE work_date LIKE ? ORDER BY created_at").all(`${month}-%`) as Array<Record<string, unknown>>;

const first = await store.generatePlatformUsageSubsidy({ ...base, month: '2026-12', headcount: 43, countedAt: '2026-12-31T15:10:00.000Z' });
equal([first.status, first.amount, first.headcount], ['generated', 3300, 43], 'December at 43 accounts is generated');
const [row] = records('2026-12');
const data = JSON.parse(String(row.data_json));
equal([row.user_id, row.status, row.work_date, row.final_salary, row.currency], ['user-recipient-01', 1, '2026-12-31', 3300, 'CNY'], 'one CNY draft on the last day');
equal([data.applyType, data.rate, data.finalSalary, data.source, data.batchId, data.departmentKey, data.checkUserId],
  [6, 3300, 3300, 'platform-subsidy', 'platform-subsidy-2026-12', 'dept-special', 'user-manager-0001'], '定给 record with its source');
equal(data.workContent, '平台使用补贴 2026-12（12 月 31 日正常学生账号 43 人：1,000＋23×100）', 'work content states the count and formula');
equal([data.travelFee, data.mealFee, data.miscFee, data.includeSubsidies], [0, 0, 0, false], 'no travel or meal on the subsidy');
equal((sqlite.prepare('SELECT action FROM payroll_record_history WHERE record_id = ?').all(row.id) as Array<{ action: string }>).map((item) => item.action), ['salary.rule_generate'], 'history row written');
equal((sqlite.prepare("SELECT count(*) AS n FROM payroll_audit_logs WHERE action = 'salary.rule_generate' AND target_id = ? AND business_month = '2026-12' AND subject_user_id = 'user-recipient-01'").get(row.id) as { n: number }).n, 1, 'audit row written');

const again = await store.generatePlatformUsageSubsidy({ ...base, month: '2026-12', headcount: 50, countedAt: '2027-01-02T00:00:00.000Z' });
equal([again.status, again.recordId, again.amount], ['already-claimed', first.recordId, 3300], 'a month runs once; a later count changes nothing');
equal(records('2026-12').length, 1, 'still one December record');

const parallel = await Promise.all([1, 2, 3].map(() => store.generatePlatformUsageSubsidy({ ...base, month: '2027-03', headcount: 25, countedAt: '2027-03-31T15:00:00.000Z' })));
equal(parallel.map((item) => item.status).sort(), ['already-claimed', 'already-claimed', 'generated'], 'concurrent runs: one generates');
equal(records('2027-03').length, 1, 'concurrent runs leave one record');

const below = await store.generatePlatformUsageSubsidy({ ...base, month: '2027-01', headcount: 19, countedAt: '2027-01-31T15:00:00.000Z' });
equal([below.status, below.amount, below.recordId], ['below-threshold', 0, null], 'under 20: nothing that month');
equal(records('2027-01').length, 0, 'no record under 20');
const exactly20 = await store.generatePlatformUsageSubsidy({ ...base, month: '2027-11', headcount: 20, countedAt: '2027-11-30T15:00:00.000Z' });
equal([exactly20.status, exactly20.amount, (JSON.parse(String(records('2027-11')[0].data_json)) as { workContent: string }).workContent], ['generated', 1000, '平台使用补贴 2027-11（11 月 30 日正常学生账号 20 人：1,000）'], 'exactly 20: 1,000 × 0.7');
equal((await store.readPlatformUsageSubsidyClaim('2027-01'))?.status, 'below-threshold', 'the claim says why');
equal((sqlite.prepare("SELECT count(*) AS n FROM payroll_audit_logs WHERE action = 'salary.platform_subsidy_skipped' AND target_id = '2027-01'").get() as { n: number }).n, 1, 'skip is audited');

const handFilled = { ...payroll.createRecord('user-recipient-01'), id: 'salary-handfilled-0001', workDate: '2027-02-15', currency: 'CNY', applyType: 6, rate: 2000, finalSalary: 2000, workContent: '平台使用补贴 2027-02（手填）' };
sqlite.prepare(`INSERT INTO payroll_salary_records (id, user_id, status, work_date, final_salary, currency, data_json, created_at, updated_at)
  VALUES (?, 'user-recipient-01', 2, '2027-02-15', 2000, 'CNY', ?, ?, ?)`).run(handFilled.id, JSON.stringify(handFilled), now, now);
const manual = await store.generatePlatformUsageSubsidy({ ...base, month: '2027-02', headcount: 40, countedAt: '2027-02-28T15:00:00.000Z' });
equal([manual.status, manual.recordId], ['manual-exists', 'salary-handfilled-0001'], 'a hand-filled subsidy in the month is kept and nothing is added');
equal(records('2027-02').length, 1, 'only the hand-filled record');
equal(['平台使用补贴 2026-11（36 人）', '平台使用补贴（11月）', '平台使用补贴 2026年11月', '平台使用补贴 11 月 36 人 2,600 元'].map((text) => store.platformSubsidyTextIsForMonth(text, '2026-12')),
  [false, false, false, false], 'a text that names only another month is not this month\'s');
equal(['平台使用补贴', '平台使用补贴 2,600 元', '平台使用补贴 2026-12', '平台使用补贴（11、12 月合并）', '平台使用补贴 12月'].map((text) => store.platformSubsidyTextIsForMonth(text, '2026-12')),
  [true, true, true, true, true], 'no month named, or this month named: this month\'s');
const lastMonth = { ...payroll.createRecord('user-recipient-01'), id: 'salary-handfilled-0002', workDate: '2027-09-09', currency: 'CNY', applyType: 6, rate: 2600, finalSalary: 2600, workContent: '平台使用补贴 2027-08（手填）' };
sqlite.prepare(`INSERT INTO payroll_salary_records (id, user_id, status, work_date, final_salary, currency, data_json, created_at, updated_at)
  VALUES (?, 'user-recipient-01', 2, '2027-09-09', 2600, 'CNY', ?, ?, ?)`).run(lastMonth.id, JSON.stringify(lastMonth), now, now);
const september = await store.generatePlatformUsageSubsidy({ ...base, month: '2027-09', headcount: 25, countedAt: '2027-09-30T15:00:00.000Z' });
equal([september.status, september.amount], ['generated', 1500], 'last month\'s subsidy hand-filled with a date in this month does not block this month');

await assert.rejects(store.generatePlatformUsageSubsidy({ ...base, month: '2027-04', headcount: 30, countedAt: '2027-04-30T15:00:00.000Z', submit: true }),
  /请先补全/, 'submitting needs a complete profile'); checks += 1;
equal(await store.readPlatformUsageSubsidyClaim('2027-04'), null, 'a refused run leaves no claim');
await assert.rejects(store.generatePlatformUsageSubsidy({ ...base, month: '2027-04', headcount: 2.5, countedAt: '2027-04-30T15:00:00.000Z' }), /人数无效/, 'count must be whole'); checks += 1;
await assert.rejects(store.generatePlatformUsageSubsidy({ ...base, month: '2027-04', headcount: 30, countedAt: '2027-04-30T15:00:00.000Z', checkUserId: 'user-recipient-01' }), /工作负责人/, 'work manager must be one'); checks += 1;
sqlite.prepare("UPDATE payroll_users SET status = 'disabled' WHERE id = 'user-recipient-01'").run();
await assert.rejects(store.generatePlatformUsageSubsidy({ ...base, month: '2027-04', headcount: 30, countedAt: '2027-04-30T15:00:00.000Z' }), /停用/, 'disabled recipient gets nothing'); checks += 1;
equal(await store.readPlatformUsageSubsidyClaim('2027-04'), null, 'and no claim');
sqlite.prepare("UPDATE payroll_users SET status = 'active' WHERE id = 'user-recipient-01'").run();

// Scheduler: configuration guards and one settlement with an injected clock and count.
const configText = (values: Record<string, unknown> = {}) => JSON.stringify({ enabled: true, dataDir, startMonth: '2027-05', recipientUserId: 'user-recipient-01',
  checkUserId: 'user-manager-0001', departmentKey: 'dept-special', submit: false, postgres: { host: '/var/run/postgresql', database: 'platform', user: 'payroll-reader' }, ...values });
const configPath = path.join(dataDir, 'platform-subsidy.json');
equal(scheduler.loadPlatformSubsidyConfig(path.join(dataDir, 'missing.json')), null, 'no file: off');
writeFileSync(configPath, configText({ dataDir: '/srv/payroll-data' }));
equal(scheduler.loadPlatformSubsidyConfig(configPath), null, 'another data directory (the deploy rehearsal): off');
writeFileSync(configPath, configText({ enabled: false }));
equal(scheduler.loadPlatformSubsidyConfig(configPath), null, 'disabled: off');
writeFileSync(configPath, configText({ postgres: { host: 'x', database: 'y', user: 'z', password: 'p' } }));
assert.throws(() => scheduler.loadPlatformSubsidyConfig(configPath), /no passwords/); checks += 1;
writeFileSync(configPath, configText());
const config = scheduler.loadPlatformSubsidyConfig(configPath)!;
equal(config.startMonth, '2027-05', 'valid configuration loads');
const asked: string[] = [];
const count = async (_config: unknown, cutoff: Date) => { asked.push(cutoff.toISOString()); return 31; };
equal((await scheduler.settlePlatformSubsidy(config, { now: () => new Date('2027-05-01T09:00:00+09:00'), headcount: count })).status, 'before-start', 'months before the start are left alone');
equal(asked, [], 'and the platform is not asked');
const settled = await scheduler.settlePlatformSubsidy(config, { now: () => new Date('2027-06-01T00:10:00+09:00'), headcount: count });
equal([settled.status, 'amount' in settled ? settled.amount : null, asked], ['generated', 2100, ['2027-05-31T15:00:00.000Z']], 'May settles once June starts in Japan time, counted at the turn');
equal((await scheduler.settlePlatformSubsidy(config, { now: () => new Date('2027-06-01T00:20:00+09:00'), headcount: count })).status, 'already-claimed', 'the next tick does not ask again');
equal(asked.length, 1, 'platform asked once');

// Declared automatically (submit: true) and locked for its owner (2026-12-09: nothing for the recipient to edit).
const fullProfile = { ...payroll.createEmptyProfile(), lastNameCn: '测', firstNameCn: '试', address: '东京都', tel: '000', birthday: '1990-01-01',
  idType: 'passport', bankType: 'jp-bank', bankName: '测试银行', bankAccountNumber: '0000000', bankAccountHolder: 'TEST' };
addUser('user-recipient-02', { profile: fullProfile });
sqlite.prepare(`INSERT INTO payroll_users (id, email, password_digest, profile_json, role, status, work_manager, created_at, updated_at)
  VALUES ('user-admin-00001', 'admin@example.test', 'x', ?, 'admin', 'active', 0, ?, ?)`).run(JSON.stringify({ lastNameCn: '管', firstNameCn: '理' }), now, now);
const auto = await store.generatePlatformUsageSubsidy({ ...base, recipientUserId: 'user-recipient-02', month: '2027-10', headcount: 36, countedAt: '2027-10-31T15:05:00.000Z', submit: true });
equal([auto.status, auto.amount], ['generated', 2600], 'submit: true generates');
const submitted = await store.getSalaryRecord('user-recipient-02', auto.recordId!);
equal([submitted.status, submitted.submittedByName, submitted.source, submitted.checkUserId], [2, '系统自动', 'platform-subsidy', 'user-manager-0001'], 'declared straight to review by the system');
const owner = { token: 't', userId: 'user-recipient-02', email: 'r@example.test', role: 'employee' as const, status: 'active' as const, expiresAt: Date.now() + 60_000 };
const admin = { ...owner, userId: 'user-admin-00001', email: 'admin@example.test', role: 'admin' as const };
const locked = /系统自动申报/;
await assert.rejects(store.reopenSalaryRecord(owner, submitted.id, submitted.updatedAt), locked, 'owner cannot withdraw it'); checks += 1;
await assert.rejects(store.saveSalaryRecord('user-recipient-02', { ...submitted, memo: '改一下' }), locked, 'owner cannot edit it'); checks += 1;
const reopened = await store.reopenSalaryRecord(admin, submitted.id, submitted.updatedAt);
equal(reopened.status, 1, 'an administrator can still take it back');
await assert.rejects(store.saveSalaryRecord('user-recipient-02', { ...reopened, memo: '改一下' }), locked, 'owner cannot edit the reopened draft either'); checks += 1;
await assert.rejects(store.deleteSalaryRecord('user-recipient-02', reopened.id, reopened.updatedAt), locked, 'owner cannot remove it'); checks += 1;
await assert.rejects(store.voidSalaryRecord(owner, reopened.id, reopened.updatedAt, '不要了', false), locked, 'owner cannot void it'); checks += 1;
const ownRecord = { ...payroll.createRecord('user-recipient-02'), id: 'salary-own-000001', workDate: '2027-10-05', currency: 'CNY' as const, applyType: 6 as const, rate: 100, workContent: '别的工作', checkUserId: 'user-manager-0001', departmentKey: 'dept-special' };
equal((await store.saveSalaryRecord('user-recipient-02', ownRecord)).source, 'self', 'the owner\'s own records are untouched by the lock');

const panel = await import('../app/components/PlatformSubsidyPanel');
const recipientRecords = await store.listSalaryRecords('user-recipient-02');
equal(panel.platformSubsidyRows(recipientRecords).map(({ month, headcount, formula, amount, currency, status }) => ({ month, headcount, formula, amount, currency, status })),
  [{ month: '2027-10', headcount: 36, formula: '1,000＋16×100', amount: 2600, currency: 'CNY', status: 1 }], 'the recipient panel lists only system-declared months, with count and formula');

// What the reviewer sees (John 2026-12-09「记得照顾审核，他要看清那个预报怎么算的」): count time, count, rule, working, and a check of the amount.
equal(submitted.memo, '系统按平台月底正常学生账号自动生成并提交。统计时间 2027-11-01 0:00（日本时间），计入 36 个（试听、测试账号由平台管理员标为不计入，不在此数内）。'
  + '规则：20 个起 1,000 元，每多 1 个＋100 元；不满 20 个当月不发，不设上限。'
  + '计算：超过 20 个的部分：36－20＝16 个；1,000＋16×100＝2,600 元。', 'the note spells out the working');
const shown = payroll.platformSubsidyBreakdown(submitted);
equal(shown && shown.parsed ? [shown.month, shown.countedAt, shown.headcount, shown.extra, shown.bracket, shown.amount, shown.matches, shown.steps.length] : null,
  ['2027-10', '2027-11-01 0:00（日本时间）', 36, 16, 2600, 2600, true, 2], 'the reviewer\'s breakdown matches the record');
const december = payroll.platformSubsidyWorking('2027-12', 20);
equal([december.countedAt, december.steps], ['2028-01-01 0:00（日本时间）',
  ['超过 20 个的部分：20－20＝0 个', '1,000＋0×100＝1,000 元']], 'December is counted at New Year in Japan time');
const changed = payroll.platformSubsidyBreakdown({ ...submitted, finalSalary: 1820 });
equal(changed && changed.parsed ? changed.matches : null, false, 'an amount that no longer fits the count is flagged');
// Records generated before 2026-12-10 (×0.7, e.g. 2026-11 at 36 → 1,820) keep their amount and are shown, and checked,
// under the rule they were generated with; the reviewer is told so.
const legacy = { ...submitted, workContent: '平台使用补贴 2026-11（11 月 30 日正常学生账号 36 人：(1,000＋16×100)×0.7）', finalSalary: 1820 };
const legacyShown = payroll.platformSubsidyBreakdown(legacy);
equal(legacyShown && legacyShown.parsed ? [legacyShown.legacyRate, legacyShown.bracket, legacyShown.amount, legacyShown.matches, legacyShown.rule, legacyShown.steps] : null,
  [true, 2600, 1820, true, '20 个起 1,000 元，每多 1 个＋100 元，合计乘 0.7；不满 20 个当月不发，不设上限',
    ['超过 20 个的部分：36－20＝16 个', '乘 0.7 之前：1,000＋16×100＝2,600 元', '乘 0.7：2,600×0.7＝1,820 元']], 'an old ×0.7 record is shown under its own rule');
const legacy20 = payroll.platformSubsidyBreakdown({ ...submitted, workContent: '平台使用补贴 2027-11（11 月 30 日正常学生账号 20 人：1,000×0.7）', finalSalary: 700 });
equal(legacy20 && legacy20.parsed ? [legacy20.legacyRate, legacy20.amount, legacy20.matches] : null, [true, 700, true], 'an old ×0.7 record at exactly 20');
const legacyRaised = payroll.platformSubsidyBreakdown({ ...legacy, finalSalary: 2600 });
equal(legacyRaised && legacyRaised.parsed ? [legacyRaised.amount, legacyRaised.matches] : null, [1820, false], 'an old ×0.7 record whose amount was raised by hand (text left as it was) is flagged');
equal(shown && shown.parsed ? shown.legacyRate : null, false, 'a new record is not an old one');
equal(['(1,000＋16×100)×0.7', '1,000×0.7', ' 1,000×0.7 ', '1,000＋16×100', '1,000', '', '1,000×0.75'].map(payroll.platformSubsidyFormulaIsLegacy),
  [true, true, true, false, false, false, false], 'old formulas are told apart by their trailing ×0.7');
equal(payroll.platformSubsidyBreakdown({ ...submitted, workContent: '平台使用补贴（手改过）' }), { parsed: false }, 'a rewritten text is flagged, not guessed');
equal(payroll.platformSubsidyBreakdown(ownRecord as typeof submitted), null, 'other records get no breakdown');

// 本人申报页「系统自动申报 · 只读」(John 12-09): the recipient's subsidies of every month, newest first; voided ones and every
// other source stay out, whatever month the page is showing.
const listed = payroll.systemDeclaredRecords([
  { id: 'salary-a', source: 'platform-subsidy', status: 2, workDate: '2026-11-30' },
  { id: 'salary-b', source: 'platform-subsidy', status: 3, workDate: '2026-12-31' },
  { id: 'salary-c', source: 'platform-subsidy', status: 5, workDate: '2026-10-31' },
  { id: 'salary-d', source: 'self', status: 2, workDate: '2026-12-05' },
  { id: 'salary-e', source: 'lesson-forecast', status: 2, workDate: '2026-12-06' },
]);
equal(listed.map((record) => record.id), ['salary-b', 'salary-a'], 'system-declared list: every month, newest first, no voided, no other source');
equal(payroll.systemDeclaredRecords([{ id: 'x', source: 'self', status: 1, workDate: '2026-12-01' }]), [], 'nothing to list for an ordinary employee');

sqlite.close();
rmSync(dataDir, { recursive: true, force: true });
console.log(`platform-subsidy self-check passed: ${checks} checks`);
