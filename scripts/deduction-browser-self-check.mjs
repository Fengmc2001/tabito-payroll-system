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
import { createRecord, defaultPayrollMonth } from '../app/lib/payroll.ts';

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
    panels: Array.from(document.querySelectorAll('.deduction-dialog,.deduction-summary,.deduction-notice,.time-picker'))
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
  const yen = await add('05', 12000, 'JPY', '共通数学 · 第 5 回', '线下授课，含答疑');
  const yuan = await add('08', 500, 'CNY', '讲义校对', '期末习题');
  await add('12', 3000, 'JPY', '补课', '长备注'.repeat(90));
  await add('11', 3600, 'JPY', '共通物理', '线上课', false);
  const row = id => a.locator('[data-record-id="' + id + '"]');
  const dialog = a.locator('.deduction-dialog');
  await shown(a, '/review/salary', row(yen));
  assert.equal(await a.locator('.review-table-row--pending .review-deduction').count(), 0);
  await shown(reviewer.page, '/review/salary', reviewer.page.locator('[data-record-id="' + yen + '"]'));
  assert.equal(await reviewer.page.locator('.review-deduction').count(), 0);
  async function adjust(id, amount, reason, check = false) {
    await row(id).locator('.review-deduction').tap();
    const input = dialog.locator('input');
    const save = button(dialog, '保存控除');
    if (check) {
      await input.fill('12001');
      await dialog.locator('textarea').fill('保险');
      assert.ok(await save.isDisabled());
      await dialog.locator('textarea').fill('  ');
      await input.fill('500');
      assert.ok(await save.isDisabled());
    }
    await input.fill(String(amount));
    await dialog.locator('textarea').fill(reason);
    await geometry(a);
    if (check) await shot(a, 'admin');
    await save.tap();
    await dialog.waitFor({state:'hidden'});
    assert.match(await row(id).innerText(), /修改控除/);
  }
  await adjust(yen, 1000, '年金', true);
  await adjust(yen, 1500, '年金及保险费');
  await button(row(yen), '展开详情').tap();
  await button(a, '作废').tap();
  const voidDialog = a.getByRole('dialog', {name:'作废工资'});
  assert.match(await voidDialog.innerText(), /10,500/);
  assert.match(await voidDialog.innerText(), /1,500/);
  await button(voidDialog, '取消').tap();
  await row(yen).locator('.review-table-details button').tap();
  await a.setViewportSize({width:320,height:568});
  await adjust(yuan, 500, '保险费');
  console.log(engine, 'admin set/edit, mandatory reason, upper limit, reviewer UI passed');
  const summary = t.locator('.deduction-summary');
  await shown(t, '/pay/salary', summary);
  assert.match(await summary.innerText(), /年金及保险费/);
  assert.match(await summary.innerText(), /13,500/);
  assert.match(await t.locator('.summary-card--approved').innerText(), /CNY\s*0/);
  const approved = t.locator('.salary-record-section--approved');
  const rows = approved.locator('tbody tr');
  assert.match(await rows.first().innerText(), /保险费/);
  assert.match(await rows.nth(1).innerText(), /共通数学/);
  assert.match(await rows.nth(1).innerText(), /线下授课，含答疑/);
  assert.match(await t.locator('.salary-record-section--pending').innerText(), /共通物理/);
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
  await t.setViewportSize({width: 390, height: 844});
  const more = rows.last().locator('.salary-text-more');
  await more.locator('summary').tap();
  assert.equal(await more.locator(':scope > span').innerText(), '长备注'.repeat(90));
  await more.locator('summary').tap();
  await button(rows.nth(1), '详情与审批记录').tap();
  const detail = t.locator('.record-detail-modal');
  await detail.locator('.deduction-notice').first().waitFor();
  assert.match(await detail.innerText(), /10,500/);
  assert.match(await detail.innerText(), /年金及保险费/);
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
  await button(picker, '09:35').tap();
  await picker.waitFor({state:'hidden'});
  assert.equal(await start.innerText(), '09:35');
  await button(t.locator('.record-modal'), '取消').tap();
  await shown(t, '/pay/history', t.locator('.history-workspace input[type=month]'));
  await t.locator('input[type=month]').fill(month);
  await summary.waitFor();
  assert.match(await t.locator('.history-item').first().innerText(), /控除理由/);
  await geometry(t);
  console.log(engine, 'teacher views, priority, history, zero payout, long notes and touch input passed');
  await a.setViewportSize({width:390, height:844});
  await shown(a, '/review/summary', a.locator('.summary-records'));
  assert.match(await a.locator('.transfer-sheet__summary').innerText(), /13,500/);
  const result = await call(admin.context, '/api/staff/transfer-sheet?month=' + month + '&scope=all');
  assert.deepEqual(result.rows.find(r=>r.user.id===userId).approvedAmounts,{JPY:13500,CNY:0});
  const download = a.waitForEvent('download');
  await button(a, '导出 Excel').tap();
  const workbook = unzipSync(readFileSync(await (await download).path()));
  const detailXML = Object.entries(workbook).filter(([n])=>n.startsWith('xl/worksheets/')).map(([,v])=>strFromU8(v)).join('');
  for (const expected of ['控除金额','控除理由','实发金额','年金及保险费','<v>10500</v>','<v>13500</v>']) assert.ok(detailXML.includes(expected), expected);
  await shown(a, '/review/salary', row(yen));
  await row(yen).locator('.review-deduction').tap();
  await button(dialog, '撤销控除').tap();
  assert.ok(await button(dialog, '确认撤销').isDisabled());
  await dialog.locator('textarea').fill('已另行缴纳');
  await button(dialog, '确认撤销').tap();
  await dialog.waitFor({state:'hidden'});
  await t.reload();
  await t.locator('input[type=month]').fill(month);
  await summary.waitFor();
  assert.doesNotMatch(await summary.innerText(), /年金及保险费/);
  const history = await call(teacher.context, '/api/salary-records/' + yen + '/history');
  assert.equal(history.history[0].record.deduction.reason, '已另行缴纳');
  assert.equal(history.record.deduction.amount, 0);
  assert.deepEqual(errors,[]);
  console.log(engine,'Excel, reconciliation, removal and teacher audit trail passed');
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
