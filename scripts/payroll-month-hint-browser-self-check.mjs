// Run after NEXT_PUBLIC_BASE_PATH=/payroll npm run build:standalone.
// Separate loopback server, disposable SQLite, synthetic teachers and process-local clocks.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash, randomBytes} from 'node:crypto';
import {mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import Database from 'better-sqlite3';
import {chromium, webkit} from 'playwright';

const engine = process.env.PAYROLL_TEST_ENGINE || 'chromium';
assert.ok(['chromium','webkit'].includes(engine));
const port = engine === 'webkit' ? 3662 : 3661;
const origin = 'http://127.0.0.1:' + port;
const base = origin + '/payroll';
const out = resolve('.local', 'month-hint-qa', engine);
const dir = mkdtempSync(join(tmpdir(), 'payroll-hint-'));
const off = join(dir, 'disabled.json');
const year = new Date().getUTCFullYear() + 1;
const accounts = Array.from({length:8}, (_, i) => ({
  email:'hint-' + i + '@example.invalid', passwordDigest:randomBytes(32).toString('hex'),
}));
const password = randomBytes(14).toString('hex');
accounts[3].passwordDigest = createHash('sha256').update(password).digest('hex');
const errors = [];
let browser, clock;

function seed() {
  const db = new Database(join(dir,'payroll.sqlite'));
  try {
    for (const file of readdirSync('drizzle').filter(f=>f.endsWith('.sql')).sort()) {
      db.exec(readFileSync(join('drizzle',file),'utf8'));
    }
    const add = db.prepare(`INSERT INTO payroll_users
      (id,email,password_digest,profile_json,role,status,work_manager,created_at,updated_at)
      VALUES(?,?,?,?,'employee','active',0,?,?)`);
    const now = new Date().toISOString();
    accounts.forEach(({email,passwordDigest},i) => {
      const profile = {lastNameCn:'林',firstNameCn:'老师'+i,address:'测试地址',tel:'000',birthday:'1990-01-01',
        idType:'passport',bankType:'jp-bank',bankName:'测试银行',bankAccountNumber:'0000000',bankAccountHolder:'TEST'};
      add.run('test-month-hint-'+i,email,passwordDigest,JSON.stringify(profile),now,now);
    });
  } finally { db.close(); }
}

async function onDate(date, run) {
  clock = new Date(year + '-' + date + '+09:00');
  // Only the child server sees the offset. Timers and elapsed time continue to run normally.
  const preload = `const Native = Date, shift = ${clock.getTime()} - Native.now();
    const now = () => Native.now() + shift;
    globalThis.Date = new Proxy(Native, {
      get: (target,key) => key === 'now' ? now : target[key],
      construct: (target,args) => new target(...(args.length ? args : [now()])),
      apply: () => new Native(now()).toString()
    });`;
  const server = spawn(process.execPath,['--import','data:text/javascript,'+encodeURIComponent(preload),'dist/release/server.js'],
    {stdio:'inherit',env:{...process.env,HOSTNAME:'127.0.0.1',PORT:String(port),PAYROLL_PUBLIC_ORIGIN:origin,
      PAYROLL_DATA_DIR:dir,PAYROLL_PLATFORM_LOGIN_CONFIG:off,PAYROLL_LESSON_FORECAST_CONFIG:off,PAYROLL_PLATFORM_SUBSIDY_CONFIG:off}});
  try {
    for (let attempt=0; attempt<100; attempt++) {
      if (server.exitCode !== null) throw Error('Local server exited');
      if (await fetch(base+'/api/bootstrap-status').then(r=>r.ok).catch(()=>false)) return await run();
      await wait(100);
    }
    throw Error('Isolated /payroll build did not start');
  } finally {
    if (server.exitCode===null && !server.signalCode) {
      const exit = new Promise(done=>server.once('exit',done));
      server.kill('SIGTERM');
      await exit;
    }
  }
}

async function visit(id, width, home=false, prepare) {
  const mobile = width < 600;
  const context = await browser.newContext({viewport:{width,height:mobile ? width===320 ? 568 : 844 : 900},
    timezoneId:'America/Los_Angeles',isMobile:mobile,hasTouch:mobile});
  if (id !== 3) {
    const response = await context.request.post(base+'/api/users/login',{data:accounts[id],headers:{origin}});
    assert.equal(response.status(),200);
  }
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror',err=>errors.push(err.message));
  page.on('response',r=>{if(r.url().endsWith('/api/users/payroll-month-hint') && !r.ok()) errors.push('hint HTTP '+r.status());});
  await page.clock.setFixedTime(clock);
  if (prepare) await prepare(page);
  if (id === 3) {
    await page.goto(base+'/#/account/login');
    await page.locator('.auth-form input[type=email]').fill(accounts[id].email);
    await page.locator('.auth-form input[type=password]').fill(password);
    await page.locator('.auth-form button[type=submit]').click();
  } else await page.goto(base+(home ? '/#/' : '/#/pay/salary'));
  const picker = page.locator((home ? '.landing-card' : '.salary-workspace')+' .month-picker input');
  await picker.waitFor();
  return {context,page,picker,hint:page.locator('.payroll-month-hint')};
}

async function absent({page,hint}) {
  await page.waitForLoadState('networkidle');
  assert.equal(await hint.isVisible(),false);
}
async function check({page,hint,picker}, name) {
  await hint.waitFor();
  assert.equal(await hint.count(),1);
  assert.match(await hint.innerText(),/切换月份/);
  assert.match(await hint.innerText(),/已通过/);
  const box = await hint.boundingBox(), input = await picker.boundingBox();
  assert.ok(box.y >= -1 && box.y + box.height <= page.viewportSize().height+1, name+' initially in view');
  assert.ok(box.x >= -1 && box.x + box.width <= page.viewportSize().width+1, name+' hint fits');
  assert.ok(Math.abs(box.y-input.y) < box.height + input.height + 40, name+' near month selector');
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth+1), name+' no page overflow');
  await page.screenshot({path:join(out,name+'.png'),animations:'disabled'});
}
const dismissed = view => view.hint.waitFor({state:'hidden',timeout:900});

async function fourth() {
  const first = await visit(0,320);
  assert.equal(await first.picker.inputValue(),year+'-01');
  await check(first,'phone-320');
  const box = await first.hint.boundingBox();
  await first.page.touchscreen.tap(box.x+box.width/2,box.y+box.height/2);
  await dismissed(first);
  await first.page.reload();
  await first.picker.waitFor();
  await absent(first);
  assert.ok((await first.context.request.post(base+'/api/users/logout',{headers:{origin}})).ok());
  await first.context.close();
  const again = await visit(0,1440);
  await absent(again);
  await again.context.close();

  const phone = await visit(1,390);
  await check(phone,'phone-390');
  await phone.page.getByRole('button',{name:/新建工资记录/}).tap();
  await dismissed(phone);
  await phone.page.locator('.record-modal').waitFor();
  await phone.context.close();

  const desktop = await visit(2,1440);
  await check(desktop,'desktop');
  await desktop.picker.click();
  await dismissed(desktop);
  await desktop.page.keyboard.press('Escape');
  await desktop.context.close();

  const home = await visit(3,390,true);
  await check(home,'home');
  await home.picker.fill((year-1)+'-12');
  const selected = home.page.locator('.salary-workspace .month-picker input');
  await selected.waitFor();
  assert.ok(home.page.url().includes('#/pay/salary'));
  assert.equal(await selected.inputValue(),(year-1)+'-12');
  await absent(home);
  await selected.fill(year+'-01');
  await absent(home);
  await home.context.close();

  let release, received;
  const held = new Promise(resolve=>{release=resolve;});
  const sent = new Promise(resolve=>{received=resolve;});
  const slow = await visit(5,1440,true, async page => {
    await page.route('**/api/users/payroll-month-hint',async route=>{
      const response = await route.fetch();
      received();
      await held;
      await route.fulfill({response});
    });
  });
  await Promise.race([sent,wait(5000).then(()=>{throw Error('No request from home');})]);
  await slow.page.locator('.landing-action').filter({hasText:'工资申报'}).click();
  await slow.page.locator('.salary-workspace .month-picker input').waitFor();
  release();
  await slow.hint.waitFor();
  await slow.context.close();

  const switcher = await visit(6,1440,true);
  await check(switcher,'desktop-home');
  await switcher.picker.fill((year-1)+'-12');
  const switched = switcher.page.locator('.salary-workspace .month-picker input');
  await switched.waitFor();
  assert.equal(await switched.inputValue(),(year-1)+'-12');
  assert.ok((await switcher.context.request.post(base+'/api/users/login',{data:accounts[7],headers:{origin}})).ok());
  await switcher.page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await switcher.hint.waitFor();
  assert.equal(await switched.inputValue(),year+'-01');
  await switcher.context.close();
  console.log(engine,'PASS: delayed hint across navigation and account switch');

  const timed = await visit(4,1440);
  await timed.hint.waitFor();
  const start = Date.now();
  await timed.hint.waitFor({state:'hidden',timeout:12000});
  const elapsed = Date.now()-start;
  assert.ok(elapsed >= 7500 && elapsed < 12000, 'automatic dismissal in '+elapsed+' ms');
  await timed.context.close();
  console.log(engine,'PASS: tap hint, first action, month picker, home shortcut, refresh, re-login and timeout',elapsed);
}

try {
  seed();
  mkdirSync(out,{recursive:true});
  browser = await (engine==='webkit' ? webkit : chromium).launch();
  for (const day of [1,2,3]) {
    await onDate('01-0'+day+'T23:59:00',async()=>{
      const early = await visit(0,390);
      assert.equal(await early.picker.inputValue(),(year-1)+'-12');
      await absent(early);
      await early.context.close();
    });
  }
  await onDate('01-04T00:00:01',fourth);
  await onDate('02-04T00:00:01',async()=>{
    const next = await visit(0,390);
    await next.hint.waitFor();
    await next.context.close();
  });
  assert.deepEqual(errors,[]);
  console.log(engine,'PASS: Japan days 1–3 excluded, day 4 eligible and new month re-enabled');
} finally {
  await browser?.close();
  rmSync(dir,{recursive:true,force:true});
}
