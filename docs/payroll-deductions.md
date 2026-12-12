# 工资控除和个人申报

## 管理员

进入「工资审核 → 工资审批」，选择月份，筛选「已通过」，在对应工资的操作列点「设置控除」。按该笔工资的币种填写整数金额和理由，核对弹窗中的实发金额后保存。

- 每笔工资保留一个当前控除金额。「修改控除」填写新的总额。例如已有 1,000 日元控除，改填 1,500 日元后，总控除为 1,500 日元。
- 控除不得超过该笔工资原额。全额控除时实发为 0。「撤销控除」需要另填撤销理由。变更会写入审批记录和审计日志。
- 工资汇总和 Excel 总览按币种计算已通过工资的实发额。明细保留申报原额、控除金额、理由和实发金额。保存控除不会触发银行转账。若此前已导出表格，请重新导出并核对。

## 老师

「工资申报」和「往期工资一览」按所选月份优先显示控除。申报表可以左右滑动查看工作内容和备注，较长内容可展开。手机上先选小时，再点完整时刻即可收起选择器。点取消或背景会保留原值。

## 本地验证

控除保存在已有工资记录的 JSON 中，原额字段保留，旧记录按无控除处理。无需为此新增数据表。以下检查使用临时 SQLite 数据库和虚构账号，浏览器检查需要本机已安装对应的 Playwright 浏览器。

```sh
node --import tsx scripts/deduction-self-check.mts
NEXT_PUBLIC_BASE_PATH=/payroll npm run build:standalone
PAYROLL_TEST_ENGINE=chromium node --import tsx scripts/deduction-browser-self-check.mjs
PAYROLL_TEST_ENGINE=webkit node --import tsx scripts/deduction-browser-self-check.mjs
```
