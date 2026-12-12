# 旅人教育工资管理系统

> **自托管服务器更新（2026-12-12）**　当前 `main` 使用 Next.js standalone 和 SQLite。请先看[月度控除及升级步骤](docs/payroll-deductions.md#自托管升级)，保留原数据目录，备份后为 0009 版本的工资库应用一次 0010 增量迁移。下方的 Cloudflare 部署说明适用于旧版。

> **2026-10-07：正常部署始终保留现有数据。** 不再执行旧版的一次性清空流程。更新时沿用原 Worker、D1 数据库 ID、R2 存储桶与密钥，运行 `npm run deploy:cloudflare` 即可；账号、工资、历史审批和附件不会重置。日本时间每月 1–3 日默认申报、审核上月工资。新增餐补、杂费、审核账号完成标记及按员工分 Sheet 的 Excel 导出。详见 [本次更新与验收](docs/update-2026-10-07.md)。

普通员工手机端的追加复查、已修复问题及真机验证边界见 [手机端复查报告](docs/mobile-review-2026-10-07.md)。

> **2026-09-14 Logo 与交通费更新：** 左上角使用公司 Logo，点击返回首页。包含交通费的工资只要保存为「未提交」，下次新建时勾选即可回填，无需提交审核。修改范围、验证结果见 [更新说明](docs/logo-travel-2026-09-14.md)。本轮无数据库迁移、不重置数据，只更新本地预览和 main。

> **2026-09-14：工资审批表格版已获确认，纳入 main。** 审批使用单一的行内展开详情，管理员可在详情底部的「管理员操作」中分配或转交审核；工资申报不新增转交入口。本轮不部署线上、不清空数据库、不新增重置标记。功能与验证边界见 [表格版说明](docs/review-table-preview.md)。测试账号和密码只保存在本地 `.local` 目录，不上传仓库。

> 2026-09-13 的一次性重置仅是历史发布记录，**不适用于现行版本**。现在的部署不要求清库确认，也不依赖重置完成标记。空数据库的首管理员规则仍为 `TabitoAdimin01@tabitoedu.com`，须使用 `BOOTSTRAP_SECRET` 并自行设置密码；已有数据库直接使用原账号。

可直接运行的工资申报、审批、员工档案、账号权限和总审计系统。界面使用左侧标签卡导航，数据库为 Cloudflare D1（SQLite 兼容），附件保存到私有 R2 存储桶。

## 已实现功能

- 三级角色：员工 `employee`、审核员 `reviewer`、管理员 `admin`，权限全部由服务端校验。
- 空数据库首次初始化：第一个账号固定为 `TabitoAdimin01@tabitoedu.com`，必须同时提交由部署者预先配置的 `BOOTSTRAP_SECRET`（至少 16 个字符）并自行设置账号密码，该账号自动获得管理员权限。
- 首次资料门禁：注册后先提交中文姓名、现住址和可多行联系方式。进入工资功能前，页面会用常驻提示、页内错误和弹窗同时列出尚缺的每一项，不再无提示地跳回资料页。
- 资料校验：生日必须是四位年份的有效日期；支持 My Number Card，My Number 番号推荐填写但不必填；登录身份证件、资格外活动许可和抚养资料均为选填；银行卡/支付宝账户截图推荐上传，允许不上传，最多 2 个附件。
- 工资申报：日本时间每月 1–3 日默认显示上月，4 日起默认本月，也可选择其他月份；未提交、待审核、已驳回、已通过完整保留，提交动作只处理所选月份的草稿。
- 包含补贴：单条和批量申报均可填写交通费、餐补、杂费；交通费与餐补按员工和币种回填最近保存的内容（未提交草稿也生效），新建时杂费留空。空白时间选择器从 12:00 打开，确认后才写入。
- 默认时区统一为日本 `Asia/Tokyo`（UTC+9）：今日、默认月份、年度、定期申报和灰度样例按日本日历计算，登录、附件与审批/审计时间按日本时间显示，不依赖浏览器或服务器的本地时区。数据库时间戳仍以 UTC 保存，历史工作日期与金额不变。
- 状态提示：成功、警示和说明会同时显示为页面内嵌提醒与右上角弹窗，字段范围、文件数量和业务校验错误也使用同一套双重提示。
- 双币种：申报时从下拉框选择日元或人民币；`JPY` 使用蓝色文字，`CNY` 使用暖红色文字。所有月度/年度统计按币种分开，不直接相加。
- 工作负责人是独立账号权限。管理员可在“账号与权限”中授予或取消，工资申报只显示当前启用的负责人；历史记录保留申报时的姓名快照。
- 工时申报由员工自行填写休息小时和分钟，系统按分钟精确计算并从总时长中扣除；不再按连续工作时长自动扣除休息时间。
- 默认部门为事务部、教学部、美术部、正社员、特殊（具体备注）。
- 动态部门：管理员可新增/删除选项。删除为软停用，历史申报保留提交时的部门名称快照。
- 按月审批：默认月份与申报页一致，管理员查看全部账号，审核员只查看权限范围内的记录；可搜索姓名选择账号，账号、月份和状态可组合筛选。所选月份有已处理申报且无待审核记录时，账号显示浅绿色“当月审核完毕”；未申报的账号不标记完成。待审、通过、驳回同时保留在工作月份内。
- 工资代报：仅管理员可为其他员工新建单条申报或批量排班；所有角色均可为本人批量申报；一次最多生成 62 条，提交失败时不会留下半批数据。同一批次使用 `requestId` 保证安全重试，不会重复创建。
- 左侧申报导航：所有账号显示“本人申报 / 本人多条申报”，只有管理员额外显示“他人单条申报 / 他人多条申报”。
- 定期申报：批量排班可保存为按月规则，支持暂停、恢复、删除和手动生成。Cloudflare 定时任务会分页处理到期规则，同一规则同一月份只生成一次。
- 审批来源可追踪：本人申报、单条代报、批量代报和定期生成都会保存工资所属人、创建人、提交人、批次及规则来源。管理员可审批全部待审记录；审核员可审批指定给自己的记录，自审仍需单独的本人授权。拥有完整资料与审批授权的账号，可另外审批所选员工全部待审记录，最终付款前仍由人工核对。
- 并发保护：本人草稿、代报草稿、账号权限和定期规则使用版本校验；整月提交、批量代报和关键审计写入使用 D1 原子批处理，过期页面不能覆盖较新的修改。
- `04 工资审核`：分为“工资审批”和“工资汇总”。汇总可展开到员工当月每条工资、附件和审批历史；默认审核员仅统计本人负责的部分，不含他人的月总收入和收款资料。Excel 第一张为工资总览，后续为每名可见员工的当月工资明细，人民币与日元分开。收款资料仍仅在完整资料授权范围导出。
- `06 员工管理`：管理员默认可用；其他账号需同时开通功能与对应员工的完整资料查看权限。授权只读，不含未提交草稿。
- `07 总审计`：当月/年度已审批支出、待审/驳回、部门分解；选择员工后，月度、年度、逐月及部门汇总都会按该账号过滤，并显示该账号当月操作追踪。
- 页面审计最多显示最近 10 条且按当前查看权限过滤；审批附件、历史附件和直接下载接口采用相同的数据权限。操作人优先显示姓名，缺失时回退到邮箱。
- 导航、提醒、审计指标、附件和转账操作使用语义一致的 SVG 图标，减少阅读纯文本的时间；图标来自 [Lucide](https://lucide.dev/)（ISC License）。

## 2026-09-10 权限调整

管理员在“账号与权限 → 查看与审核配置”中选择账号，分别设置功能入口、完整资料与工资审批授权和负责人对应审核员。**自 2026-09-13 本次调整起，完整资料授权同时允许通过或驳回所选员工的全部待审工资，不受负责人和指定审核员限制，普通员工账号也适用。** 原有授权同样生效；工资审批入口自动开放。代报、转交审核、账号管理仍仅管理员可用。撤销授权不需要重新登录；若仍是其他员工某条工资的指定审核员，保留该条审批权。非管理员自审必须单独勾选本人授权，取消后即时撤销自审权。详见 [完整资料与审批授权说明](docs/approval-grants-2026-09-13.md)。

数字输入、手机横向工资表、申报截止提醒及作废流程见 [工资申报与作废更新说明](docs/payroll-ux-and-void-2026-09-13.md)。作废保留原审批和附件，已通过工资仅管理员填写原因并核对付款后可作废。现行部署始终保留数据，旧版的一次性发布规则已停用。

2026-09-14：审核员分配改为“明确配置优先，未配置时由具备审核角色的负责人本人审核”，继续检查自审授权。已有待审记录不自动改派；同时修复交通费默认值、计费选项顺序、弹窗布局并增加日期点选。详见 [审核分配与界面更新](docs/reviewer-routing-2026-09-14.md)。

当时新增迁移 `0007`、`0008`，仅扩展结构，不清空或重算工资。旧记录未指定审核员时由管理员处理；旧审核员建立的他人自动规律停止执行，可由管理员明确接管。本次新增补贴字段存于原有 JSON，不新增迁移，不重算历史工资。

操作说明、权限矩阵和验收记录见 [权限调整说明](docs/permissions-2026-09-10.md)。

## 本地启动

需要 Node.js 22.13 或更高版本。

```bash
npm ci
cp .dev.vars.example .dev.vars
# 编辑 .dev.vars，把 BOOTSTRAP_SECRET 换成至少 16 个字符的本地专用密钥
npm run dev
```

访问 `http://localhost:3000/#/account/login`。空库首次注册时，在页面的“首次设置密钥”中填入 `.dev.vars` 里的同一值。`npm run dev` 会在启动前自动执行本地 D1 迁移。D1 会保存为 `.local/payroll-v2/` 内的 SQLite 文件，R2 附件也在同一本地状态目录；该目录已被 Git 忽略。旧版本的 `.local/payroll-demo/` 不含迁移日志，因此会原样保留，新启动命令不会改动它。

### 完整本地灰度演示（12 个账号）

灰度演示会创建泠泠、阿惟、UP、阿稳、john 和授课老师 A–G，并写入 35 条双币种工资样例。它必须使用独立的本地 D1/R2；先把 `.dev.vars` 设置为：

```dotenv
DEPLOYMENT_STAGE=gray
GRAY_ENVIRONMENT_ID=tabito-payroll-isolated-gray-v1
BOOTSTRAP_SECRET=LocalGrayBootstrap2026!
```

在一个终端启动独立灰度服务，再在另一个终端用一行命令初始化并验证：

```bash
PAYROLL_LOCAL_STATE_PATH=.local/gray-demo npm run dev -- --port 3200

PAYROLL_GRAY_BASE_URL=http://localhost:3200 PAYROLL_BOOTSTRAP_SECRET='LocalGrayBootstrap2026!' npm run gray:install
```

密码会随机生成并只保存在 Git 忽略的 `0600` 本地文件中。需要登录时运行：

```bash
PAYROLL_GRAY_BASE_URL=http://localhost:3200 npm run gray:credentials
```

完整账号、金额、币种、验证和一行清除命令见 [`docs/gray-testing.md`](docs/gray-testing.md)。原来的 `npm run demo:seed` 仍保留为两账号快速烟雾测试，但不作为完整审计初始化。

## 验证

```bash
npm run lint
npx tsc --noEmit
npm run self-check:logic
npm run self-check:timezone
npm run self-check:audit-fixes
npm run self-check:deployment
npm run self-check:preserve-deployment
npm run self-check:october
npm run self-check:delegated-ui
npm run self-check:permissions-migration
npm run build
npm audit --omit=dev
```

后端权限自检必须对一次性本地数据库运行，并按后台 → 代报 → 权限专项的顺序执行。代报测试会创建第二个管理员，之后不要在同一库重跑“最后管理员”测试：

```bash
# 先在 .dev.vars 中设置：BOOTSTRAP_SECRET="SelfCheckBootstrap2026!"
PAYROLL_LOCAL_STATE_PATH=.local/backend-audit \
npm run dev -- --port 3200

# 另一终端
PAYROLL_TEST_BASE_URL=http://localhost:3200 \
PAYROLL_TEST_ADMIN_PASSWORD='set-a-test-password' \
PAYROLL_TEST_BOOTSTRAP_SECRET='SelfCheckBootstrap2026!' \
npm run self-check:backend

PAYROLL_TEST_BASE_URL=http://localhost:3200 \
PAYROLL_TEST_ADMIN_PASSWORD='set-a-test-password' \
PAYROLL_TEST_BOOTSTRAP_SECRET='SelfCheckBootstrap2026!' \
npm run self-check:proxy

PAYROLL_TEST_BASE_URL=http://localhost:3200 \
PAYROLL_TEST_ADMIN_PASSWORD='set-a-test-password' \
PAYROLL_TEST_BOOTSTRAP_SECRET='SelfCheckBootstrap2026!' \
npm run self-check:permissions
```

2026-09-04 的完整回归结果：纯逻辑 27 个断言、代报与导航界面 18 个断言、后端账号/权限/业务 408 个断言、代报/批量/定期规则 226 个断言，全部通过。回归还覆盖一次 62 条批量代报及重放、21 条同月草稿原子提交、旧密码登录与管理员改密竞态、改密会话轮换，以及从空库依次执行 `0000`–`0006` 迁移。独立灰度库另外完成重复幂等初始化、205 项校验和安全清除。详细权限矩阵见 [`docs/backend-self-check.md`](docs/backend-self-check.md)，浏览器与鲁棒性检查见 [`docs/robustness-test-report.md`](docs/robustness-test-report.md)。

## 2026-09-06 修复更新

修复计薪少算、工时累计、收款人残留与隐藏必填、月份输入、保存/上传期间的交互、重复提示、批量申报刷新及自动草稿等问题。新增站内未保存确认和灰度退役单次执行保护。详见 [`docs/audit-fixes-2026-09-06.md`](docs/audit-fixes-2026-09-06.md)。

**服务器发布注意：当前版本的 `npm run deploy:cloudflare` 始终保留数据。已有系统必须继续使用原 D1 数据库 ID、R2 存储桶和 Worker 名称；不要新建资源替代现有绑定。发布前建议备份。**

功能修复不重算历史金额。正常部署已移除重置步骤；若检测到旧版本未完成的清理或维护状态，会停止并要求人工核对，不会自动续清。

## 部署

生产环境推荐 Cloudflare Workers + D1 + 私有 R2，与源码的运行时、SQLite 语义和文件权限模型完全一致。仓库已包含 `wrangler.jsonc`、Drizzle 迁移、生产构建/部署命令和自定义域名流程。

按 [`docs/server-deployment.md`](docs/server-deployment.md) 操作：已有系统保留原 D1/R2/Worker 配置，安装依赖后运行 `npm run deploy:cloudflare`。全新空系统才需创建资源，并配置首管理员初始化密钥。脚本会核对现有绑定、增量迁移与构建产物，失败时停止；不删除业务数据或附件。

需要在独立 D1/R2 中试用 12 个管理员、审核员和员工账号时，按 [`docs/gray-testing.md`](docs/gray-testing.md) 使用 `gray:install` 一行初始化并验证，用 `gray:retire` 一行清除并恢复正式空库。测试密码只写入本地忽略文件；生产环境不会自动写入测试数据。

### 为什么不使用 GitHub Pages

GitHub Pages 只能托管静态文件，无法运行本项目的登录 API、`HttpOnly` 会话、工资审批、D1 数据库、私有 R2 附件和服务端权限校验。因此它不能作为完整测试环境；最多只能另做一份无真实数据、无登录和无审批的 UI 样稿。本仓库保持完整服务器版本，测试部署请使用 Cloudflare Workers 或兼容的全栈服务器。

## 安全与数据

- 密码在浏览器先摘要，服务端再用随机盐 + PBKDF2-SHA-256（120,000 次）保存。
- 会话使用 24 小时 `HttpOnly` + `SameSite=Strict` Cookie，D1 只保存会话令牌的 SHA-256 摘要。
- 连续 5 次密码错误后锁定 15 分钟；停用账号、撤销会话或管理员重置密码会使旧会话失效。
- 附件只接受图片/PDF，单文件上限 10 MB；每个账号最多保存 200 个附件、合计 250 MB。R2 不开放公共访问，只能通过带会话权限检查的 API 读取。
- 审计日志不记录密码、密码摘要或原始会话令牌。
- `BOOTSTRAP_SECRET` 只通过本地忽略的 `.dev.vars` 或 Cloudflare 加密 Secret 提供，不写入 `wrangler.jsonc` 或 GitHub 仓库。
- 生产数据库、R2 附件、`.env*`、`.local/`、`.wrangler/` 不会进入 Git。

## 主要目录

- `app/components/`：左侧导航、资料、本人申报、工资代报、审批、员工管理和总审计页面。
- `app/api/`：账号、工资、代报批次、定期规则、附件、审批、部门、员工和审计 API。
- `app/lib/server/payroll-store.ts`：D1/R2 持久化、权限、状态机、快照和审计的服务端权威实现。
- `db/schema.ts` 与 `drizzle/`：可检查的 SQLite/D1 schema 与迁移。
- `scripts/`：隔离灰度初始化与清除、两账号烟雾数据、逻辑/界面/后端/代报回归脚本。
- `.github/workflows/ci.yml`：每次 push/PR 自动执行 lint、TypeScript、生产依赖审计、纯逻辑、代报界面、生产构建、两组后端回归和定时任务冒烟测试。

## 与参考站的关系

本工程是根据有权访问的公开前端行为和界面重新实现，并补齐实际可运行的后台、数据库、附件授权和审计能力。它不依赖原站 API、数据库或云存储。
