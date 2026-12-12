// 课时预报 self-check: the pay rules, the teacher mapping, the per-session generator and the teacher locks, against a
// throw-away local database (never a copy of production). Run: npx tsx scripts/lesson-forecast-self-check.mts
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

const dataDir = mkdtempSync(path.join(tmpdir(), 'payroll-lesson-forecast-'));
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
const fullProfile = { lastNameCn: '王', firstNameCn: '老师', address: '东京都', tel: '000', birthday: '1990-01-01',
  idType: 'passport', bankType: 'jp-bank', bankName: '测试银行', bankAccountNumber: '0000000', bankAccountHolder: 'TEST' };
const addUser = (id: string, values: { role?: string; workManager?: boolean; profile?: Record<string, unknown>; email?: string } = {}) => sqlite.prepare(`INSERT INTO payroll_users
  (id, email, password_digest, profile_json, role, status, work_manager, created_at, updated_at) VALUES (?, ?, 'x', ?, ?, 'active', ?, ?, ?)`)
  .run(id, values.email ?? `${id}@example.test`, JSON.stringify(values.profile ?? { lastNameCn: '测', firstNameCn: '试' }), values.role ?? 'employee',
    values.workManager ? 1 : 0, now, now);
addUser('user-admin-00001', { role: 'admin', profile: { lastNameCn: '管', firstNameCn: '理' } });
addUser('user-manager-0001', { role: 'reviewer', workManager: true, profile: { lastNameCn: '审', firstNameCn: '核' } });
addUser('user-teacher-001', { profile: fullProfile, email: 'wang@example.test' });
addUser('user-teacher-002', { profile: { lastNameCn: '李', firstNameCn: '老师' } });
addUser('user-teacher-003', { profile: { lastNameCn: '张', firstNameCn: '三' } });

const lf = await import('../app/lib/lesson-forecast');
const store = await import('../app/lib/server/payroll-store');
const admin = { token: 't', userId: 'user-admin-00001', email: 'user-admin-00001@example.test', role: 'admin' as const, status: 'active' as const, expiresAt: Date.now() + 60_000 };

// ---- The pay rules John set on 2026-12-09 ----
equal(['共通数学', '中坚化学', '难关英语', '东科物理', 'EJU 数学', '日语'].map((name) => lf.lessonCategory(name)?.category ?? null),
  ['common', 'school', 'school', 'school', null, null], 'category by subject-name prefix');
const rate = (category: 'school' | 'common', people: number | null, offline: boolean) => lf.lessonHourlyRate(category, people, offline).rate;
equal([rate('school', null, false), rate('school', null, true)], [5000, 5500], '校内考 5,000, offline 5,500');
equal([rate('common', 1, false), rate('common', 17, false), rate('common', 17, true), rate('common', 33, false), rate('common', 33, true)],
  [3000, 5400, 5900, 7800, 8300], '共通 3,000＋(n−1)×150, offline ＋500, no cap');
equal([rate('common', 0, false), rate('common', 0, true)], [3000, 3500], 'floor 3,000 for the formula part; offline still ＋500');
equal(lf.lessonHourlyRate('common', 0, false).steps[0], '共通 0 人：3,000＋(0－1)×150＝2,850，低于保底，按 3,000 日元／小时', 'the floor is spelled out');
equal([lf.lessonAmount(5900, 120), lf.lessonAmount(5500, 90), lf.lessonAmount(5400, 50)], [11800, 8250, 4500], 'amount: minutes × rate ÷ 60, whole yen down');

const session = (values: Partial<import('../app/lib/lesson-forecast').PlatformLessonSession>): import('../app/lib/lesson-forecast').PlatformLessonSession => ({
  sessionId: 'session-0001', courseId: 'course-01', courseName: '共通数学 A 班', subjectName: '共通数学', sessionNo: 3, teacherAccountId: 'platform-teacher-wang',
  startsAt: '2026-12-05T10:00:00.000Z', endsAt: '2026-12-05T12:00:00.000Z', mode: 'offline', cancelled: false,
  recordingReadyAt: '2026-12-05T13:30:00.000Z', recordingSeconds: 7080, headcountAtEnd: 17, headcountAtEndCountedAt: '2026-12-05T12:00:30.000Z', headcountNow: 18,
  ...values,
});
equal(lf.DEFAULT_LESSON_FORECAST_OPTIONS.submit, true, 'forecasts go to review as soon as they are made (decided)');
// The draft path is what a teacher whose profile cannot be submitted yet gets; most checks below use it.
const options = { ...lf.DEFAULT_LESSON_FORECAST_OPTIONS, submit: false };
const built = lf.buildLessonForecastBasis(session({}), options, { generatedAt: '2027-01-01T00:00:00.000Z' });
assert.ok('basis' in built);
equal([built.basis.workDate, built.basis.startTime, built.basis.endTime, built.basis.minutes, built.basis.rate, built.basis.amount, built.basis.teacherEditable],
  ['2026-12-05', '19:00', '21:00', 120, 5900, 11800, true], 'basis in Japan time, rate and amount; teacher may edit');
equal(built.basis.steps, ['共通 17 人：3,000＋(17－1)×150＝5,400 日元／小时', '线下＋500＝5,900 日元／小时', '5,900×2 小时＝11,800 日元'], 'the working, step by step');
equal(lf.lessonForecastSummary(built.basis), '自动预报 · 共通 17 人 · 线下 · 5,900／时 × 2 时', 'one-line summary');
const both = lf.buildLessonForecastBasis(session({ mode: 'both' }), options, { generatedAt: now });
equal('basis' in both ? [both.basis.offline, both.basis.rate, both.basis.modeNote] : null, [true, 5900, '这一回标「线上线下都有」，按线下算'], '「线上线下都有」 counts as offline');
const unmarked = lf.buildLessonForecastBasis(session({ mode: 'unmarked' }), options, { generatedAt: now });
equal('basis' in unmarked ? [unmarked.basis.offline, unmarked.basis.rate] : null, [false, 5400], 'unmarked: online by default (a switch, not a decision)');
equal(lf.buildLessonForecastBasis(session({ mode: 'unmarked' }), { ...options, unmarkedMode: 'skip' }, { generatedAt: now }), { skip: 'unmarked-mode' }, 'unmarked can be switched to skip');
const transition = lf.buildLessonForecastBasis(session({ headcountAtEnd: null, headcountAtEndCountedAt: null, headcountNow: 12 }), options, { generatedAt: '2027-01-01T00:00:00.000Z' });
equal('basis' in transition ? [transition.basis.headcount, transition.basis.headcountNote.includes('过渡')] : null, [12, true], 'no stored count: today\'s roster, marked as transition');
const school = lf.buildLessonForecastBasis(session({ subjectName: '中坚化学', mode: 'online', startsAt: '2026-12-06T01:00:00.000Z', endsAt: '2026-12-06T02:30:00.000Z' }), options, { generatedAt: now });
equal('basis' in school ? [school.basis.category, school.basis.headcount, school.basis.rate, school.basis.amount, school.basis.steps] : null,
  ['school', null, 5000, 7500, ['校内考：5,000 日元／小时', '线上：不加', '5,000×1.5 小时＝7,500 日元']], '校内考 online 1.5 hours');
const short = lf.buildLessonForecastBasis(session({ recordingSeconds: 80 * 60 }), options, { generatedAt: now });
equal('basis' in short ? short.basis.recordingShort : null, true, 'a recording 30+ minutes short is flagged (pay unchanged)');
equal([
  lf.buildLessonForecastBasis(session({ cancelled: true }), options, { generatedAt: now }),
  lf.buildLessonForecastBasis(session({ recordingReadyAt: null }), options, { generatedAt: now }),
  lf.buildLessonForecastBasis(session({ subjectName: 'EJU 数学' }), options, { generatedAt: now }),
], [{ skip: 'cancelled' }, { skip: 'no-recording' }, { skip: 'other-category' }], 'cancelled, no recording, other category: no forecast');

// ---- 对应表 ----
const saved = await store.savePlatformTeacherMapping(admin, { userId: 'user-teacher-001', platformAccountId: 'platform-teacher-wang', platformDisplayName: '王老师',
  departmentKey: 'dept-special', checkUserId: 'user-manager-0001' });
equal([saved.platformAccountId, saved.autoForecast, saved.checkUserId], ['platform-teacher-wang', true, 'user-manager-0001'], 'mapping saved with defaults');
await assert.rejects(store.savePlatformTeacherMapping(admin, { userId: 'user-teacher-002', platformAccountId: 'platform-teacher-wang', departmentKey: 'dept-special', checkUserId: 'user-manager-0001' }),
  /已经对应了另一位/, 'one platform account maps to one payroll account'); checks += 1;
await assert.rejects(store.savePlatformTeacherMapping({ ...admin, role: 'employee' as const, userId: 'user-teacher-001' }, { userId: 'user-teacher-001', platformAccountId: 'x', departmentKey: 'dept-special', checkUserId: 'user-manager-0001' }),
  /权限/, 'only administrators edit the mapping'); checks += 1;
const suggestions = await store.suggestPlatformTeacherMappings(admin, [
  { accountId: 'platform-teacher-wang', displayName: '王老师', email: 'wang@example.test' },
  { accountId: 'platform-teacher-li', displayName: '李 老师', email: '' },
  { accountId: 'platform-teacher-zhao', displayName: '赵老师', email: 'user-teacher-003@example.test' },
]);
equal(suggestions.filter((item) => item.candidates.length).map((item) => [item.userId, item.candidates.map((c) => `${c.accountId}:${c.by}`)]),
  [['user-teacher-002', ['platform-teacher-li:name']], ['user-teacher-003', ['platform-teacher-zhao:email']]], 'suggestions by name or email, mapped ones left out');
await store.savePlatformTeacherMapping(admin, { userId: 'user-teacher-002', platformAccountId: 'platform-teacher-li', departmentKey: 'dept-special', checkUserId: 'user-manager-0001', autoForecast: false });

// ---- The generator ----
const records = (userId: string) => sqlite.prepare("SELECT * FROM payroll_salary_records WHERE user_id = ? ORDER BY work_date, created_at").all(userId) as Array<Record<string, unknown>>;
const january2 = new Date('2027-01-01T09:05:00+09:00');
const sessions = [
  session({}),
  session({ sessionId: 'session-0002', sessionNo: 4, startsAt: '2026-12-12T10:00:00.000Z', endsAt: '2026-12-12T12:00:00.000Z', recordingReadyAt: null }),
  session({ sessionId: 'session-0003', subjectName: 'EJU 数学', startsAt: '2026-12-13T10:00:00.000Z', endsAt: '2026-12-13T11:00:00.000Z' }),
  session({ sessionId: 'session-0004', teacherAccountId: 'platform-teacher-li' }),
  session({ sessionId: 'session-0005', teacherAccountId: 'platform-teacher-unknown' }),
  session({ sessionId: 'session-0006', cancelled: true, startsAt: '2026-12-19T10:00:00.000Z', endsAt: '2026-12-19T12:00:00.000Z' }),
  session({ sessionId: 'session-0007', startsAt: '2026-11-28T10:00:00.000Z', endsAt: '2026-11-28T12:00:00.000Z' }),
  session({ sessionId: 'session-0008', subjectName: '难关数学', mode: 'online', startsAt: '2026-12-20T01:00:00.000Z', endsAt: '2026-12-20T02:30:00.000Z', headcountAtEnd: null }),
];
const handFilled = { ...(await import('../app/lib/payroll')).createRecord('user-teacher-001'), id: 'salary-handfilled-1220', workDate: '2026-12-20', applyType: 1 as const,
  rate: 5000, startTime: '10:00', endTime: '11:30', workContent: '难关数学（手填）', checkUserId: 'user-manager-0001', departmentKey: 'dept-special' };
sqlite.prepare(`INSERT INTO payroll_salary_records (id, user_id, status, work_date, final_salary, currency, data_json, created_at, updated_at)
  VALUES (?, 'user-teacher-001', 1, '2026-12-20', 7500, 'JPY', ?, ?, ?)`).run(handFilled.id, JSON.stringify(handFilled), now, now);

const run1 = await store.generateLessonForecasts({ month: '2026-12', sessions, options, now: january2, trigger: 'manual' });
equal(run1.unmappedTeachers, ['platform-teacher-li', 'platform-teacher-unknown'], 'unmapped platform teachers are listed for the administrator');
equal([run1.generated, run1.submitted, run1.manualExists, run1.alreadyClaimed, run1.unmapped, run1.skipped],
  [1, 0, 1, 0, 2, { 'no-recording': 1, 'other-category': 1, cancelled: 1, 'other-month': 1 }], 'first run: one forecast, one hand-filled day kept, the rest skipped with reasons');
const [forecast] = records('user-teacher-001').filter((row) => JSON.parse(String(row.data_json)).source === 'lesson-forecast');
const data = JSON.parse(String(forecast.data_json));
equal([forecast.status, forecast.work_date, forecast.final_salary, forecast.currency], [1, '2026-12-05', 11800, 'JPY'], 'a JPY draft on the lesson day');
equal([data.applyType, data.rate, data.startTime, data.endTime, data.restHours, data.workContent, data.departmentKey, data.checkUserId, data.createdByName, data.batchId],
  [1, 5900, '19:00', '21:00', 0, '共通数学 A 班 第 3 回', 'dept-special', 'user-manager-0001', '系统自动', 'lesson-forecast-2026-12'], 'hourly record from the schedule');
equal([data.forecastBasis.sessionId, data.forecastBasis.amount, data.forecastBasis.steps.length], ['session-0001', 11800, 3], 'the working is stored on the record');
assert.ok(String(data.memo).includes('5,900×2 小时＝11,800 日元') && String(data.memo).includes('有录播 1:58')); checks += 1;
equal((sqlite.prepare("SELECT session_id, status FROM payroll_lesson_forecast_claims ORDER BY session_id").all() as Array<{ session_id: string; status: string }>).map((row) => `${row.session_id}:${row.status}`),
  ['session-0001:generated', 'session-0008:manual-exists'], 'claims: generated and hand-filled day; nothing claimed for sessions that may still change');

const run2 = await store.generateLessonForecasts({ month: '2026-12', sessions, options, now: new Date('2027-01-02T09:05:00+09:00'), trigger: 'scheduled' });
equal([run2.generated, run2.alreadyClaimed], [0, 2], 'the next day changes nothing');
const lateSessions = sessions.map((item) => item.sessionId === 'session-0002' ? { ...item, recordingReadyAt: '2027-01-05T03:00:00.000Z', recordingSeconds: 7000 } : item);
const run3 = await store.generateLessonForecasts({ month: '2026-12', sessions: lateSessions, options, now: new Date('2027-01-06T09:05:00+09:00'), trigger: 'scheduled' });
equal(run3.generated, 1, 'a recording that arrives late is added to the lesson month');
const lateRecord = JSON.parse(String(records('user-teacher-001').find((row) => row.work_date === '2026-12-12')!.data_json));
assert.ok(String(lateRecord.memo).includes('补报：录播 2027-01-05 才处理好，按上课月份 2026-12 补报。')); checks += 1;
const parallel = await Promise.all([1, 2, 3].map(() => store.generateLessonForecasts({ month: '2026-12',
  sessions: [session({ sessionId: 'session-0009', startsAt: '2026-12-26T10:00:00.000Z', endsAt: '2026-12-26T12:00:00.000Z' })], options, now: january2, trigger: 'manual' })));
equal(parallel.map((item) => item.generated).sort(), [0, 0, 1], 'concurrent runs: one record per session');

// ---- What the teacher may change (John 2026-12-09: 老师可以改；审核人看得到系统自动算的金额，改过的提示审核并显示自动值) ----
equal(options.teacherEditable, true, 'teachers may change forecasts by default (decided)');
const ownRecord = await store.getSalaryRecord('user-teacher-001', String(forecast.id));
const raised = await store.saveSalaryRecord('user-teacher-001', { ...ownRecord, rate: 6000, travelFee: 500, memo: `${ownRecord.memo} 实际多讲了 10 分钟。` });
equal([raised.source, raised.forecastBasis?.sessionId, raised.rate, raised.finalSalary], ['lesson-forecast', 'session-0001', 6000, 12500], 'the teacher changes the rate and adds a fare; the stored working survives the save');
equal(lf.lessonForecastAmountChange(raised, raised.forecastBasis!), { changed: true, generated: '11,800 日元', now: '12,500 日元', generatedAmount: 11800 }, 'the automatic amount stays visible next to the new one');
equal(lf.lessonForecastDifferences(raised, raised.forecastBasis!).map((item) => `${item.label}:${item.generated}→${item.now}`),
  ['金额:11,800 日元→12,500 日元', '时薪:5,900 日元→6,000 日元', '交通费:0→500'], 'every change is listed, the total first');
const forged = await store.saveSalaryRecord('user-teacher-001', { ...raised, forecastBasis: { ...raised.forecastBasis!, amount: 12500, rate: 6000 } });
equal([forged.forecastBasis?.amount, forged.forecastBasis?.rate], [11800, 5900], 'the stored working never comes from the client');
const restored = await store.saveSalaryRecord('user-teacher-001', { ...forged, rate: 5900, travelFee: 0 });
equal([restored.finalSalary, lf.lessonForecastDifferences(restored, restored.forecastBasis!).length], [11800, 0], 'changed back: no difference left');
await assert.rejects(store.deleteSalaryRecord('user-teacher-001', restored.id, restored.updatedAt), /不能自己删除/, 'the teacher still cannot delete it (the session is claimed once)'); checks += 1;

// The switch still works if it is ever turned off: inputs locked for the teacher, a note can still be added.
await store.savePlatformTeacherMapping(admin, { userId: 'user-teacher-003', platformAccountId: 'platform-teacher-zhao', departmentKey: 'dept-special', checkUserId: 'user-manager-0001' });
await store.generateLessonForecasts({ month: '2026-12', sessions: [session({ sessionId: 'session-0010', teacherAccountId: 'platform-teacher-zhao' })],
  options: { ...options, teacherEditable: false }, now: january2, trigger: 'manual' });
const locked = await store.getSalaryRecord('user-teacher-003', String(records('user-teacher-003')[0].id));
await assert.rejects(store.saveSalaryRecord('user-teacher-003', { ...locked, rate: 9000 }), /不能自己改/, 'switch off: the rate is locked'); checks += 1;
await assert.rejects(store.saveSalaryRecord('user-teacher-003', { ...locked, startTime: '18:00' }), /不能自己改/, 'switch off: the time is locked'); checks += 1;
equal((await store.saveSalaryRecord('user-teacher-003', { ...locked, memo: '备注' })).memo, '备注', 'switch off: a note can still be added');

// submit on (a switch): a complete profile is submitted and assigned; an incomplete one stays a draft.
await store.savePlatformTeacherMapping(admin, { userId: 'user-teacher-002', platformAccountId: 'platform-teacher-li', departmentKey: 'dept-special', checkUserId: 'user-manager-0001', autoForecast: true });
const submitRun = await store.generateLessonForecasts({ month: '2026-12', sessions: [
  session({ sessionId: 'session-0011', startsAt: '2026-12-27T10:00:00.000Z', endsAt: '2026-12-27T12:00:00.000Z' }),
  session({ sessionId: 'session-0012', teacherAccountId: 'platform-teacher-li', startsAt: '2026-12-27T10:00:00.000Z', endsAt: '2026-12-27T12:00:00.000Z' }),
], options: { ...options, submit: true }, now: january2, trigger: 'manual' });
equal([submitRun.generated, submitRun.submitted], [2, 1], 'submit only where the profile allows it');
const submittedRow = records('user-teacher-001').find((row) => row.work_date === '2026-12-27')!;
equal([submittedRow.status, submittedRow.reviewer_user_id], [2, 'user-manager-0001'], 'submitted forecasts go to the reviewer');
const teacher1 = { ...admin, role: 'employee' as const, userId: 'user-teacher-001', email: 'user-teacher-001@example.test' };
const submittedRecord = await store.getSalaryRecord('user-teacher-001', String(submittedRow.id));
await assert.rejects(store.saveSalaryRecord('user-teacher-001', { ...submittedRecord, rate: 6000 }), /已提交/, 'a submitted forecast cannot be changed in place'); checks += 1;
const withdrawn = await store.reopenSalaryRecord(teacher1, submittedRecord.id, submittedRecord.updatedAt);
equal([withdrawn.status, withdrawn.source], [1, 'lesson-forecast'], 'the teacher can withdraw a submitted forecast to change it');
const rewritten = await store.saveSalaryRecord('user-teacher-001', { ...withdrawn, rate: 6000, memo: `${withdrawn.memo} 多讲了。` });
equal(lf.lessonForecastAmountChange(rewritten, rewritten.forecastBasis!).changed, true, 'after withdrawing and changing, the reviewer still sees the automatic amount');

// ---- Scheduler: configuration, which months, once a day, the platform rows ----
const scheduler = await import('../app/lib/server/lesson-forecast-scheduler');
const configText = (values: Record<string, unknown>) => JSON.stringify({ enabled: true, dataDir, startMonth: '2026-12',
  postgres: { host: '/var/run/postgresql', database: 'platform', user: 'payroll-reader' }, ...values });
const parsed = scheduler.parseLessonForecastConfig(configText({}));
equal([parsed.backfillMonths, parsed.runHour, parsed.options], [2, 9, { unmarkedMode: 'online', teacherEditable: true, submit: true }], 'config defaults');
assert.throws(() => scheduler.parseLessonForecastConfig(configText({ postgres: { host: 'h', database: 'd', user: 'u', password: 'x' } })), /no passwords/); checks += 1;
assert.throws(() => scheduler.parseLessonForecastConfig(configText({ options: { unmarkedMode: 'offline' } })), /unmarkedMode/); checks += 1;
equal([
  scheduler.monthsToForecast(new Date('2027-01-01T09:00:00+09:00'), parsed),
  scheduler.monthsToForecast(new Date('2027-02-05T09:00:00+09:00'), parsed),
  scheduler.monthsToForecast(new Date('2027-04-01T09:00:00+09:00'), parsed),
  scheduler.monthsToForecast(new Date('2026-12-31T23:00:00+09:00'), parsed),
], [['2026-12'], ['2027-01', '2026-12'], ['2027-03', '2027-02'], []], 'finished months only, back two, never before December 2026');
equal([
  scheduler.dailyRunDue(new Date('2027-01-01T08:59:00+09:00'), 9, undefined),
  scheduler.dailyRunDue(new Date('2027-01-01T09:00:00+09:00'), 9, undefined),
  scheduler.dailyRunDue(new Date('2027-01-01T15:00:00+09:00'), 9, '2027-01-01'),
  scheduler.dailyRunDue(new Date('2027-01-02T09:10:00+09:00'), 9, '2027-01-01'),
], [false, true, false, true], 'once a day from 9:00 Japan time');
const platformRow = { session_id: 'teaching-session-1', course_id: 'teaching-course-1', course_title: '共通数学 IA 周六班', course_subject: '共通数学 IA',
  session_no: 2, teacher_account_id: 'acct-1', starts_at: new Date('2027-01-09T10:00:00Z'), ends_at: new Date('2027-01-09T12:00:00Z'), mode: 'hybrid',
  cancelled: false, recording_ready_at: '2027-01-09T14:00:00Z', recording_seconds: 7000, headcount_at_end: 12, headcount_counted_at: '2027-01-09T12:01:00Z', headcount_now: 13 };
equal(scheduler.sessionFromPlatformRow(platformRow)?.mode, 'both', 'platform hybrid → 线上线下都有');
equal(scheduler.sessionFromPlatformRow({ ...platformRow, mode: 'unknown', recording_ready_at: null, headcount_at_end: null, headcount_counted_at: null })?.mode, 'unmarked', 'platform unknown → 未标');
equal([scheduler.sessionFromPlatformRow({ ...platformRow, mode: 'other' }), scheduler.sessionFromPlatformRow({ ...platformRow, headcount_at_end: -1 }),
  scheduler.sessionFromPlatformRow({ ...platformRow, cancelled: 'f' })], [null, null, null], 'rows that break the promise are rejected, not guessed at');
const runResults = await scheduler.runLessonForecasts(parsed, 'scheduled', {
  now: () => new Date('2027-02-01T09:00:00+09:00'),
  sessions: async (_config, month) => ({ sessions: month === '2027-01' ? [session({ sessionId: 'session-2027-01', startsAt: '2027-01-09T10:00:00.000Z', endsAt: '2027-01-09T12:00:00.000Z' })] : [], rejected: month === '2027-01' ? 1 : 0 }),
});
equal(runResults.map((item) => [item.month, item.generated, item.rejected]), [['2027-01', 1, 1], ['2026-12', 0, 0]], 'a run covers the finished months');
const status = await store.readLessonForecastStatus(admin);
equal([status.installed, status.lastRun?.trigger, status.lastRun?.months.map((item) => item.records)], [true, 'scheduled', [1, 0]], 'the last run is kept for the administrator (counts only)');

sqlite.close();
rmSync(dataDir, { recursive: true, force: true });
console.log(`lesson-forecast self-check passed: ${checks} checks`);
