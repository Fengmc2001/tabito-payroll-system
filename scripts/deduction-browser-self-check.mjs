// Run after NEXT_PUBLIC_BASE_PATH=/payroll npm run build:standalone.
// Always start our own loopback server with a fresh SQLite DB and the platform integrations off.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import Database from 'better-sqlite3';
import { chromium, webkit } from 'playwright';
import { strFromU8, unzipSync } from 'fflate';
import { createRecord, defaultPayrollMonth, previousMonth } from '../app/lib/payroll.ts';

const engine = process.env.PAYROLL_TEST_ENGINE || 'chromium';
const month = defaultPayrollMonth();
const out = resolve('.local', 'deduction-qa', engine);
const port = engine === 'webkit' ? 3633 : 3632;
const origin = 'http://127.0.0.1:' + port;
const base = origin + '/payroll';
const temporary = mkdtempSync(join(tmpdir(), 'payroll-deduction-ui-'));
const off = join(temporary, 'disabled.json');
const credentials = new Map();
let browser, server;
const errors = [];

function seed() {
  const db = new Database(join(temporary, 'payroll.sqlite'));
  for (const file of readdirSync('drizzle').filter(f => f.endsWith('.sql')).sort()) {
    db.exec(readFileSync(join('drizzle', file), 'utf8'));
  }
  for (const [role, name] of [['admin', '管理员'], ['reviewer', '审核员'], ['employee', '林老师']]) {
    const email = role + '@example.invalid';
    const digest = randomBytes(32).toString('hex');
    credentials.set(role, {email, passwordDigest: digest});
    const profile = {lastNameCn: name[0], firstNameCn: name.slice(1), address: '测试地址', tel: '000', birthday: '1990-01-01',
      idType: 'passport', bankType: 'jp-bank', bankName: '测试银行', bankAccountNumber: '0000000', bankAccountHolder: 'TEST'};
    const now = new Date().toISOString();
    db.prepare(`INSERT INTO payroll_users(id,email,password_digest,profile_json,role,status,work_manager,created_at,updated_at)
      VALUES(?,?,?,?,?,'active',?,?,?)`).run('user-deduction-'+role, email, digest, JSON.stringify(profile), role, Number(role === 'reviewer'), now, now);
  }
  db.close();
}
async function call(context, path, method = 'GET', data, expected = 200) {
  const result = await context.request.fetch(base + path, {method, data, headers:{origin}});
  assert.equal(result.status(), expected, method + ' ' + path);
  return result.json();
}
async function login(role, width) {
  const context = await browser.newContext({viewport: {width, height: 844}, timezoneId:'Asia/Tokyo', hasTouch:true, isMobile:true});
  const {account} = await call(context, '/api/users/login', 'POST', credentials.get(role));
  const page = await context.newPage();
  page.setDefaultTimeout(9000);
  page.on('pageerror', err => errors.push(err.message));
  return {context, page, account};
}
const button = (scope, name) => scope.getByRole('button', {name, exact: true});
const shown = async (page, route, locator) => {
  await page.goto(base + '/#' + route);
  await locator.first().waitFor();
};
async function geometry(page) {
  const result = await page.evaluate(() => ({
    fits: document.documentElement.scrollWidth <= innerWidth + 1,
    panels: Array.from(document.querySelectorAll('.deduction-dialog,.deduction-summary,.time-picker'))
      .filter(el => el.getClientRects().length).every(el => el.getBoundingClientRect().left >= -1 && el.getBoundingClientRect().right <= innerWidth + 1 && el.scrollWidth <= el.clientWidth + 1)
  }));
  assert.deepEqual(result, {fits:true, panels:true});
}
const shot = (page, name) => page.screenshot({path: join(out, name + '.png'), animations: 'disabled'});
async function verify() {
  const admin = await login('admin', 390);
  const teacher = await login('employee', 375);
  const reviewer = await login('reviewer', 390);
  const a = admin.page, t = teacher.page;
  const userId = teacher.account.id;
  const options = await call(admin.context, '/api/payroll-options');
  const manager = options.workManagers[0];
  const add = async (day, amount, currency, workContent, memo, approve = true) => {
    const rec = {...createRecord(userId), workDate: month + '-' + day, departmentKey: 'dept-teaching',
      checkUserId: manager.id, checkUser: manager.label, workContent, memo, currency, applyType: 6, rate: amount};
    const {record} = await call(admin.context, '/api/staff/payroll/records', 'POST', {targetUserId:userId, record:rec, submit:true}, 201);
    if (approve) await call(admin.context, '/api/review/salary-records/' + record.id, 'PATCH', {decision:'approve', expectedUpdatedAt:record.updatedAt});
    return record.id;
  };
  const dialog = a.locator('.deduction-dialog');
  const target = a.locator('.delegated-workspace .target-picker select');
  const create = a.getByRole('button', {name:/添加控除/});
  const edit = a.getByRole('button', {name:/修改控除/});
  const summary = t.locator('.deduction-summary');
  const approved = t.locator('.salary-record-section--approved');
  const rows = approved.locator('tbody tr');
  const salaryCard = t.locator('.summary-card--approved');
  const teacherMonth = t.locator('.salary-workspace input[type=month]');
  const staffData = (ownerId = userId) => call(admin.context, '/api/staff/payroll/records?userId=' + ownerId + '&month=' + month);
  async function adjust(currency, amount, reason, first = false, ownerId = userId) {
    await (first ? create : edit).tap();
    const input = dialog.getByLabel('控除金额', {exact:true});
    const note = dialog.getByLabel('控除理由', {exact:true});
    const save = button(dialog, '保存控除');
    await dialog.getByLabel('控除币种', {exact:true}).selectOption(currency);
    if (first) {
      await input.fill('0');
      await note.fill('保险');
      assert.ok(await save.isDisabled());
      await input.fill('500');
      await note.fill('  ');
      assert.ok(await save.isDisabled());
    }
    await input.fill(String(amount));
    await note.fill(reason);
    assert.ok(await save.isEnabled());
    await geometry(a);
    if (first) assert.match(await dialog.innerText(), /待控除/);
    if (amount === 1500) {
      assert.match(await dialog.innerText(), /13,500/);
      await shot(a, 'admin');
    }
    await save.tap();
    await dialog.waitFor({state:'hidden'});
    await edit.waitFor();
    const {deduction} = await staffData(ownerId);
    assert.deepEqual([deduction.userId,deduction.month,deduction.currency,deduction.amount,deduction.reason],
      [ownerId,month,currency,amount,reason]);
  }
  async function revoke() {
    await edit.tap();
    await button(dialog, '撤销控除').tap();
    assert.ok(await button(dialog, '确认撤销').isDisabled());
    await dialog.getByLabel('撤销理由', {exact:true}).fill('已另行缴纳');
    await button(dialog, '确认撤销').tap();
    await dialog.waitFor({state:'hidden'});
    await create.waitFor();
  }
  async function refreshTeacher(visibleText) {
    await button(t, '刷新状态').tap();
    await summary.filter({hasText:visibleText}).waitFor();
    assert.equal(await summary.count(), 1);
  }
  await shown(t, '/pay/salary', salaryCard);
  assert.equal(await summary.count(), 0);
  assert.equal(await t.getByRole('button',{name:/添加控除|修改控除/}).count(), 0);
  await shown(a, '/pay/salary/single', create);
  await target.selectOption(userId);
  await adjust('JPY', 16000, '保险费', true);
  const pre = await staffData();
  assert.equal(pre.records.length, 0);
  await refreshTeacher('保险费');
  assert.match(await summary.innerText(), /16,000/);
  assert.match(await summary.innerText(), /待控除/);
  assert.equal(await rows.count(), 0);
  await summary.evaluate(el => el.scrollIntoView({block:'center'}));
  await shot(t,'pre');
  await teacherMonth.fill(previousMonth(month));
  await summary.waitFor({state:'detached'});
  await teacherMonth.fill(month);
  await summary.waitFor();
  await target.selectOption(reviewer.account.id);
  await create.waitFor();
  assert.equal(await a.locator('.deduction-summary').count(), 0);
  await target.selectOption(userId);
  await edit.waitFor();
  await shown(reviewer.page, '/pay/salary', reviewer.page.locator('.salary-workspace'));
  assert.equal(await reviewer.page.locator('.deduction-summary').count(), 0);
  console.log(engine, 'pre-registration, mandatory amount/reason, employee and month isolation passed');

  // Two different people have a deduction in the same month, before either has wages.
  const self = admin.account.id;
  const ownOption = {label:'管理员（本人）'};
  const delegated = a.locator('.delegated-workspace');
  const adminSummary = delegated.locator('.deduction-summary');
  await target.selectOption(ownOption);
  await adjust('JPY', 2400, '本人年金', true, self);
  await button(delegated, '刷新').tap();
  await delegated.locator('.status-message').filter({hasText:'记录已刷新'}).waitFor();
  await button(a, '关闭提示弹窗').tap();
  assert.equal(await target.inputValue(), self);
  assert.match(await adminSummary.innerText(), /本人年金/);
  await target.selectOption(userId);
  await adminSummary.filter({hasText:'保险费'}).waitFor();
  assert.doesNotMatch(await adminSummary.innerText(), /本人年金/);
  await target.selectOption(ownOption);
  await adminSummary.filter({hasText:'本人年金'}).waitFor();
  await adjust('JPY', 2300, '本人年金调整', false, self);
  await button(a.locator('.app-nav'), '本人申报').tap();
  const ownSummary = a.locator('.salary-workspace .deduction-summary').filter({hasText:'本人年金调整'});
  await ownSummary.waitFor();
  assert.match(await ownSummary.innerText(), /2,300/);
  assert.equal(await a.getByRole('button',{name:/添加控除|修改控除/}).count(), 0);
  await shown(a, '/pay/salary/batch', a.locator('.batch-payroll-form'));
  await target.selectOption(ownOption);
  // Switching people awaits the unsaved-changes guard and remounts the batch form.
  await delegated.getByRole('heading', {name:'本人批量申报', exact:true}).waitFor();
  assert.equal(await target.inputValue(), self);
  await shown(a, '/pay/salary/self-batch', a.locator('.app-nav__child[aria-current=page]').filter({hasText:'本人批量申报'}));
  await target.locator('option[value="' + self + '"]:checked').waitFor({state:'attached'});
  assert.deepEqual(await target.locator('option:not([value=""])').evaluateAll(options => options.map(o => o.value)), [self]);
  await shown(a, '/pay/salary/single', edit);
  await target.selectOption(ownOption);
  await adminSummary.filter({hasText:'本人年金调整'}).waitFor();
  await revoke();
  assert.deepEqual((await call(admin.context, '/api/salary-records')).monthlyDeductions, []);
  assert.deepEqual(await staffData(), pre);
  await target.selectOption(userId);
  await adminSummary.filter({hasText:'保险费'}).waitFor();
  console.log(engine, 'administrator self-selection, refresh, personal view, edit, removal and batch scope passed');

  const yen = await add('05', 12000, 'JPY', '共通数学 · 第 5 回', '线下授课，含答疑');
  await add('08', 500, 'CNY', '讲义校对', '期末习题');
  await add('12', 3000, 'JPY', '补课', '长备注'.repeat(90));
  await add('11', 3600, 'JPY', '共通物理', '线上课', false);
  await refreshTeacher('15,000');
  assert.match(await summary.innerText(), /待控除[\s\S]*1,000/);
  assert.match(await salaryCard.innerText(), /JPY\s*0/);
  assert.match(await salaryCard.innerText(), /CNY\s*500/);
  await a.reload();
  await edit.waitFor();
  await a.setViewportSize({width:320,height:568});
  await adjust('CNY', 500, '保险费调整');
  await refreshTeacher('保险费调整');
  assert.match(await salaryCard.innerText(), /JPY\s*15,000/);
  assert.match(await salaryCard.innerText(), /CNY\s*0/);
  await a.setViewportSize({width:390,height:844});
  await adjust('JPY', 1500, '年金及保险费');
  await refreshTeacher('年金及保险费');
  assert.match(await summary.innerText(), /13,500/);
  assert.doesNotMatch(await summary.innerText(), /待控除/);
  assert.match(await salaryCard.innerText(), /JPY\s*13,500/);
  assert.match(await salaryCard.innerText(), /CNY\s*500/);
  assert.equal(await rows.count(), 3);
  assert.doesNotMatch(await approved.locator('tbody').innerText(), /控除|年金及保险费|10,500/);
  const math = rows.filter({hasText:'共通数学'});
  assert.match(await math.innerText(), /12,000/);
  assert.match(await math.innerText(), /线下授课，含答疑/);
  assert.match(await t.locator('.salary-record-section--pending').innerText(), /共通物理/);
  const {records,monthlyDeductions} = await call(teacher.context,'/api/salary-records');
  assert.equal(monthlyDeductions.length,1);
  assert.equal(monthlyDeductions[0].amount,1500);
  assert.equal(records.some(record => record.deduction != null),false);
  console.log(engine, 'monthly deduction counted once, full deduction, shortfall and currency changes passed');
  for (const [width,height] of [[320,568],[375,812],[390,844],[430,932],[844,390]]) {
    await t.setViewportSize({width,height});
    await geometry(t);
    const scroll = approved.locator('.salary-table-wrap');
    assert.ok(await scroll.evaluate(el => {el.scrollLeft=el.scrollWidth;return el.scrollLeft>0;}));
    await scroll.evaluate(el => {el.scrollLeft=0;});
    if (width === 390) {
      await summary.evaluate(el => el.scrollIntoView({block:'center'}));
      await shot(t, 'teacher');
    }
  }
  await t.setViewportSize({width:390,height:844});
  const more = rows.filter({hasText:'补课'}).locator('.salary-text-more');
  await more.locator('summary').tap();
  assert.equal(await more.locator(':scope > span').innerText(), '长备注'.repeat(90));
  await more.locator('summary').tap();
  await button(math, '详情与审批记录').tap();
  const detail = t.locator('.record-detail-modal');
  await detail.locator('.record-detail-grid').first().waitFor();
  assert.match(await detail.innerText(), /12,000/);
  assert.doesNotMatch(await detail.innerText(), /控除|年金及保险费/);
  await geometry(t);
  await shot(t, 'details');
  await button(detail, '关闭详情').tap();
  await t.setViewportSize({width:1740, height:900});
  await approved.locator('.salary-table-wrap').evaluate(el => { el.scrollLeft=0; });
  await approved.screenshot({path:join(out, 'table.png')});
  await t.setViewportSize({width:390, height:844});
  await button(t, '+ 新建工资记录').tap();
  const start = button(t, '开始时间');
  await start.tap();
  const picker = t.locator('.time-picker');
  await button(picker, '09').tap();
  await shot(t, 'time');
  await t.setViewportSize({width:568,height:320});
  await geometry(t);
  await shot(t,'landscape');
  await button(picker, '09:35').tap();
  await picker.waitFor({state:'hidden'});
  assert.equal(await start.innerText(), '09:35');
  await t.setViewportSize({width:390,height:844});
  await start.evaluate(el => el.scrollIntoView({block:'center'}));
  await shot(t,'after');
  await button(t.locator('.record-modal'), '取消').tap();
  const historyMonth = t.locator('.history-workspace input[type=month]');
  await shown(t, '/pay/history', historyMonth);
  await historyMonth.fill(month);
  await summary.waitFor();
  assert.match(await summary.innerText(), /年金及保险费/);
  assert.match(await salaryCard.innerText(), /13,500/);
  assert.equal(await t.locator('.history-item').count(), 3);
  assert.doesNotMatch(await t.locator('.history-list').innerText(), /控除|年金及保险费/);
  assert.ok(await summary.evaluate(el => el.getBoundingClientRect().top < document.querySelector('.history-item').getBoundingClientRect().top));
  await geometry(t);
  await summary.evaluate(el=>el.scrollIntoView({block:'start'}));
  await shot(t,'history');
  console.log(engine, 'teacher details, history priority, scroll, long notes and touch input passed');

  const recordSelector = '[data-record-id="' + yen + '"]';
  const row = a.locator(recordSelector);
  await shown(a, '/review/salary', row);
  await shown(reviewer.page, '/review/salary', reviewer.page.locator(recordSelector));
  for (const page of [a,reviewer.page]) {
    assert.equal(await page.getByRole('button',{name:/添加控除|设置控除|修改控除/}).count(),0);
    assert.doesNotMatch(await page.locator(recordSelector).innerText(), /控除|年金及保险费/);
  }
  await button(row, '展开详情').tap();
  await button(a, '作废').tap();
  const voidDialog = a.getByRole('dialog', {name:'作废工资'});
  assert.match(await voidDialog.innerText(), /12,000/);
  assert.doesNotMatch(await voidDialog.innerText(), /10,500|年金及保险费/);
  await button(voidDialog, '取消').tap();
  await shown(a, '/review/summary', a.locator('.summary-records'));
  assert.match(await a.locator('.transfer-sheet__summary').innerText(), /13,500/);
  const result = await call(admin.context, '/api/staff/transfer-sheet?month=' + month + '&scope=all');
  assert.deepEqual(result.rows.find(r=>r.user.id===userId).approvedAmounts,{JPY:13500,CNY:500});
  const download = a.waitForEvent('download');
  await button(a, '导出 Excel').tap();
  const workbook = unzipSync(readFileSync(await (await download).path()));
  const detailXML = Object.entries(workbook).filter(([n])=>n.startsWith('xl/worksheets/')).map(([,v])=>strFromU8(v)).join('');
  for (const expected of ['月度控除','控除理由','实发','年金及保险费','<v>12000</v>','<v>13500</v>','<v>500</v>']) assert.ok(detailXML.includes(expected), expected);
  assert.ok(!detailXML.includes('<v>10500</v>'));
  await shown(a, '/pay/salary/single', edit);
  await revoke();
  await t.reload();
  await historyMonth.fill(month);
  await t.locator('.history-item').first().waitFor();
  assert.equal(await summary.count(),0);
  assert.match(await salaryCard.innerText(), /15,000/);
  const restored = await call(teacher.context,'/api/salary-records');
  assert.deepEqual(restored.monthlyDeductions, []);
  assert.equal(restored.records.length,4);
  assert.deepEqual(errors,[]);
  console.log(engine,'review, Excel, reconciliation and removal without changing individual records passed');
}
try {
  seed();
  mkdirSync(out,{recursive:true});
  server = spawn(process.execPath,['dist/release/server.js'], {stdio:'inherit',env:{
    ...process.env, HOSTNAME:'127.0.0.1', PORT:String(port), PAYROLL_DATA_DIR:temporary, PAYROLL_PUBLIC_ORIGIN:origin,
    PAYROLL_PLATFORM_LOGIN_CONFIG:off, PAYROLL_LESSON_FORECAST_CONFIG:off, PAYROLL_PLATFORM_SUBSIDY_CONFIG:off,
  }});
  for (let i=0; i<100; i++) {
    if (server.exitCode!==null) throw Error('Isolated test server stopped');
    if (await fetch(base+'/api/bootstrap-status').then(r=>r.ok).catch(()=>false)) break;
    if (i===99) throw Error('Local /payroll build did not start');
    await wait(100);
  }
  browser = await (engine==='webkit'?webkit:chromium).launch();
  await verify();
} finally {
  await browser?.close();
  if(server?.exitCode===null) {
    const closed = new Promise(resolve => server.once('exit', resolve));
    server.kill('SIGTERM');
    await closed;
  }
  rmSync(temporary,{recursive:true,force:true});
}
