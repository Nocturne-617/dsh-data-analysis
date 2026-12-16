# 变更记录

本插件在 `0.2.0` 之前是私有开发阶段（内部只有 `0.1.0` 一个版本号），所以下面的流水按日期倒序排列，**不逐条对应版本号**。使用说明见 `README.md`，当前实现细节见 `docs/DETAIL.md`——那两份只描述「现在是什么样」，不记历史。

## 0.2.0 — 2026-12-15（首次公开）

首个公开版本。目标是做成一份可安装、可复核、可继续改的插件。

**能做的事**

- 拖入或点选 CSV / TSV / Excel（`.xlsx` / `.xls`），自动识别编码与分隔符，列类型可手工覆盖
- 宿主侧真算：描述统计、分组、相关（含偏相关）、8 种检验、3 种事后比较、OLS（含 HC1/HC3 稳健标准误）、二分类 Logistic
- 模型可按需向宿主索取计算（分析 14 条 / 3 轮、追问 8 条 / 2 轮），每一步绑定真实计算；没有计算的步骤明确标「未执行计算」
- 标准计算覆盖不到的分析（时间切片、断档与采样间隔、滑窗、滞后相关等）由模型自己写脚本、宿主在隔离环境真跑；结果与常规统计**分开展示**，关键数字可交给宿主用标准算法交叉复核
- 图表是宿主手写的静态 SVG（七种图型），不依赖任何绘图库，没有数据量上限
- 分析可切走再回来（保活），可停止与继续
- 研究档案：同一份数据只解析一次，可重开、重命名、删除
- 导出 zip：原始数据、报告、结构化结果、逐条计算明细、自定义脚本、图表 PNG，另含 `优化诊断/` 运行记录目录（提示词、模型往返、时间线、事件、环境、基线）

**工程取向**

- 运行时依赖只有 `chardet` / `iconv-lite` / `papaparse`；SheetJS 内置在 `vendor/`（0.20.3，压缩到 491 KB），避免 `blockExoticSubdeps` 装不上
- 图表、zip、markdown 渲染、统计分布函数（含学生化极差）全部自己实现，不引第三方
- 面向读者的文字不出现内部术语（代号、字段名、引擎名）——这条写进了提示词，也有验收守着

**已知边界**

- 目标 dsh `0.3.0-alpha.1`，不为更低版本做兼容
- 自定义计算的隔离是进程内 `vm`，不是 OS 级隔离（单用户本机场景够用）
- 不做混合效应、生存分析、非线性回归、交互项；需要时用自定义计算补

## 按日期的开发流水

### 2026-12-16 — 系统测试后的六项插件修复（未发版）

针对 0.2.0 系统测试确认的插件问题（不含模型自身错误）：

1. `detectDshVersion` 在 Cordis 未 inject `app` 时抛错，导致 `saveTrace` 整段被吞；改为逐候选 try，分析和追问都能写出 trace，导出「优化诊断」含运行记录。
2. 手动把编码指定成与采样结果不符时补警告；解码出现 `\uFFFD` 时也警告。
3. 直方图显式 `bins` 时严格等宽分箱，不再被 nice 步长悄悄加箱。
4. 折线图默认仍按横轴进程排序；`sort:"order"` + `order` 时遵守指定顺序，并更新提示词说明。
5. 自定义计算沙箱为提示词中的 `num` / `nums` 增加别名（保留 `toNum` / `numeric`）。
6. 重开档案时 `GET /session` 带回基于 `source.bin` 的预览，界面不再空成「请先加载文件」。

### 2026-12-15 — 首次公开前的整理：清本机痕迹、拆文档、定版本号

用户提出「确认没有多余内容、敏感信息、测试数据残留，我打算上传 github。做好文档修改」。检查结论是仓库本身干净，但有几处「只对原作者有意义、对外部读者是噪音甚至是隐私」的地方，逐条处理：

| # | 问题 | 处理 | 为什么必须改 |
|---|---|---|---|
| 1 | `vendor/xlsx-0.20.3/README.md` 写着 `cd E:\github\dsh-data-analysis`、`tmp/xlsx.min.mjs` 等本机绝对路径 | 改为「在仓库根目录执行」+ `$env:TEMP/xlsx.min.mjs`；「这正是用户实际撞到的报错」改为中性表述；升级步骤改成可直接抄的命令（含 `node verify-xlsx.mjs`） | 作者的本机目录结构不是通用信息，且不该出现在分包里 |
| 2 | README / CHANGELOG 共 8 处指向本机开发工作区的路径（`tmp/preview/*.png`、`_dsh-data-analysis-workspace/tmp/ref-p*.py`、「另一份工作区脚本」等） | 全部换成「仓库外的开发环境」「外部只读套件」「深浅两套界面截图人眼确认」等中性表述 | 读者点不开这些路径，只会以为仓库缺文件 |
| 3 | README 83 KB，其中 58% 是更新记录 | 更新记录整体迁到 `CHANGELOG.md`；README 只留「现在是什么样」，末尾给一节「变更历史」指路 | 第一次来的人要的是「怎么装、能干什么」，不是十六轮流水 |
| 4 | CHANGELOG 只有按日期的流水，没有版本锚点 | 顶部补 `## 0.2.0 — 2026-12-15（首次公开）`，分「能做的事 / 工程取向 / 已知边界」 | 可直接用作 GitHub Release 正文；也让「0.1.0 之前是私有阶段」这个事实有交代 |
| 5 | 版本号仍是 `0.1.0` | 统一改为 `0.2.0`：`package.json`、`exporter.js` 的兜底常量、README 首段、`docs/DETAIL.md` 标题。`diagnostics.js` 的版本从 `package.json` 读，自动跟随 | 按此前的约定，版本号只在上传 GitHub 时统一改——这就是那一步 |
| 6 | `.gitignore` 只有 6 行，只挡 `node_modules/` 和几种临时文件 | 补 `*.log`、`*.zip`、`out/`、`preview/`、`dist/`、`*.min.mjs`、`.DS_Store`、`Thumbs.db`、`.idea/`、`.vscode/` | 导出包、构建中间物、编辑器配置都不该进仓库 |
| 7 | `package.json` 缺仓库元数据 | 补 `keywords`、`repository`、`homepage`、`bugs` | GitHub 页面上能正确显示入口；`license` 未填，属法律选择，留给作者定 |
| 8 | README 大量提到 `verify-*` / `probe-*`，但仓库里没有这些脚本 | 新增「开发与验收脚本不随仓库分发」小节，讲清三条理由（依赖本机 Node/Python 与临时目录、带假数据会随实现漂移成噪音、`files` 白名单本就不含），并指出「想复核结论用导出包」 | 不解释就会被当成「仓库缺文件」 |

CHANGELOG 里 6 处历史表述「版本号仍未动（0.1.0，按约定只在上传时统一改）」**保留原样**——那是当时的事实，改了就成了伪造记录。

顺带核对的三件事：

- **产物与源码同步**：`node build.mjs` 重建 `client.js`，哈希与仓库内一致（68 KB），说明提交的产物确实是当前 `src/` 编出来的。
- **无本机痕迹 / 无凭据**：全库（除 `node_modules`、`.git`）扫 `C:\Users`、`E:\github`、工作区目录名、`sk-*`、`ghp_*`、`Bearer`、`password =`、邮箱与手机号——唯一命中是 `client.js` 里的变量名 `o.sessions` 与文档中描述脱敏规则的 `C:\Users\<名>`，均为误报。
- **无测试残留**：`samples/` 四个文件是构造的示例数据（`样本ID,组别,温度_C,产量_g`），不含任何真实实验数据；顶层只有源码、文档、`samples/`、`vendor/` 与产物 `client.js`。


### 2026-12-15 — 导出增加 `优化诊断/`：把「这次到底发生了什么」一起带走

用户提出：「为了方便后续的持续优化，你设计一下导出功能，除了常规的数据、分析报告、图表以外，还需要导出哪些内容」，并要求这些 debug 内容单独放一个文件夹，不影响正常查阅。

先明确一件事：**常规导出已经回答了「结论对不对」，但回答不了「为什么是这个结论」**。过去三轮排查都是这样卡住的——「AI 没有深入分析」要看当时的提示词，「输出被截断」要看模型原文，「时间趋势被漏掉」要看模型发了什么查询、宿主回了什么。这些信息当时都在内存里，会话一结束就没了。

所以按「排查一个问题需要什么」来设计，而不是按「还有什么数据没导」：

| 新增内容 | 它解决的问题 | 为什么必须是它 |
|---|---|---|
| `基线.json` | 改动有没有效果 | 把一次运行压成一行指标（轮数、计算数、`evidenceCoverage`、图表数、耗时、是否兜底）。两份包并排 diff 就能判断，不用读代码 |
| `提示词/`（系统提示全文） | 「分析得浅」「不按提示词做」 | 提示词就是模型的行为边界。看不到原文，所有关于「模型为什么不」的讨论都是猜 |
| `模型往返/NN-第M轮-请求.json` | 「它当时有什么条件」 | 模型、思考档位、token 上限、**预算剩余**、本轮允许几条计算——预算话术直接影响它敢不敢深入 |
| `模型往返/NN-第M轮-输出.txt` | 「输出为什么不能用」 | 原始文本，未经加工。截断、JSON 坏掉、只发查询不给结论，全靠它 |
| `模型往返/NN-第M轮-解析.json` | 「解析错了还是模型错了」 | 同一份原文解析成了几个步骤/几条查询，一眼分清是谁的问题 |
| `时间线.jsonl` | 「慢在哪」 | 每轮模型调用、每条计算、每阶段耗时分开记，不再靠掐表猜 |
| `事件.jsonl` | 「有没有走非正常路径」 | 降级、兜底、截断、停止、限额。一次没发生也写一行，避免「是没发生还是漏导了」 |
| `环境.json` | 「能不能复现」 | 插件版本、前端构建体积与时间（判断跑的是不是最新包）、平台、解析参数、编码原判/改判、每列类型判定依据与数值排除样例 |
| `原始记录/<run>.json` | 「脚本化对比」 | 上面所有内容的原始来源，一次运行一个文件 |

落点与生命周期是这次的两个关键决定：

| # | 决定 | 理由 |
|---|---|---|
| 1 | trace 存在档案目录的 `trace/` 下，**一次运行一个文件**（时间戳命名），不覆盖 `meta.json` | 档案是给界面读的，trace 是给改代码的人读的。重跑分析会覆盖 steps/charts，但「改之前那次」必须留着才能对比 |
| 2 | 每份档案最多留 8 份（`MAX_TRACE_FILES`），超出按时间淘汰 | 无限累积会把档案目录撑爆；8 份足够对比「改前/改后」 |
| 3 | 导出时生成 `优化诊断/`，`options.diagnostics` 默认开、可关 | 用户要的是「不影响正常查阅」：目录独立、开关独立，关掉后报告/数据/图表一样不少 |
| 4 | 绝对路径统一替换 `<HOME>` | 诊断材料是要贴给别人的，用户名不该跟着走 |
| 5 | 单文本 200000 字符、单文件 2 MB、整目录 8 MB 三道闸，超限截断并写明原始长度 | 宁可截断也要留标记：没有标记就无法区分「模型当时就说了这么点」和「导出时被砍了」 |
| 6 | `原始记录/` 里的长文本替换成「多少字、去哪看」 | 第一版直接抄全文，结果诊断目录 135 KB、占全包 75%；瘦身后 62 KB，同一份内容不再占两倍体积 |
| 7 | `evidenceCoverage` 的分母**排除宿主剖析步** | 宿主步永远没有 evidence（它就是证据本身），算进分母会让指标天然偏低、失去对比意义。另给 `hostSteps` 单列 |

实现位置：

| # | 改动 | 位置 |
|---|---|---|
| 1 | 新模块：schema 版本、文本裁剪、路径脱敏、运行环境快照、解析与列类型诊断、单轮记录、基线汇总、事件与时间线 | `diagnostics.js`（新） |
| 2 | `runQueryLoop` 每轮记录：角色（首轮/续轮/收尾）、预算快照、起止与耗时、模型原文、解析结果；每条计算记耗时与失败；走非正常路径时打事件 | `index.js` |
| 3 | 分析收尾写 trace（含三套系统提示全文、环境、基线、模型/预算配置）；追问收尾写独立 trace | `index.js` |
| 4 | `saveTrace` / `loadTraces` / `pruneTraces`：`<档案>/trace/` 下按时间命名，同秒重试加后缀不覆盖 | `store.js` |
| 5 | 导出生成 `优化诊断/` 九个部分，体积与截断情况回告到响应头 | `exporter.js` |
| 6 | 导出对话框增加「优化诊断材料」勾选项与用途说明 | `src/client.js` |
| 7 | `files` 加入 `diagnostics.js` | `package.json` |

顺手修掉一个既有 bug：追问失败分支里 `obj = { chartUpdates: [] }` 给 `const` 解构出来的变量赋值，一旦模型调用失败就会抛 `Assignment to constant variable`，用户看到的是 500 而不是「模型调用失败，图表未修改」。改成 `let` 后按原意走。

验证：新增 `verify-diagnostics` 17 项（trace 落盘与字段、三套提示词全文、每轮角色与预算、时间线含模型与计算、追问独立 trace、导出九部分齐全、常规内容未被挤掉、README 用途说明、基线可对比形状、manifest 兜底标记、环境里的解析与类型依据、脱敏无绝对路径、单文件体积、`diagnostics:false` 不带、老档案无 trace 不崩、trace 上限）。真实包结构由 `probe-bundle-tree` 打印核对：31 个文件、52.6 KB，其中诊断 62.2 KB 内容（压缩前）——测试数据只有 28 KB，系统提示占大头，真实数据下占比会明显更低。全量 21 套回归全绿。

### 2026-12-15 — 开放自定义计算：标准清单算不出的，模型自己写脚本让宿主真跑

起因是一次真实诊断。用户拿列名明显带时间的 CSV（70818 行 × 12 列）问趋势，模型却只挖变量之间的关系。逐条实测宿主四条时序路径，结果是**四条全堵，其中两条静默失败**：

| 尝试 | 实际行为 |
|---|---|
| `filter where 时间 gt …` | 返回 0 行，**不报错**（`toNumber()` 对日期串返回 `null`，日期列在数值通道恒失效） |
| `derive fn=bin col=时间 k=3600` | 全部 skipped，`n=0` |
| `corr x=时间 y=合成温度A` | 抛「配对样本不足（n=0）」 |
| `groupStats by=时间` | 70818 组、每组 1 行，截断到 30 组 |

把限制拆成三层：**硬缺失**（时间维度根本没有对应能力）、**描述遮蔽**（`where.contains` 走纯文本匹配、其实能按小时切片，但提示词里没写这一层，模型想不到）、**检索错配**（想画热图时把「时间」填进 x）。核心判断是「自由度 = 表达力 ÷ 意图空间」——与其继续往清单里加固定能力（永远加不完），不如把表达力交出去。用户定案：**完善提示词与计算原语之余提供隔离执行环境，其结果与常规结果分开展示**。

改动：

| # | 改动 | 位置 |
|---|---|---|
| 1 | 新增 `sandbox.js`：`vm` 隔离执行。数据以 **JSON 字符串**作 `__raw` 进入隔离环境、在内部 `JSON.parse`（primitive string 装箱用隔离环境自己的 `String`，不构成逃逸面），**宿主对象一个都不注入**；数学工具全部在隔离环境内用纯 JS 实现（`PRELUDE`）；`codeGeneration:{strings:false,wasm:false}` 禁 `eval`/`Function`；用户脚本与前置代码拼成一份源码**一次性** `new vm.Script(...).runInContext({timeout})` | `sandbox.js`（新） |
| 2 | `runQuery` 加 `custom` 分支：`purpose` + `code`，可选 `where` 先取子集、`timeoutMs`（夹在 500–5000） | `compute.js` |
| 3 | 交叉复核 `verifyExpectations`：模型用 `expect` 声明均值/标准差/中位数/极值/行数/相关系数/斜率，宿主用 `runQuery` 的 filter/corr/regression **重算**并逐条标 `ok`（容差 `max(|expected|*1e-3, 1e-6)`，n 与整数精确比对） | `compute.js` |
| 4 | 预计算图：`buildPrecomputedChart` 直接画脚本算出的序列，只允许 line / bar；图表 spec 用 `fromCustom` 引用，**模型不能把点抄进图表** | `compute.js`、`index.js` |
| 5 | 预算独立记账：分析最多 3 段、追问最多 2 段，不占 14 条查询预算；超限推一条 error 让模型看到「已跑满」，不中断分析 | `index.js` |
| 6 | 回灌模型与落盘分两套裁剪：`compactExecutedForModel`（表格前 40 行 + 总行数、序列只给长度与首尾点）、`trimCustomForArchive`（序列裁到前 200 点 + 总点数 + 截断标记） | `index.js` |
| 7 | 界面：`CustomRunCard`（用途 / 行数 / 耗时 / 标量 chip / 复核 chip / 附注 / 可展开脚本原文），步骤标题、图表标题、结论依据统一加紫色「自定义计算」标 | `src/client.js` |
| 8 | 报告与导出：`reportMarkdown` 单列「## 自定义计算」一节（用途、行数、耗时、复核明细表、标量表、表格前 20 行、脚本附注、脚本原文）；导出包写 `脚本/NN-用途.js` 与 `计算明细/custom.jsonl`，导出对话框新增「自定义计算的脚本原文」勾选项 | `exporter.js`、`src/client.js` |
| 9 | 提示词：`CUSTOM_CAPABILITY` 写清工具与契约；否定清单从「这些不提供，用现有能力凑」改成「标准计算不提供……不必硬试，也不要就此放弃」；新增 `USER_COPY_RULE` 禁止面向读者的文字出现内部术语；分析提示词顶部加时间维度引导 | `index.js` |
| 10 | `files` 加入 `sandbox.js`（否则发布包缺文件，装完直接 import 失败） | `package.json` |

安全边界这块返工了两次，值得记下来：

- **第一版**把行数据深拷贝后传入隔离环境并注入宿主统计函数——宿主导出的对象带着宿主 realm 的 constructor，脚本一句 `x.constructor.constructor('return process')()` 就能逃出去。
- **第二版**改成传一个工厂函数进去堵逃逸链，但 `vm.Script` 编译出的函数是在 timeout 之外被调用的，脚本里写个 `while(true){}` 直接把进程卡死（本地实测跑满 120 秒后被强制结束）。
- **最终版**才是不注入任何宿主对象 + 整段一次性 `runInContext`，timeout 才真正盖住死循环。代价是脚本里只能做「算数」，推断必须回到宿主通道——这个代价是划算的，见上文「交叉复核」。

验证：

- 能力层 `probe-custom` 22 项：正常脚本、标量/表格/序列/复核/附注解析、6 类逃逸尝试（`constructor.constructor`、`process`、`require`、`globalThis` 注入、`Function`、`eval`）全部被挡、死循环 300 ms 超时、无 `out` 报错、序列超 4000 点截断、语法错误提示、return 后仍取 `out`、`log` 只进 logs。
- 接入层 `probe-custom-query` 19 项：custom 查询、复核命中与「瞎报相关系数 0.99」被抓出、摘要文案、预计算序列出图、多序列、非 line/bar 报错、`where` 子集、超时转查询错误。
- 端到端 `verify-custom` 13/13：两轮分析、步骤带脚本原文、摘要不含内部术语、图表 13 点、`customCount=1`、读者文字无内部术语且提示词含禁止条款、报告节、导出包解出脚本与 `custom.jsonl`、第 4 段被拒并提示「跑满 3 段」、`fromCustom` 引用非 custom 报错。
- 界面 `verify-custom-ui` 14/14：两步渲染、≥3 处紫标、脚本卡各字段、常规剖析步不带标、默认收起可展开、图表标与说明、结论标；深浅两套界面截图人眼确认「分开展示」清晰可辨。
- 真实数据 70818 行实测：逐小时聚合脚本首次 850 ms（脚本内 386 ms），结果与既有手工诊断完全一致（逐小时斜率 −0.0203/小时、11:00→13:00 断档、均值复核 12.338 一致）。
- 全量 20 套回归全绿：p0 29、p1 25、p2 27、p3 26、cache 7、xlsx 5、export 20、export-ui 9、thinking 16、thinking-ui 14、markdown 21、keepalive 21、keepalive-ui 15、step-refs 11、step-refs-ui 10、chart-static 47、analyze-recovery 13、drop-ui 23、custom 13、custom-ui 14。构建产物 67 KB。

已知取舍：隔离环境是进程内 `vm`，不是 OS 级隔离——能挡脚本逃逸与死循环，但挡不住 V8 本身的漏洞；面向本机单用户场景，这个强度是匹配的。

### 2026-12-15 — 把数据文件拖进面板就能载入

用户要求「增加将文件拖入窗口内实现选择数据文件的功能」。原本只有「选择数据文件」按钮一条路，拖入时浏览器会把文件当导航目标直接打开，插件状态全丢。

| # | 改动 | 位置 |
|---|---|---|
| 1 | 抽出 `loadFile(file, note)`：点选与拖入走同一条载入路径，校验与状态清理只写一份 | `src/client.js` |
| 2 | 面板根节点接管 `dragenter/dragover/dragleave/drop`：只在拖的是文件（`types` 含 `Files`）时介入；`dragover` 必须 `preventDefault`，否则浏览器会导航；`dragleave` 用「落点是否还在面板内」判断，避免子元素之间移动时提示闪烁 | `src/client.js` |
| 3 | 投放区：铺满面板的虚线框 + 中央提示卡（`pointer-events:none`，否则会吃掉 drop 事件），配色全用主题变量，深浅两套都核对过 | `src/client.js`、`PANEL_CSS` |
| 4 | 校验前移：扩展名不在 `.csv/.tsv/.txt/.xlsx/.xls/.xlsm` 内、或超过 32 MB，直接拦下并说明原因，不再把几十 MB 转成 base64 再让宿主拒绝 | `src/client.js` |
| 5 | 多文件取第一个并在文件名旁注明（存在独立的 `fileNote`，因为状态栏随后会被「预览完成」覆盖）；分析进行中拖入只提示不换文件 | `src/client.js` |
| 6 | 预览改为按「载入序号」触发，而不是靠 `fileBase64/fileName` 变化——同一份文件再拖一次时两者都不变，原来的写法会让预览不再执行、界面停在空白 | `src/client.js` |

验证：新增 `verify-drop-ui`（23 项：投放区出现/文案/向内移动不收起/拖出收起、drop 后文件名与预览请求、xlsx 与 csv 都认、不支持扩展名报错且不发请求也不换文件、超大文件拦下、多文件取第一个并注明、忙碌时拒绝换文件、忙碌态判定）。深浅两套界面截图人眼确认过。既有 17 套 + smoke/integration/stats 回归全绿。

### 2026-12-15 — 给安装包瘦身：清掉 echarts 残留、压缩内置 SheetJS、收窄发布清单

用户反馈「插件包有些过于臃肿了，特别是我们已经不适用的 echarts 等，安装过程中会引导下载的也没必要留在本地」。

先分清三件事，因为它们的「臃肿」不是一回事：

| 位置 | 体积 | 会不会进安装包 | 处理 |
|---|---|---|---|
| `node_modules/echarts` + `zrender` + `tslib` | 61.6 MB | 不进（`files` 白名单） | **删除**。第 11 轮把 ECharts 换成手写 SVG 后代码已无引用，但这几个目录和 `package-lock.json` 里的条目一直留着——`lock` 里还写着 `echarts@6.1.0`，按 lock 装就会重新把它拉下来，这正是「安装时会去下载」的来源 |
| `vendor/xlsx-0.20.3/xlsx.mjs` | 984 KB | 进 | **压缩到 491 KB**。上游是未 minify 的单文件构建，插件只用它读表 |
| `samples/` + `docs/` | 40 KB | 进 | 从 `files` 移出，只留在仓库里（示例数据与实现说明对使用者不是运行时必需） |

改动：

| # | 改动 | 位置 |
|---|---|---|
| 1 | 删除 `node_modules` 里的 echarts / zrender / tslib（本地占用 82 MB → 20 MB） | — |
| 2 | `npm install --package-lock-only` 重生成 lock，确认 echarts / zrender / tslib 三个条目已清除 | `package-lock.json` |
| 3 | `files` 去掉 `docs` 与 `samples` | `package.json` |
| 4 | `vendor/xlsx-0.20.3/xlsx.mjs` 用 `esbuild --bundle --minify` 重压（**只压缩、不删功能、不改逻辑**，仍是零 bare import 的自包含 ESM），并在该目录 README 写清复现命令与两个 SHA-256 | `vendor/xlsx-0.20.3/` |

结果：`npm pack` 从 **411.1 kB（tgz）/ 1.5 MB（解压）/ 21 个文件** 降到 **300.7 kB / 906.5 kB / 16 个文件**。

验证：`verify-xlsx` 5/5（版本、日期 ISO、空值、多工作表、CSV 不回归）；另跑三个手工探针——`samples/sample.xlsx` 解析、现造 6000 行 × 6 列 xlsx（168 ms，日期与中文正常）、现造 biff8 `.xls`（旧二进制格式仍可读）；`verify-p1` 25/25 及其他 16 套 + smoke/integration/stats 回归全绿。

没有动的：`chardet` / `iconv-lite` / `papaparse` 三个运行时依赖（编码识别与 CSV 解析靠它们，都是 registry 包，安装不需要额外网络策略）；`esbuild` / `react` / `react-dom` 留在 `devDependencies`（构建必需，`npm ci --omit=dev` 不会装到用户机器上）。

### 2026-12-15 — 修复「AI 没有深入分析」：探索计划被当成最终结果

用户实测反馈「这次 ai 直接没有进行深入分析」。查导出包：`steps=2`（一个宿主剖析 + 一个 `executed=false` 的 `p1`「核对原始行与缺失结构」）、`charts=0`、`conclusions=0`，对话里唯一一条助手消息是「先核对原始行格式与缺失结构，再决定是否按批次切分时间序列」——那是一句**计划**，被当成分析结论交付了。`queries.jsonl` 6 条全 `ok=true`、合计 7.5 KB，说明计算通道和上下文长度都正常。

根因在 `runQueryLoop` 的收尾逻辑：它用 `lastUsable` 记住「任意一轮带 `plan` 的返回对象」，于是第 1 轮模型调用失败或输出被截断时 `obj=null` 就 `break`，最后 `return { obj: obj || lastUsable }` 把第 0 轮的探索计划当结果交了出去；又因为 `plan` 是数组，`usedFallback` 判为 false，既不兜底也不提示，用户看到的就是空壳。

| # | 改动 | 位置 |
|---|---|---|
| 1 | `runQueryLoop` 改语义：`finalObj` 只装「这一轮不再要求查算」的产物（`!queries.length \|\| isFinal`）；探索轮的计划降级为 `planHint`，只用于解释「模型原本打算做什么」，绝不当结论；新增返回 `interrupted`、`finalTruncated` | `index.js` |
| 2 | 新增 `repairTruncatedJson` / `closeJsonBrackets`：输出撞上长度上限时，从尾部往前找「成员级」截断点、补齐未闭合括号再解析，救回已写出的 `plan` 与部分 `charts`/`conclusions`，而不是整轮丢弃 | `compute.js` |
| 3 | 兜底原因细分五种（中断带模型错误与已执行次数 / `max-tokens` 截断 / 无内容 / 非 JSON / JSON 里四个字段全空）；「有东西可交」的判据改为 plan、charts、conclusions 任一非空，避免模型规规矩矩回一份全空 JSON 又被当成正常结果；提示里附模型原计划前 4 条标题 +「可点『继续分析』重试」 | `index.js` |
| 4 | 新增 `analysisStatus`（轮次、计算次数、结束原因、是否兜底、兜底原因、是否截断、计划提示）写入 `meta.json` 并回传前端，同类问题下次能自证 | `index.js`、`store.js` |
| 5 | 预算与提示词：分析超时 150s → 300s，新增 `FINAL_ROUND_RESERVE_MS=90s`（预算将尽时不再开新查询，把最后一段留给收尾出结论），`maxTokens` 8192 → 16384；提示词明确「需要数据时 charts/conclusions 留空、只给 queries」「不要先写结论再补计算」「宁可少写两条结论也不要被截断」 | `index.js` |
| 6 | 报告自证：`report.md` 表头加「分析状态」行（轮数 / 计算次数 / 结束原因 / 输出被截断 / 未经模型分析及原因），结论与图表为空时写明「本次没有得出任何结论。原因：…可点『继续分析』重试」 | `exporter.js` |
| 7 | 界面提示：兜底走 warn、有结果但 0 结论提示可重试、正常走 success；打开旧档案时按 `analysisStatus` 恢复提示 | `src/client.js` |

验证：新增 `verify-analyze-recovery`（13 项：最终轮抛错必须兜底且文案带模型错误与计算次数、兜底结果自带步骤/图表/结论且逐条标注 `host-fallback`、探索计划进提示、`analysisStatus` 落盘、四字段全空的 JSON 也判为没分析、截断 JSON 救回 plan 与部分结论并标 `outputTruncated`、正常两轮不受影响、报告有「分析状态」行与空态说明、截断修复的三个边界）。既有 16 套 + smoke/integration/stats 回归全绿。

### 2026-12-15 — 图表回退为静态出图：去掉 ECharts，同时取消所有绘图上限

起因是用户问「交互式图表（如折线）能画的点数是否有上限、横坐标长度是否有限」。查下来 `compute.js` 里有一整套上限：line/bar 200 组截断、散点 10000 点等距抽样、箱线/误差棒 200 组、直方图钳到 12 箱、热图 12 列、多系列 6 条。其中折线超限是**截断前 200** 而不是抽样，连续 X（时间戳、精确值）会只画开头一小段、视觉上却像完整趋势。提出的「连续 X 改成等距抽样 200 点」被用户否决——用户选择整体回退固定出图（理由是随时能开临时对话问图表信息，不能交互问题不大），并要求**画图时不对数据设限**；追加一句「使用类似于 matplotlib 那种方式画图也可以」。

| # | 改动 | 位置 |
|---|---|---|
| 1 | 新增宿主侧静态 SVG 渲染器：七种图型（bar/line/scatter/hist/boxplot/errorbar/heatmap）全部手写字符串，`niceScale` 取 1/2/2.5/5×10^k 整齐刻度，柱状/直方/误差棒基线钉 0，类目标签按宽度抽稀，折线数值 X 按真实位置定位 | `svg.js`（新增） |
| 2 | 去掉 ECharts：`src/chart.js` 从「ECharts 封装」改为「取 SVG 插入页面 + 栅格化导出」，`echarts` 从 devDependencies 移除，客户端产物 756 KB → 59 KB | `src/chart.js`、`package.json`、`build.mjs` |
| 3 | 出图接口：新增 `GET /session/chart`，按档案 + 图 id + 版本 + 宽度现算出图；`theme=light|dark` 时把 CSS 变量换成具体颜色（导出用），不传则保留变量让页面自适应深浅色。为它新增 `readSessionCharts`，只读图表文件、不把几十 MB 源数据读进内存 | `index.js`、`store.js` |
| 4 | 取消全部绘图上限：删掉 `MAX_CATEGORY_GROUPS` / `MAX_SCATTER_GROUPS` / `MAX_HIST_BINS` / `MAX_HEATMAP_COLS` / `MAX_MULTI_SERIES` 与散点 10000 点抽样、20 类分组放弃，`histogram` 不再钳到 12 箱；`computed.truncated` 固定 `false`、`sampled` 固定 `false`、`plotted` 记真实点数 | `compute.js` |
| 5 | 体积靠合并元素控制：折线整条线一个 `<path>`、散点 >4000 点用 2px 方块 `<path>`、柱状 >1200 类目每系列一个 `<path>`（70000 点折线 SVG < 3 MB、20000 点散点仍只一个 path） | `svg.js` |
| 6 | 导出链路改为「前端从接口取写死颜色的 SVG → canvas 栅格化」：不再依赖图表是否在界面上渲染过，档案库直接导出也能带图；PNG 魔数双端校验保留 | `src/chart.js`、`src/client.js` |
| 7 | `package.json` 的 `files` 补上 `svg.js`（发布包没有它宿主会 import 失败） | `package.json` |

验证：新增 `verify-chart-static`（47 项：七型结构、无 `<script`/`on*=`/`foreignObject`、HTML 转义、70000 点折线路径指令数、20000 点散点方块数、300/3000 类目柱子数、CSS 变量与两套写死色、headless 里 ChartView 真渲染 + `chartPngDataUrl` 出真 PNG 魔数）；改写 `verify-p0` 里三条断言旧上限的用例（bins 不再钳 12、分组不再按 20 类放弃、260 组不再截断）；原 `verify-chart-theme`（ECharts 版）删除。既有 14 套 + smoke/integration/stats 回归，除 smoke 里两条断言旧行为的用例（`op:"regression"` 当未知 op、分类应按 200 截断）外全部通过。

### 2026-12-15 — 结论里的「P1、P2」改成读者能对上的编号

用户反馈：结论里写「依据基于 P1、P2」，但界面上没有任何地方说明 P1/P2 是什么。查下来有两个来源——结论下的「依据」行把内部 id（`p4`）原样打出来，以及模型在正文里照抄了 plan 的 id（`p1`、`p2`）。

| 位置 | 改动 |
|---|---|
| `index.js` | 新增 `STEP_REF_RULE` 并串进三条分析提示词：`p1/p2` 是宿主内部标识、读者看不到，`text`/`rationale`/`resultSummary`/`reply` 里引用步骤要写标题；`basedOn` 仍填 id（机器字段） |
| `src/client.js` | 步骤标题前加 ①②③ 编号（`stepNumeral`，超过 20 用 `(21)`）；结论「依据」从「依据：p4」改成 chip：`④ 四个测温点的冗余性判断`、`图表：各组平均产量`；正文里残留的 `P1` 按 id 映射成 ② 显示（对不上任何步骤的原样保留） |
| `exporter.js` | `report.md` 的「依据」写成「步骤 4「标题」」，步骤小节与结论正文里的 `P1` 一并换成「步骤 N」 |

两个取舍：

1. **不改档案里的 id**：`p1`/`p2` 是旧档案 `basedOn` 的锚点，换掉会让历史档案的引用全断。编号只在展示层算。
2. **映射按 id→顺序，不按「P1 就是第一步」**：宿主数据剖析固定插在最前，模型的 `p1` 在界面上通常是 ②。按字面把 P1 当第 1 步会指错步骤，这恰好也是用户困惑的根源。

验证：新增 `verify-step-refs`（11 项：提示词约定、报告「依据」带标题、正文 `P1` → 步骤号、空 `basedOn` 不写空依据）与 `verify-step-refs-ui`（10 项：挂真组件断言 ①②③④ 编号、chip 文本、页面无裸 `P1`）。既有 14 套 + smoke/integration/stats 全部回归通过（smoke 仍是那条旧的 `op:"regression"` 断言）。

### 2026-12-15 — 本地实测四项：深色配色、研究过程改 markdown、导出 PNG 修复、保活与停止/继续

用户在本地跑了一个完整分析后反馈的四件事。测试里由模型能力不足造成的错误不在此列。

| # | 问题 | 修法 | 位置 |
|---|---|---|---|
| 1 | 深色模式下图表里还有浅色文字，看不清 | 配色不再写死：`readTheme` 读 dsh 主题变量并按亮度判深浅，`applyTheme` 统一覆盖标题/坐标轴/图例/提示框/缩放条/热图色标；`MutationObserver` + `matchMedia` 监听主题切换后重绘 | `src/chart.js`、`src/client.js`（`.da-chart` 背景改主题变量） |
| 2 | 「研究过程」不是 markdown，`\|` 符号成堆，宿主数据剖析挤成一行 | 新增零依赖的 `src/markdown.js`（标题/列表/粗斜体/行内代码/代码块/引用/分隔线/GFM 表格，构造 React 元素避免 XSS，链接只放行 http(s)/mailto）；研究过程的标题、方法、依据、结果、证据行、结论、对话气泡全部改用它渲染；宿主数据剖析改成真正的四列 markdown 表格 | `src/markdown.js`（新增）、`src/client.js`、`index.js`（`profileMarkdownTable`） |
| 3 | 导出包里 PNG 打不开（交互里单独存 PNG 正常） | 根因：SVG 渲染器下 `getDataURL('png')` 返回的是 percent-encoded SVG，前端按 base64 解码得到垃圾字节。前端 `chartPngDataUrl` 改异步并验魔数，不是真 PNG 就把 DOM 里的 `<svg>` 序列化后经 canvas 栅格化；服务端只认 PNG 魔数，否则跳过并计入 `skippedImages` → `x-export-notes` | `src/chart.js`、`exporter.js`、`index.js` |
| 4/5 | 切到别的对话后台就停、没有停止按钮 | 任务表 + 任务自己的 `AbortController` + 客户端任务 id，新增 `GET /session/job`、`POST /session/stop`；`/analyze` 并发回 409、被停止回 499；界面加「停止分析」，停止后主按钮变「继续分析」，重挂载时自动续上 | `index.js`、`src/client.js` |

几个取舍：

1. **md 渲染器自己写、不引依赖**：只服务插件里的说明文字，为它拉一个 markdown 库（还带 sanitize）不划算；自己写反而能精确控制哪几种语法可用、链接白名单是哪些。
2. **PNG 走 canvas 栅格化而不是让 ECharts 再画一遍**：容器里的 SVG 就是用户正在看的那张图，序列化它不会因为重绘而产生尺寸/配色偏差。
3. **停掉就是停掉，不做半程续跑**：abort 之后不把已跑的计算当结果返回（`runQueryLoop` 遇到 abort 直接抛，不落进「模型调用失败」的降级分支），界面拿到的要么是完整结果，要么是「已停止」。
4. **同档案并发回 409 而不是排队**：排队会让用户以为点了两次都算，实际只有一条在跑；直接告诉他「正在跑」更诚实。

验证：新增 `verify-keepalive`（21 项：任务表查询、409 并发、停止→499→stopped、停止后重跑、结果领回、未知 id 兜底）与 `verify-keepalive-ui`（15 项：真组件挂载，演「开始→停止→继续→切走再回来」并断言按钮文案与状态）；`verify-chart-theme`（14 项，浅/深两套变量下断言真实 fill 与 PNG 魔数）、`verify-markdown`（21 项，含 `/analyze` 里宿主表格）。既有 `verify-p0/p1/p2/p3/cache/xlsx/export/export-ui/thinking/thinking-ui` 与 `smoke/integration/stats` 全部回归通过（smoke 那条 `op:"regression"` 的旧断言仍按原样失败，属外部只读套件的过时预期（不属于本仓库））。

### 2026-12-15 — 思考模式与档位

模型选择旁边加了「思考」开关与「思考档位」，照 dsh 模型目录的 `reasoning.efforts` 渲染，并一路传到 `ctx.llm.prepareCall`。版本号仍未动。

| 位置 | 改动 |
|---|---|
| `src/client.js` | 模型选项带上 `efforts` / `defaultEffort`；新增 `ThinkingControls` 组件（具名导出，供单独渲染核对）与 `.da-toggle` / `.da-select[data-effort-select]` 样式；`/analyze`、`/chat` 请求体带 `reasoningEffort`；打开档案时从 `session.reasoningEffort` 还原 |
| `index.js` | `sanitizeReasoningEffort`（只校验形状，不维护档位白名单）；`streamLlmText` / `runQueryLoop` 透传档位；`/analyze`、`/chat` 接收并落盘；只给就沿用档案里的档位 |
| `store.js` | `meta.json` 增 `reasoningEffort`，档案列表也带出来 |
| `exporter.js` | 包内 `meta.json` 增 `reasoningEffort`；`report.md` 的「分析模型」行注明档位口径 |

三条取舍：

1. **不传等于用模型默认**，而不是插件替用户挑一档。默认值属于模型目录，硬编码在插件里迟早和宿主不一致。
2. **不维护档位白名单**：档位 id 全部来自目录，插件只做「字符串、限长 40、只允许 `[A-Za-z0-9._-]`」的形状校验，挡脏值不挡新档位。
3. **档案记口径**：同一份数据换个档位结论可能不同，所以档位进 meta、进导出包，重开档案时还原。

验证：`verify-thinking`（16 项：形状校验、两条路由透传、落盘与还原、不传不硬塞、脏值忽略、导出报告口径）+ `verify-thinking-ui`（14 项：真实组件渲染开/关/忙碌/不支持四态并断言 DOM）。既有套件全部回归通过。

### 2026-12-15 — SheetJS 改为内置（修复 pnpm 安装报错）

用户在安装时报：`[ERR_PNPM_EXOTIC_SUBDEP] Exotic dependency "xlsx" (resolved via url) is not allowed in subdependencies when blockExoticSubdeps is enabled`。原因是上一轮把 `xlsx` 升到 SheetJS CDN 的 0.20.3 tarball，URL 依赖在 `blockExoticSubdeps` 开启时会被 pnpm 拒绝。

- `vendor/xlsx-0.20.3/`（新增）：`xlsx.mjs`（0.20.3 ESM 单文件构建，无 bare import）、`LICENSE`（Apache-2.0）、`README.md`（来源 URL、SHA-256 `1A0FB062…77DB`、升级步骤与「不要换回 URL 依赖/0.18.5」的提醒）。
- `compute.js`：`import * as XLSX from 'xlsx'` → `'./vendor/xlsx-0.20.3/xlsx.mjs'`。
- `package.json`：`dependencies` 删掉 `xlsx`（现在只剩 `chardet` / `iconv-lite` / `papaparse` 三个 registry 包）；`files` 加 `"vendor"`，否则打包会漏掉它。`package-lock.json` 重新生成，已无 `xlsx` 条目。
- 安装可行性的验证改成真跑一遍 pnpm：临时 profile 目录（`nodeLinker: hoisted`、`autoInstallPeers: false`、`blockExoticSubdeps: true`）→ `pnpm pack` → `pnpm add <tgz>`，装出的 `node_modules/@local/dsh-data-analysis` 能解析 `samples/sample.xlsx`。安装验证脚本在仓库外的开发环境，不随仓库分发。
- 桌面端 `node_modules/xlsx` 已删除，确认内置副本不再依赖它。

### 2026-12-15 — 档案导出（zip 打包：数据 + 结果 + 执行轨迹）

档案库解决了「存」，还没解决「交出去」。这次加导出：一份档案打成一个 zip，里面既有给人看的报告，也有能让人自己重算的材料。版本号仍未动（0.1.0）。

**包内结构与选项**

- 恒定包含：`数据说明/meta.json`、`分析结果/analysis.json`、包内 `README.md`。这三样定下了「这份包是什么、怎么核对」的下限，不可关。
- 可选：原始数据文件、`分析结果/report.md`、`计算明细/queries.jsonl`、`数据说明/columns.csv`、`图表/*.png`。
- `queries.jsonl` 是这次的重点：每次真实计算一行（`query` / `ok` / `result` 或 `error`），报告里出现的每个数字都能在里面找到对应计算；没有绑定计算的步骤仍标「未执行计算」，不因为导出而变得像算过。

**实现取舍**

1. **zip 手写**，不引第三方压缩库：`exporter.js` 用 `zlib.deflateRawSync` + 手写本地头/中央目录/EOCD，通用位 11 置位让中文目录名在各家解压工具里都不乱码。已用 Windows 自带的 `Expand-Archive` 验证可正常解压。
2. **图表由前端提供**：宿主没有渲染器，`getDataURL` 只能在浏览器里调。界面按图表 id 登记渲染容器（`ChartCard` 的 `onReady`），导出时逐个取 2 倍像素 PNG 随请求上传；后端只做体积护栏（单张 12 MB、合计 60 MB），超限就跳过并在 `x-export-notes` 里说明。
3. **`content-disposition` 双文件名**：`filename=` 只放 ASCII（HTTP 头不允许非 ASCII，直接塞中文会抛 `Cannot convert argument to a ByteString`，这是第一版踩到的坑），中文名走 `filename*=UTF-8''`。
4. **报告只写算过的数**：`report.md` 完全由已保存的 `profile` / `steps` / `conclusions` / `chat` 渲染，不重新计算、不改写；图表段落带上传时的降级 `warnings`。

**两条入口**

- 顶栏「导出」→ 选项弹窗（5 个勾选项）→ 打包下载；当前视图的图表会带上 PNG。
- 档案库每行「导出」→ 一键导出该档案，不带图片（那份档案没渲染过）。

**验证**：新增 `verify-export.mjs`（18 项），先真跑一次 analyze 造出带图表与三次真实计算的档案，再导出并把 zip 拆开逐项核对。测试自带最小 zip 读取器（顺带证明写出来的是标准 zip），另外用系统 `Expand-Archive` 复核过中文路径。

| 检查 | 结果 |
|---|---|
| 响应是 `application/zip`、条目数为 8、含 `x-export-images` | 通过 |
| zip 可被独立解析，条目路径齐全、无绝对路径 | 通过 |
| 所有条目带 UTF-8 标志位（中文目录名不乱码） | 通过 |
| `meta.json` 的 rowCount / columns / encoding / sha256 / counts | 通过 |
| `columns.csv` 表头 + 三列、类型为中文（数值/类别） | 通过 |
| `report.md` 含研究问题、结论、步骤方法、真实分组数字、图表图片引用、版本行 | 通过 |
| `queries.jsonl` 行数 = 实际执行数，字段与结果对应 | 通过 |
| `analysis.json` 保留 steps/charts/conclusions/chat | 通过 |
| 原始数据与源文件逐字节一致；PNG 原样进包 | 通过 |
| 关图片 / 关原始数据 / 缺 id(400) / 不存在(404) / 超大图跳过并回告 | 通过 |
| 弹窗三态（默认/打包中/失败）截图 + 结构断言 9 项 | 通过 |

界面另用 `verify-export-ui.mjs` 做视觉核对：把 `ExportDialog` 组件与 `PANEL_CSS` 单独渲染成三种状态（默认 / 打包中 / 失败）截图，并断言 5 个勾选项与按钮文案、禁用态——避免出现「功能对但弹窗排版炸了」。为此把弹窗抽成独立组件、把样式抽成 `PANEL_CSS` 常量，两者都只是把内联代码搬到可单独引用的位置，行为不变。

既有套件回归：`verify-p0` 29、`verify-p1` 25、`verify-p2` 27、`verify-p3` 26、`verify-cache` 7、`verify-xlsx` 5、integration 24、stats 48 全绿；smoke 仍 47/48（同一条过期断言）。

### 2026-12-15 — 方法学扩容（P3：稳健标准误、Logistic、偏相关与哑变量）

按「让 AI 自由探索」这条主线继续补方法的缺口。此前提示词里明写着「不提供 Logistic、偏相关、分类自变量自动哑变量化」，模型遇到二分类结局或分组自变量只能绕道，绕不过就编。这次把这三样补齐，并顺手修了编码误判。版本号仍未动（0.1.0）。

**1. `regression` 支持异方差稳健标准误（`robust: "hc1" | "hc3"`）**

- HC1 用 `n/(n−k)` 缩放三明治协方差，HC3 用 `e²/(1−h)²`，杠杆值 `h` 由 `x'(X'X)⁻¹x` 逐行算；`terms` 里同时给 `se`（所选口径）与 `seClassic`，`seType` 标明用了哪种。
- 为什么不默认开：稳健 SE 改的是推断口径，不该替使用者决定。默认 classic，要稳健就显式写，`notes` 会提示「F 与 R² 仍是经典口径，检验时以稳健 t/p 为准」。
- 不认识的 `robust` 取值按 classic 处理而不是静默挑一个近似值，避免报告的 p 值和标称口径对不上。

**2. 新增 `logistic`（二分类 Logistic 回归）**

- IRLS/Newton 迭代，上限 50 次，收敛判据 `max|step| < 1e-8`；返回系数、`se`、`z`、`p`、95% CI、`oddsRatio` 与 OR 区间，以及对数似然、零模型似然、LR χ² 与 p、McFadden R²、AIC/BIC、基准率、0.5 阈值命中率、AUC。
- AUC 用秩和（Mann-Whitney）法算，不依赖 sklearn。
- 因变量必须严格 0/1：不是就给能落地的报错（列出实际取值与行数，建议 `where` 或 `derive fn=dummy`），而不是笼统的「样本不足」。结局写成「存活/死亡」这类文本时也归到这条提示上。
- 未收敛或有系数绝对值 > 8（常见于完全分离）都写进 `notes`，如实告诉模型这组 p 与 OR 不可信。

**3. 分类自变量自动哑变量化（`regression` / `logistic` 共用）**

- 非数值列自动编码为 k−1 列 0/1：水平按频次降序、并列按中文序，参照组取第一个水平，列名形如 `组别=处理B`；`dummyCoded` 回报参照组、水平列表与生成的列名，`terms` 里仍是可直接引用的列名。
- 水平只有 1 个、或超过 12 个（哑变量后参数爆炸）直接拒绝并提示用 `where` 收敛或 `derive` 合并，不硬算出一堆不可解释的系数。
- 顺带把列分类逻辑抽成 `classifyColumn`，回归、Logistic、偏相关的口径一致。

**4. `corr` 支持 `controls`（偏相关）**

- 先各自对控制变量做 OLS，再对残差求相关，`df = n − 控制项数 − 2`；返回 `partial.r/t/p/df/n` 与强度描述，原零阶 r 一并保留，方便对照「控制前 vs 控制后」。
- **控制变量允许是分类列**（批次、处理组是最常见的控制对象），自动展开成哑变量，参照组规则与回归一致；展开后控制项超过 8 个会拒绝。
- 只实现线性口径；`spearman` 与 `controls` 组合时仍按 Pearson 残差求偏相关，这点写进了 `docs/DETAIL.md` 的限制章节。

**5. `derive` 新增 `dummy`**

- `{"op":"derive","fn":"dummy","col":"组别","value":"处理B","name":"isB"}` 造 0/1 列；`value` 不在该列取值里时报错并列出前 8 个实际取值，不静默造出全 0 列。

**6. 修掉一处会毁掉整次分析的编码误判**

- 现象：小样本 CSV（少量中文列名 + 大量 ASCII）被 `chardet` 猜成 windows-1252 / ISO-8859-1，列名整体变乱码，之后每条查询都回「列不存在」，模型只能瞎改列名。
- 改法：先做严格 UTF-8 解码（`TextDecoder('utf-8',{fatal:true})`），能通过就认 UTF-8——UTF-8 是自校验编码，这个判据比采样猜测可靠得多；确实不是 UTF-8 的文件（GBK 等）不影响。被覆盖时在 `warnings` 里写明「曾判为 X，已按 UTF-8 读取」，用户仍可显式指定 `encoding`。

**验证**：新增 `verify-p3.mjs`（26 项），期望值全部由参考值生成脚本现场用 statsmodels 0.15 / scipy 1.18 生成后对照，不靠教科书记忆：

| 项 | 对照目标 | 结果 |
|---|---|---|
| 哑变量系数 / SE / t / p / CI | `statsmodels.OLS` + `C(group)` | 全部一致（相对误差 < 1e-5） |
| HC1 / HC3 标准误 | `cov_type='HC1' / 'HC3'` | 一致（< 1e-5），HC3 > 经典 SE |
| Logistic 系数 / SE / z / p / OR | `statsmodels.Logit` | 一致（< 1e-4） |
| 对数似然 / 伪 R² / AIC / BIC / LR p | 同上 | 一致 |
| AUC / 命中率 / 基准率 | `roc_auc_score` | 一致（< 1e-3） |
| 偏相关 r / t / p / df（数值与分类控制） | 残差法（`np.linalg.lstsq`） | 一致（< 1e-5） |
| 错误提示 | 非 0/1 结局、单水平、>12 水平、`dummy` 值不存在、控制项过多 | 均给出可执行的提示 |

既有套件同步回归：`verify-p0` 29、`verify-p1` 25、`verify-p2` 27、`verify-cache` 7、`verify-xlsx` 5，integration 24、stats 48 全绿。smoke 仍是 47/48，唯一失败项是旧套件把 `op:"regression"` 当「未知 op」样例，前提已被新功能推翻（外部只读套件，未改，不属于本仓库）。

### 2026-12-15 — 方法学扩容（P2：回归与事后比较）

补上此前在能力清单里明确写成「不提供」的两类方法；版本号仍未动（0.1.0，按约定只在上传时统一改）。

**1. `corr` 现在给显著性**

- 返回 `t`、双侧 `p`、`df`、95% 置信区间（Fisher z）、相关性方向与强度描述；`n < 30` 时附一句「样本偏少，p 与 r 都不稳定」。
- 依据：t 近似 `t = r·sqrt((n−2)/(1−r²))`，与 scipy `pearsonr` / `spearmanr` 的 p 对照一致。Spearman 的 p 沿用同一近似（对秩做 t 检验），在无重结数据上与 scipy 一致。

**2. 新增 `regression`（多元 OLS）**

- 输入 `y` 与数值自变量数组（≤ 12 个），输出每个系数的 `coef` / `se` / `t` / `p` / 95% CI、标准化系数、VIF、`R²` / 调整 `R²`、F 与 `fP`、`sse` / `rmse` 与残差摘要，并回报因缺失被略去的行数。
- 设计矩阵奇异（完全共线）直接报错并说明；VIF 用相关矩阵求逆的对角元素算，> 10 写进 `notes`。
- 只收数值自变量：分类变量请用 `where` 拆子集，或 `derive` 造 0/1 列——不做自动哑变量化，宁可说清边界也不暗中生成一堆列。

**3. 新增 `posthoc`（Tukey / Bonferroni / Dunn）**

- `tukey`：学生化极差分布**自己实现**（64 点 Gauss-Legendre 算无限自由度的极差 CDF，再对 `s = sqrt(χ²/ν)` 做自适应 Simpson 积掉自由度），与 `scipy.stats.studentized_range` 对照 10 个点误差 < 2e-6；不等样本量走 Tukey-Kramer。
- `bonferroni`：合并方差成对 t + `p × 对数` 校正，`adjust:"none"` 可关校正拿原始 p。
- `dunn`：秩和成对比较，带结校正，默认 Bonferroni，`adjust:"bh"` 换 Benjamini-Hochberg。
- 逐对返回 `diff` / `se` / 统计量 / 校正后 `p` / 95% CI / `significant`；组数 > 10 直接拒绝（成对数量会爆炸），结果最多列 30 对。
- 提示词里写清「先跑 `anova` 或 `kruskal_wallis`，再做事后比较」，以及「`posthoc` 的 p 已校正、单条 `corr` 的 p 未校正」。

**改了几处容易算错的地方**

- `pairwiseT` / `tukeyHSD` 的 MSE 原来只留 4 位小数，与 statsmodels 对照时误差约 3e-5；已改为 6 位。
- VIF 一开始用「把某列对其余列回归」的递归算法，但返回的 `r2` 已四舍五入到 4 位，共线时会被读成 1 而算不出值；改用相关矩阵求逆的对角元素，既准确也快。
- 客户端「本轮计算」的摘要补上 `rows` / `derive` / `missingPattern` / `regression` / `posthoc`（P1 的三个 op 之前只会显示英文 op 名）。

验证：`stats 48`、`integration 24` 全绿；新增 `verify-p2` 27 项（学生化极差 10 点对照、Tukey 三对的 diff/se/q/p/CI、Bonferroni 三对、Dunn 三对 + 结校正 + BH、OLS 系数/SE/t/p/CI/R²/F/RMSE/共线报错/VIF 提示、`runQuery` 的列名解析与错误提示、`corr` 的 pearson/spearman p、端到端 analyze）。参考值由 scipy 1.18 / statsmodels 0.15 / scikit-posthocs 现场生成（生成脚本在仓库外的开发环境）。

一处需要说明：`smoke-test` 现为 47/48，唯一失败项是旧套件里「未知 op → 抛错」的样例用了 `op:"regression"`——`regression` 现在是真 op，该前提已被本功能推翻。那是外部只读套件里的过时预期，我没有改它，也没有为了让数字好看去改自己的实现。

### 2026-12-15 — 依赖漏洞、重复解析与表达力扩展（P1）

接前一条「放开束缚」，这一轮补三件此前被标记为待办的事；版本号仍未动（0.1.0，按约定只在上传时统一改）。

**1. `xlsx` 依赖换成官方 CDN 版 0.20.3**

- `dependencies.xlsx` 由 npm 上的 `0.18.5` 改为 `https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz`。npm 上的 `xlsx` 长期停在 0.18.5 且带已知漏洞（原型污染 / ReDoS），官方修复只在自有 CDN 发布。
- 顺带修掉升级暴露的日期格式问题：`sheet_to_json({raw:false})` 会把日期输出成 `3/1/26` 这类本地格式（日月顺序不可判）。现在解析前先把日期单元格的格式串统一为 `yyyy-mm-dd hh:mm:ss` 并清掉缓存文本，日期一律以 `2026-03-01` 或 `2026-03-01 08:30:00` 输出。
- 说明：本机 npmmirror 未实现 audit 接口（404 / NOT_IMPLEMENTED），所以「无漏洞」的依据是版本来源与变更内容，不是 `npm audit` 结果。

**2. 同一份数据不再重复解析**

- 新增解析缓存（`MAX_FILE_BYTES` 之外的第二层成本控制）：键为 `文件内容 sha256 | 扩展名 | sheet | 编码 | 分隔符`，最多留 4 份、合计 60 万行，命中即复用，超出按 LRU 淘汰。
- `/preview`、`/analyze`、`/chat` 三个入口全部走缓存。这里有个真实坑：追问时传的是档案里已识别出的编码与分隔符，而预览/分析传空（自动识别），键不同会导致首次追问必然 miss；因此解析后同时登记「请求参数键」和「实际生效参数键」两个别名，淘汰时按别名是否仍被引用决定是否扣行数。
- 响应里带 `parsedFromCache`，便于观察命中情况。

**3. 表达力扩展：三个新查询、四类新图、预算制**

- 新增查询 `rows`（看原始行长什么样，≤50 行、可挑列、可过滤、行多时等距抽样）、`derive`（白名单函数造派生列，无 `eval`）、`missingPattern`（缺失结构：各列缺失率、完整行数、共同缺失列对）。派生列当轮有效，请求结束统一清理，不进档案也不污染缓存。
- 图表从 4 种扩到 7 种：`boxplot`（Tukey 五数 + 离群点）、`errorbar`（均值 ± `sd`/`se`/`ci95`）、`heatmap`（相关矩阵，可选列）；`bar`/`line` 支持多系列（宽表 `y` 数组或长表 `seriesBy`，≤6 系列）；`scatter`/`boxplot`/`line` 等支持 `log` 对数轴，含非正值时明确警告。
- 查询上限由「轮数 × 每条」改为预算制：分析 14 条 / 3 轮、对话 8 条 / 2 轮、每轮 6 条 + 150 秒墙钟。提示词里报「本轮最多 N 条、剩余总预算 M 条」，让模型自己分配，而不是被轮数切死。
- 两处易误读的图做了显式提示：多系列量级相差 20 倍以上会提示共用 Y 轴会被压平（建议 `log` 或先 `zscore`）；散点与箱线图不再强制从 0 起，否则箱体会被压成一条线。

验证：`smoke 48`、`integration 24`、`stats 48` 全部通过；专项验收新增 `verify-p1`（25 项：三个新 op、七种图型、多系列、对数轴、预算上限、派生列清理与缓存纯净）与 `verify-charts-p1`（八张图 headless 渲染截图核对），此前的 `verify-p0`（29）、`verify-cache`（7）、`verify-xlsx`（5）一并回归通过。

### 2026-12-15 — 放开对「AI 自主探索」的束缚

依据一次「模型想表达 vs 宿主实际允许」的逐条审计，处理了三类问题；版本号未动（仍 0.1.0，按约定只在上传时统一改）。

**1. 分析阶段现在也能查算（原来只能凭摘要猜方法）**

- `/analyze` 与 `/chat` 共用同一段查询循环（`runQueryLoop`）：模型提 `queries` → 宿主 `runQuery` 真算 → 结果回灌 → 模型再给最终 JSON。
- 分析最多 2 轮查询、每轮 6 条，另有 150 秒墙钟预算，超时强制收尾。原来分析阶段一次 LLM 调用都没有计算能力，步骤里写「采用 Welch t 检验」而宿主从没跑过。
- `plan` 每项支持 `evidence: [查询下标]`；界面把真实计算结果列在该步骤下，没有对应计算的步骤标「未执行计算」。
- 系统提示改为「能力清单」：明确写出宿主能算什么、不能算什么（回归、事后多重比较、派生列、原始行浏览、箱线图/热图/误差棒/多系列图暂不提供），替代让模型反复撞墙。
- 图表上限随列数放宽：`max(4, min(8, 列数))`，不再是固定的 4 张。

**2. 静默降级改为显式回报**

- 新增 `chart.warnings`：`agg` 不支持已回退、直方图分箱被钳制、漏填 X 轴取首列、分组超上限放弃分组、超过 200 组截断、散点抽样、整组无数值被略去——全部写明原因，显示在图下并随档案保存。
- 柱状图新增 `sort`：`value`（默认，按数值降序）/ `category`（按类目）/ `order`（按 `order` 数组），有序因子不再被打乱。
- 散点分组上限从 8 类提到 20 类（原来第 9 个分组会静默失去图例），超过才放弃分组并给警告。

**3. 类型系统松绑**

- `inferColumnType`：抽样 500 个值，日期 ≥60% 判 `date`，数值 ≥50%（且至少 2 个）判 `numeric`。原来要求 ≥85% 且只看 200 个值，一列「未测」就能让整列从数值列与相关矩阵里消失。
- `toNumber` 加宽：带单位（`12.3 g`）、均值±SD（`12.3±0.2`）、检出限（`<0.01`）、千分位、科学计数、会计负数、全角数字；`S01` 与日期字符串不会被误判成数字。
- 新增 `date` 类型（给出起止与跨度）与**列类型覆盖**：预览面板每列可直接指定 自动/数值/类别/日期，覆盖值随档案持久化，分析与对话都按它走。
- 摘要里回报「非空但无法解析 = N（如 未测）」与日期范围，模型能看到哪些行被排除。

**4. 其他**

- 文本表可选分隔符（自动 / 逗号 / 制表符 / 分号 / 竖线），选错分隔符不必重开文件。
- `where` 支持 `{all}` / `{any}` / `{not}` 嵌套组合（数组仍等于 all，向下兼容）。
- 修复文档与代码的三处不一致：README 与提示词里「三个 op」改为四个；客户端报错文案与 `engines` 统一为 `≥0.3.0-alpha.1`；`compute.js` 文件头残留的「SVG chart rendering」改为「查询分发」。
- 清理：`store.js` 里重复且无人引用的 `sha256Hex`；`describeComputed` 缩进错位；`parseDataFile` 的 `maxRows` 注明是预留参数。

验证：`smoke 48 项`、`integration 24 项`、`stats 48 项` 全部通过，另加本轮新增的 29 项专项验收（类型解析、警告、排序、`where` 组合、analyze 查询通道与 `evidence`、列类型持久化、模型失败兜底）。

### 2026-12-14 — 交互图表、查询通道与档案库

（此前未单独记录，这里补齐留痕。）

- 客户端源码拆到 `src/`，用 esbuild（`build.mjs`）打包成 `client.js`；`echarts`/`react`/`esbuild` 进 `devDependencies`，产物仍提交进仓库。
- 手写 SVG 图表换成 ECharts 6（SVG 渲染器）：缩放平移、悬停读数、图例筛选、PNG/SVG 导出；宿主只返回 `series`/`groups`/`computed`。
- 新增查询通道（`groupStats`/`corr`/`filter`/`test`）与 `stats.js`（8 种检验、分布函数），`/chat` 可先算再答。
- 新增档案库：`/sessions` 列表、`/session` 打开与删除、`/session/rename` 改名，界面支持打开/重命名/二次确认删除，刷新自动恢复上次档案。
- 不再落盘 `rows.json`，只留 `source.bin`；新增 32 MB 上限；`buildChart` 对幻觉列名直接抛错；`sanitizeConclusions` 丢弃悬空 `basedOn`；`engines.dsh` 收紧到 `>=0.3.0-alpha.1 <0.4.0`。
