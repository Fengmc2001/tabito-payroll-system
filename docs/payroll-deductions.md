# 月度控除和个人申报

## 管理员

进入「工资申报 → 他人单条申报」，选好申报对象和月份，点击「添加控除」。选择币种，填写正整数金额和理由，再核对实发预览并保存。即使该员工当月尚未申报，也可以先设置。

管理员给自己设置控除时，在「申报对象」中选择「姓名（本人）」即可。

每人每月只有一笔控除。点击「修改控除」可重新填写币种、总额和理由。例如原金额为 1,000 日元，改为 1,500 日元后当月控除总额为 1,500 日元。「撤销控除」需填写撤销理由，保存后老师端的控除栏消失。操作留有审计记录。

## 老师

按日本时间，每月 1 至 3 日默认展示上月，4 日起切换至本月。切换后首次进入首页或本人申报页时，「申报月份」旁会提示可以查看往期工资。点击任意位置或等待 9 秒即可收起。同一账号每月只提示一次。在首页选择月份可直接打开该月的本人申报页。

「工资申报」和「往期工资一览」按所选月份优先显示已设置的控除和理由。未设置时不显示这一栏。申报明细保留原金额，可左右滑动查看工作内容和备注，长文本可展开。手机上先选小时，再点完整时刻即可收起选择器。点取消或背景保留原值。

## 实发计算

按员工、工作月份和币种合计审核通过的工资，再扣一次月度控除。假设同月有 12,000 和 3,000 日元两笔已通过工资，月度控除 1,500 日元，实发为 13,500 日元。人民币工资独立统计。

已通过金额不足时，实发最低为 0。差额显示为「待控除」，仅在当月同币种的工资通过审核后继续抵扣。差额不转至下个月。撤销或修改会重新计算汇总，单笔申报和原审批保持不变。

工资汇总、个人累计和审计按各人各月实发合计。部门及仅本人负责的审核范围展示已通过原额，避免重复分摊。Excel 总览列出实发，员工明细表首行展示当月控除、理由、已控除和待控除，工资明细行保留原额。调整后需重新导出已生成的表格。保存控除不会触发银行转账。

## 自托管升级

1. 更新到新版 `main`，按原流程构建。保留原服务的 `PAYROLL_DATA_DIR` 绝对路径和配置。暂停写入，备份该目录中的现有 SQLite 工资库和附件。
2. 对已完成 0009 的工资库，优先用原部署迁移器从仓库应用一次 `drizzle/0010_monthly_deductions.sql`。已应用 0010 的库跳过此步。仅替换程序文件不会自动建表。
3. 更新服务并重启，确认历史工资可见，管理员在「他人单条申报」中能选到本人。

若没有迁移器，在第 2 步从新版 `dist/release` 包根目录执行以下命令。先将 `PAYROLL_DATA_DIR` 设为原服务的数据目录。命令仅对已有 0009 表且尚无控除表的库执行。

```sh
(
  set -eu
  db="${PAYROLL_DATA_DIR:?请指定原服务的数据目录}/payroll.sqlite"
  test -s "$db" && test -s drizzle/0010_monthly_deductions.sql || exit 1
  test "$(sqlite3 -readonly "$db" "SELECT count(*) FROM sqlite_master WHERE type='table' AND name IN ('payroll_lesson_forecast_claims','payroll_platform_teachers')")" = 2
  test "$(sqlite3 -readonly "$db" "SELECT count(*) FROM sqlite_master WHERE name='payroll_monthly_deductions'")" = 0
  sqlite3 -bail "$db" <<'SQL'
BEGIN IMMEDIATE;
.read drizzle/0010_monthly_deductions.sql
COMMIT;
SQL
)
```

## 本地验证

以下检查使用临时 SQLite 数据库和虚构账号。浏览器检查需要本机已安装对应的 Playwright 浏览器。

```sh
node --import tsx scripts/deduction-self-check.mts
node --import tsx scripts/payroll-month-hint-self-check.mts
NEXT_PUBLIC_BASE_PATH=/payroll npm run build:standalone
PAYROLL_TEST_ENGINE=chromium node --import tsx scripts/deduction-browser-self-check.mjs
PAYROLL_TEST_ENGINE=webkit node --import tsx scripts/deduction-browser-self-check.mjs
PAYROLL_TEST_ENGINE=chromium node --import tsx scripts/payroll-month-hint-browser-self-check.mjs
PAYROLL_TEST_ENGINE=webkit node --import tsx scripts/payroll-month-hint-browser-self-check.mjs
```
