# 数据分析插件（0.2.0）

> 这份文档只描述**当前实现**：代码怎么组织、每个决定为什么这么定、边界在哪。使用说明见 [`../README.md`](../README.md)，改动流水见 [`../CHANGELOG.md`](../CHANGELOG.md)。

## 目标版本

按 **dsh 0.3.0-alpha.1**（及同代新接口）实现。模型目录只调用 `remote.models.catalog()`，不做旧版 `remote.session.modelCatalog()` 后备。不针对 Windows 桌面端 0.2.2-rc.5 做兼容。

`package.json` 的 `engines.dsh` 为 `>=0.3.0-alpha.1 <0.4.0`，与代码实际依赖一致；装到更低版本会在安装阶段被拦下。

## 使用

1. 侧边栏打开「数据分析」。
2. 选择已配置模型，然后**把数据文件拖进面板**（拖入时出现虚线投放区）或点「选择数据文件」。两条入口走同一个 `loadFile()`：扩展名须在 `.csv / .tsv / .txt / .xlsx / .xls / .xlsm` 内、体积 ≤ 32 MB；多选只取第一个并在文件名旁注明；分析进行中不接受换文件。
3. 查看编码、分隔符（文本表）、工作表（Excel）、行列数、列名与前几行。
4. 若中文乱码，改「文本编码」后点「重新预览」；分隔符识别错了可以直接在下拉里指定。
5. 需要时在「列类型」里把某列指定为 数值 / 类别 / 日期（自动判定只是猜测，覆盖值随档案保存）。
6. 可选填写研究问题；留空则做探索性分析。
7. 点「确认并开始分析」。模型可以先向宿主索取真实计算（分析 14 条 / 3 轮预算），再给出步骤与图表规格；图表数据由宿主按规格重算。
8. 在「临时对话」里继续提问，或要求改图；改图会新增版本，可在下拉框切换历史版本。

## 载入数据文件（点选与拖入）

两条入口共用 `src/client.js` 的 `loadFile(file, note)`：

- **点选**：`input[type=file]` 的 `change` 只负责把 `File` 交出去，随后清空 `value`（否则同一个文件选第二次不触发事件）。
- **拖入**：`.da-root` 上挂 `dragenter / dragover / dragleave / drop`。只在 `dataTransfer.types` 含 `Files` 时介入（拖选中的文字不触发投放区）；`dragover` 必须 `preventDefault`，否则浏览器把文件当导航目标直接打开，插件状态全丢；`dragleave` 用「落点 `relatedTarget` 是否还在面板内」判断，避免子元素之间移动时提示闪烁，`relatedTarget` 为空（拖出窗口）就收起。
- 投放区是 `.da-drop`（铺满面板的虚线框 + 中央提示卡），`pointer-events:none` 必须保留，否则它自己会吃掉 `dragover`/`drop` 导致一闪一闪。配色走主题变量，深浅两套都核对过。
- 校验前移：扩展名与 32 MB 上限在客户端先拦一次（`MAX_FILE_BYTES` 与 `index.js` 的同名常量保持一致），不必把几十 MB 转成 base64 再让宿主拒。
- 「一次只取第一个」的说明存独立的 `fileNote`，不塞进状态栏——预览请求随即会把状态栏改写成「请确认编码与预览」。
- 预览由**载入序号**（`loadSeq`）触发，而不是依赖 `fileBase64/fileName` 变化：同一份文件再拖一次时两个值都不变，靠它们判断会让预览不再执行、界面停在空白。

## 代码结构

| 文件 | 作用 |
|---|---|
| `index.js` | 宿主入口：注册 11 条路由（含出图 `GET /session/chart`）；能力清单提示词；`runQueryLoop` 查询循环（分析/对话共用，预算制）；解析缓存；派生列清理；分析任务表（`activeJobs` / `activeStops`，保活与停止） |
| `compute.js` | 纯计算：解析、编码探测、类型判定与覆盖、统计、聚合、分箱、`buildChart`（七种图型 + warnings/排序/对数轴/多系列）、`runQuery`（十个标准 op + `custom`）、`cleanupDerived`；Excel 解析用内置 SheetJS |
| `stats.js` | 统计检验与分布函数（含学生化极差、事后比较、OLS；纯数字进、纯数字出，无列/行依赖） |
| `sandbox.js` | 自定义计算的隔离执行器：`vm` 上下文内一次性跑用户脚本（数据以 JSON 文本进入、宿主对象零注入、禁 `eval`/`Function`、整段 timeout），`normalizeOutput` 做限额裁剪，`PRELUDE` 是隔离环境内的纯 JS 工具集 |
| `store.js` | 档案落盘：`$DSH_HOME/data-analysis/sessions/<id>/`；另有 `trace/` 子目录存优化诊断 trace（`saveTrace` / `loadTraces` / `pruneTraces`，最多 8 份） |
| `diagnostics.js` | 优化诊断材料：schema 版本与限额、文本裁剪与路径脱敏、运行环境快照、解析与列类型诊断、单轮往返记录、基线汇总、事件与时间线构造。只被 `index.js`（写）与 `exporter.js`（读）使用，不参与分析逻辑 |
| `exporter.js` | 导出：手写 zip（zlib deflate，无第三方依赖）、人读报告 report.md、列说明 CSV、计算明细 JSONL、`优化诊断/` 目录 |
| `src/client.js` | 客户端 UI 源码（ESM）；`ThinkingControls`（思考开关/档位）与 `ExportDialog`（导出选项）为具名导出，可脱离 dsh 外壳单独渲染核对 |
| `src/chart.js` | 图表显示层：从 `/session/chart` 取宿主算好的 SVG 插入页面（`ChartView`）、判定深浅色（`readTheme`）、PNG/SVG 导出（`chartPngDataUrl` / `exportPng` / `exportSvg`，`canvas` 栅格化） |
| `svg.js` | 宿主侧静态 SVG 渲染器：七种图型手写字符串（刻度 `niceScale`、留白、标签抽稀、图例、色标），`renderChartSvg` / `resolveSvgColors`，无 DOM、无第三方依赖 |
| `src/markdown.js` | 自写 markdown 渲染（标题/列表/粗斜体/行内代码/代码块/引用/分隔线/GFM 表格），构造 React 元素、无 `dangerouslySetInnerHTML`，链接只放行 http(s)/mailto |
| `client.js` | **构建产物**，由 `build.mjs` 生成，勿手改 |
| `build.mjs` | esbuild 打包，包成 `window.__ModuleLoader__.load` 闭包 |
| `vendor/xlsx-0.20.3/` | 内置 SheetJS（0.20.3 ESM 单文件，用 esbuild minify 压到 491 KB，另有 Apache-2.0 LICENSE 与来源说明）。不放 `dependencies` 是因为上游只发 CDN tarball，URL 依赖会被 `blockExoticSubdeps` 拒绝安装 |

## 构建

```bash
npm run build     # 产出 client.js（约 63 KB；图表改宿主出图后不再携带绘图库）
npm run build:dev                # 不压缩
```

发布清单（`package.json` 的 `files`）只放运行时必需的：9 个 js、`vendor/`、`cordis.patch.yml`、`locale/*.json`、`icon.svg`。`samples/` 与 `docs/` 只在仓库里，不进安装包。当前 `npm pack` 约 300 kB（tgz）/ 906 kB（解压）/ 16 个文件。

打包规则（与 dsh 官方插件一致）：

- `react`、`@deepseek-ai/*` 作为 **external**，由宿主 loader 解析；打进产物会产生重复实例。
- 第三方库（如需）**打进产物**，放 `devDependencies`。安装流程是 `npm ci --omit=dev`，devDependencies 不会被安装，所以产物必须提交进仓库。目前宿主侧依赖（`chardet` / `iconv-lite` / `papaparse`）本来就在 `dependencies`，客户端已无第三方库。
- 产物形状：`window.__ModuleLoader__.load({ id, factory: require => { var module={exports:{}}; ...; return module.exports } })`。

## 图表

支持 `bar` / `line` / `scatter` / `hist` / `boxplot` / `errorbar` / `heatmap`，由宿主 `svg.js` 直接生**静态 SVG 字符串**（取向同 matplotlib：一次画死，不响应任何操作），前端把这段字符串插进 DOM。出图接口 `GET /session/chart?id=&chart=&v=&w=&theme=`，不带 `theme` 保留 CSS 变量（页面内深浅色自适应），带 `theme=light|dark` 则把变量替换成具体颜色（导出用）。

各图型的数据形状：

- `bar` / `line`：`series: [{x, y}]`，按类目聚合；多系列时改为 `multi: [{name, data:[{x,y}]}]`。
- `scatter`：`series: [{x, y}]` 或 `groups: [{name, points:[{x,y}]}]`。
- `hist`：`series: [{x0, x1, y}]` + `binWidth`。
- `boxplot`：`series: [{x, min, q1, median, q3, max, n, outliers[], outlierCount}]`，Tukey 规则（须线取 1.5 IQR 内极值）。
- `errorbar`：`series: [{x, y: 均值, err, sd, n}]`，`err` 取 `sd`/`se`/`ci95`（ci95 = 1.96·se），未知取值回退 `sd` 并警告。
- `heatmap`：`series: [{x, y, v, n}]` 的对称矩阵 + `computed.cols` 列顺序；`columns` 可指定子集，有效数值 < 3 的列略去并警告。
- 多系列：`y` 传数组（宽表）或 `seriesBy`（长表），不限条数；各系列最大绝对值相差 ≥ 20 倍时提示「共用 Y 轴会被压平」。
- 对数轴：`log` 取 `true`（Y 轴）或含 `x`/`y` 的字符串；含非正值时警告并回退线性，避免画出一片空白。

绘制约定（`svg.js`）：

- `niceScale` 照 MaxNLocator 简化版：步长只取 1/2/2.5/5×10^k，刻度总是整齐数字；`baseline: true` 让柱状/直方/误差棒的轴钉在 0（不为了留白把轴拉到负数区）。散点、折线、箱线图留 6% 余量。
- `box()` 统一留白：左 66（放刻度）、下 48 或 78（标签斜排时）、上 24 或以上（有图例时按列数加高）。
- 标签抽稀 `labelStride`：按「每 46 px 一个标签、斜排每 62 px」估算步长；数据一个不少，只有名字隔几个显示。
- 折线 X 全为数值时按**数值位置**定位（175→187 是真实间隔），否则均分；缺值处断线（不把两段不相连的数据连成一条趋势）。
- 体积靠合并元素：折线整条一个 `<path>`；散点 > 4000 点用 2px 方块 `<path>`（`h2v2h-2z`）；柱状 > 1200 类目每系列一个 `<path>`。70000 点折线 < 3 MB，20000 点散点仍只有一个 path。
- 热图：格子边长上限 46 px，≥ 26 px 才标数值；右侧渐变 ColorBar 标 -1/0/+1。

主题与导出（前端 `src/chart.js` 配合）：

- SVG 里文字/网格/坐标轴取 `var(--dsw-alias-label-primary,#1c1c1e)` 这类形式，页面切深浅色不用重画。
- `readTheme(el)` 只判深浅（读容器 `color` 的亮度，> 150 算深色界面），用来决定导出时取哪一套写死颜色；具体色值在宿主 `SVG_EXPORT_THEMES`（`light` / `dark` 各一份 text/muted/grid/axis/bg）。
- `ChartView` 按容器宽度（取 40 的倍数）请求 SVG，`ResizeObserver` 变化 ≥ 40 px 才重取；SVG 用 `dangerouslySetInnerHTML` 插入——内容是本插件宿主生成的纯字符串，没有脚本与事件属性。
- `chartPngDataUrl` 现取一份写死颜色的 SVG → `Blob` → `img` → `canvas`（2 倍像素）→ `toDataURL('image/png')`，先验 `iVBORw0K` 魔数；`exporter.js` 侧再验一次 `89 50 4E 47`，不合格的图跳过并记入 `skippedImages`，由 `index.js` 写进 `x-export-notes` 响应头。

数据约束与「不静默」原则：

- **不设数据上限**：没有抽样、没有「只画前 200 组」、没有分箱/列数/系列数上限；`computed.truncated` 恒为 `false`、`sampled` 恒为 `false`、`plotted` 记真实点数。
- 散点图 `groupBy` 指向的分类列只要有 2 类以上就拆组（不再按 20 类封顶）；类目太多时图例按列排布并限高。
- `hist` 要求目标列有可用数值，箱数照 `bins` 用（只保底 2 个），自动箱数取 `max(5, ceil(sqrt(n)))`；`scatter` 必须同时给出 X 与 Y 数值列。
- `agg` 仅接受 `count` / `mean` / `sum` / `median` / `min` / `max`；给了别的值会回退 `mean`（无 Y 列回退 `count`）**并在 `warnings` 里说明**。
- `sort` 仅柱状图有效：`value`（默认，按数值降序）/ `category`（数值优先、否则按类目名）/ `order`（按 `order` 数组顺序，未列出的排在后面）。
- 漏填 X 轴会用第一列，但同时写入警告，让模型知道图不是按它的意图画的。
- 所有警告都存进 `chart.warnings`，随档案落盘并原样进入下一轮对话的图表简报。

## 查询通道（AI 按需计算）

设计意图：插件定位是「AI 开放探索」，不预设分析流程。但模型看不到原始数据，只能看宿主给的摘要；摘要不够用时它没有别的信息来源。查询通道就是补这一环——**给 AI 能力，不给流程**。

实现：`index.js` 的 `runQueryLoop()` 是**唯一**的查询通道，`/analyze` 与 `/chat` 都调它，区别只是轮数与提示词。

1. 第 0 轮：模型除 `plan` / `reply` / `chartUpdates` 外可返回 `queries`。提示词里带「能力清单」（宿主能算什么、不能算什么都写清楚，避免反复撞墙）。
2. 宿主逐条执行 `runQuery()`，成功返回结果、失败返回 `{ error }`（让模型看到「列名不存在」这类真实原因并自我修正）。每条结果带 `index`。
3. 后续轮：把结果 JSON 回灌，并报出「本轮最多 N 条、剩余总预算 M 条」；最后一轮要求 `queries` 必须为空，只给最终 JSON。

**「最终结果」的判定**：只有「这一轮不再要求查算」的产物才算数（`queries` 为空，或已到收尾轮）；而且必须真有内容——`plan` / `charts` / `conclusions` 任一非空，四个字段全空的 JSON 同样判为「没分析」，走兜底。探索轮里那份「我打算先核对一下 xxx」的 `plan` 只作为 `planHint` 保留，用于向用户解释「模型原本打算做什么」，**绝不当结论**——早前把两者混在一起，导致模型中途调用失败时静默交出一份 2 步、0 图、0 结论的空壳（见 README 更新记录「修复 AI 没有深入分析」）。收尾失败时走兜底（宿主自行统计出步骤/图表/结论，逐条标 `host-fallback`），并在提示里说明是哪一环节断的。

上限（预算制，不是方法限制）：`MAX_QUERIES_TOTAL_ANALYZE = 14`、`MAX_ROUNDS_ANALYZE = 3`、`MAX_QUERIES_TOTAL_CHAT = 8`、`MAX_ROUNDS_CHAT = 2`、`MAX_QUERIES_PER_ROUND = 6`；分析另有 `ANALYZE_BUDGET_MS = 300000` 墙钟预算，并保留 `FINAL_ROUND_RESERVE_MS = 90000`——剩余预算不足 90 秒时不再开新查询，把最后一段时间专门留给收尾出结论。每轮实际允许数 = `min(6, 剩余总量)`。

分析的 `maxTokens = 16384`；`/chat` 为 4096 且不设墙钟截止。输出撞上长度上限时，`compute.js` 的 `repairTruncatedJson()` 会从尾部往前找成员级截断点、补齐未闭合的 `}` / `]` 再解析，尽量救回已写出的 `plan` 与部分 `charts`/`conclusions`，同时以 `outputTruncated` 标记这次结果不完整。

派生列的清理：`/analyze` 与 `/chat` 都用 `workColumns = [...columns]` + 同一份 `workRows` 进循环，`cleanupDerived(rows, columns, baseColumnCount)` 在请求收尾（正常结束或异常）时删除本轮 `derive` 造出的列。这样图表与查询能用派生列，而档案里的列、解析缓存里的行对象都保持原始状态。

思考档位：两条路由都接受可选 `reasoningEffort`（字符串），经 `sanitizeReasoningEffort()` 只做形状校验（非空、≤40 字符、`[A-Za-z0-9._-]`），再随 `runQueryLoop` → `streamLlmText` 传进 `ctx.llm.prepareCall({ provider, model, maxTokens, reasoningEffort })`。`off` 表示关闭思考；**请求不带该字段就完全不传**，由模型目录的 `defaultEffort` 决定，插件不落一份档位白名单（档位 id 与名字都在 `remote.models.catalog()` 的 `model.reasoning.efforts` 里）。`/chat` 未显式给档位时沿用档案里的值（`effectiveEffort`），保证追问口径与上一次分析一致；档位写进 `meta.json` 的 `reasoningEffort`。

`compute.js` 的 `runQuery(query, columns, rows)` 支持：

- `groupStats`：按 `by` 分组，对 `value` 输出 `numericStats`（count/mean/std/min/q1/median/q3/max）；`value` 省略则只给计数。分组按样本量降序，最多 30 组并标 `truncated`。
- `corr`：`pearson` 或 `spearman`（对秩做 Pearson），返回 `n` 与 `r`（显著性见下文）；配对样本 < 3 抛错。给 `controls` 时额外算偏相关。
- `filter`：按 `where` 过滤后返回子集概况（每列的类型、缺失率、数值统计或高频取值），同时给出 `rows` / `ofRows`。
- `rows`：返回原始行（`limit ≤ 50`，可给 `columns` 与 `where`）；行数多于上限时按等距抽样，返回 `sampled` 与 `ofRows`。
- `derive`：白名单函数造派生列并推入 `columns`，同时写入每一行；`DERIVE_FUNCTIONS` 见 README。`applyDerive` 是纯函数，无 `eval`；`ratio`/`diff` 需 `y`，`bin` 需 `k`，`dummy` 需 `value`，重名直接抛错。返回 `derived` / `n` / `skipped` / `stats`，`ratio`/`diff` 额外给 `corrWithSecond`。
- `missingPattern`：各列 `missing` / `missingRate`、`completeRows`、缺失行数分布、`coMissingPairs`（共同缺失最多的列对，Top 5）。
- `regression`：多元 OLS。`y` 为因变量、`x` 为自变量（字符串或数组，≤ 12，数值列原样、分类列自动哑变量）；`buildRegressionDesign` 对齐并丢弃含缺失的行（`dropped` 计数）后调 `stats.ols()`，可传 `robust: "hc1"|"hc3"`。返回每个系数的 `coef/se/seClassic/t/p/ci`、标准化系数、`vif`（相关矩阵求逆对角）、`r2/adjR2`、`F/fP`、`sse/sst/mse/rmse`、`residual`、`notes`，以及 `dummyCoded`（参照组与生成列名）。设计矩阵奇异抛错。
- `logistic`：二分类 Logistic 回归，设计与 `regression` 共用 `buildRegressionDesign`（含哑变量与丢行计数），数学在 `stats.logistic()`。
- `posthoc`：`by` + `value` + `kind`。`tukey` → `stats.tukeyHSD`、`bonferroni` → `stats.pairwiseT`、`dunn` → `stats.dunn`；每组至少 2 个数值才入组，组数 > 10 直接拒绝（成对数量爆炸），结果最多 `MAX_POSTHOC_PAIRS = 30` 对，并回报 `groupsIncluded` / `significantPairs`。
- `test`：统计检验，`kind` 决定具体方法。列解析在 `compute.js`，数学在 `stats.js`（纯数字数组进出，便于单测）。

`test` 的 8 种类型：

| kind | 方法 | 参数 | 效应量 |
|---|---|---|---|
| `t_test` | Welch（默认）/ Student / 配对 t | `by`+`value`，或 `x`+`y`+`paired` | Cohen's d、Hedges' g |
| `mann_whitney` | Mann-Whitney U（正态近似 + 结校正 + 连续性校正） | `by`+`value`（恰好两组） | 秩二列相关 r |
| `wilcoxon` | 配对符号秩（正态近似） | `x`+`y` | 秩相关 r |
| `anova` | 单因素方差分析 | `by`+`value` | η²、ω² |
| `kruskal_wallis` | 秩和检验（结校正） | `by`+`value` | ε² |
| `chi_square` | 卡方独立性检验 | `x`+`y` | Cramér's V |
| `normality` | D'Agostino-Pearson（偏度 + 峰度，n ≥ 8） | `value` | — |
| `levene` | Brown-Forsythe（以中位数为中心） | `by`+`value` | — |

返回统一含 `p`、`alpha`；t 检验与配对检验额外返回 `diffCI`（按 t 分布临界值算，不是正态近似）。卡方在最小期望频数 < 5 时返回 `notes` 警告。

分布函数（`betai`、`gammaincLower`、`normalCdf` 等）与检验结果已对照 R 的 `sleep` 数据集和可手算样例验证：Welch t = −1.8608、df = 17.776、p = 0.0794、95% CI [−3.3655, 0.2055]，与 `t.test` 输出一致。

`corr` 的 p 用 t 近似 `t = r·sqrt((n−2)/(1−r²))`，CI 用 Fisher z；与 scipy `pearsonr` / `spearmanr` 对照一致。`n < 30` 时返回 `note` 提示样本偏少。

`corr` 的 `controls` 走偏相关：对 x、y 分别做 `ols([1, controls], target)`，取残差后求 Pearson r，`t` 用 `df = n − 控制项数 − 2`。控制变量经 `classifyColumn` 判定类型：分类列展开成 k−1 个 0/1 项（参照组与回归一致），展开后超过 8 项拒绝。注意口径：即使 `method:"spearman"`，偏相关仍按 Pearson 残差法算（先残差化再排秩会破坏“控制”的线性含义），这一点在返回值里不隐藏——`partial` 只出现在给了 `controls` 的结果里。

`classifyColumn(subset, name, role)` 是回归 / Logistic / 偏相关共用的列类型判据：非空值里 ≥50% 能转成数就算数值列，否则按分类列处理——水平按频次降序、并列按 `localeCompare(zh)`，参照组取第一个水平；水平数 1 或 > 12 直接抛错（提示 `where` 收敛 / `derive` 合并）。

`ols(y, predictors, { robust })` 的稳健标准误：`HC1` 用 `n/(n−k)` 缩放三明治 `(X'X)⁻¹X'diag(eᵢ²)X(X'X)⁻¹`，`HC3` 用 `eᵢ²/(1−hᵢ)²`，杠杆值 `hᵢ = xᵢ'(X'X)⁻¹xᵢ`。`terms` 同项给 `se`（所选口径）与 `seClassic`，`seType` 标明口径；`F`、`R²` 仍是经典口径，`notes` 会写明。与 statsmodels `cov_type='HC1'/'HC3'` 的 `bse` 对照误差 < 1e-5。

`logistic(y, predictors, { alpha })`：IRLS/Newton（`β ← β + (X'WX)⁻¹X'(y−p)`），50 次上限、`max|step| < 1e-8` 判收敛；`cov = (X'WX)⁻¹`，`z = coef/se`（正态近似），`OR = exp(coef)`。似然口径：`logLik`、零模型 `logLikNull`、`LR = 2(ll − ll0)` 与 `df = k − 1`、`McFadden = 1 − ll/ll0`、`AIC = −2ll + 2k`、`BIC = −2ll + k·ln n`。判别力：`accuracy` 用 0.5 阈值，`auc` 用秩和（Mann-Whitney U / (n₁n₀)）法。未收敛或 `max|coef| > 8`（多因完全分离）写 `notes`。系数与 statsmodels `Logit` 对照误差 < 1e-4。

`posthoc` 的三种方法都在 `stats.js`：

- `tukeyHSD`：MSE 取自单因素 ANOVA；`se = sqrt(MSE/2·(1/n_a+1/n_b))`、`q = |diff|/se`、`p = studentizedRangeP(q, k, df)`，CI 用 `q_{1−α}·se`。
- `pairwiseT`：`se = sqrt(MSE·(1/n_a+1/n_b))`，`pAdj = min(1, p·m)`，CI 用 `t_{1−α/m}`。
- `dunn`：秩的方差 `N(N+1)/12 − Σ(t³−t)/(12(N−1))`，`z = (R̄_a−R̄_b)/sqrt(σ²(1/n_a+1/n_b))`，校正可选 Bonferroni 或 BH。

`studentizedRangeCdf` 是自实现的：无限自由度用 64 点 Gauss-Legendre 积 `k∫φ(x)[Φ(x)−Φ(x−r)]^{k−1}dx`；有限自由度再对 `s = sqrt(χ²_ν/ν)` 的密度做自适应 Simpson（误差 1e-10）。临界值用二分求逆并缓存。与 `scipy.stats.studentized_range` 对照 10 个点误差 < 2e-6。

`ols` 用正规方程 + 高斯-约当求逆（部分主元）：`beta = (X'X)⁻¹X'y`、`cov = mse·(X'X)⁻¹`、`t = coef/se`（df = n−k）；VIF 取相关矩阵逆的对角元素。系数与 statsmodels 的 `params/bse/tvalues/pvalues/conf_int` 逐项一致。

十个标准 op 与 `custom` 共用 `where`：`eq/ne/gt/gte/lt/lte/in/contains/empty/notEmpty`。数值列按数值比较，其余按字符串比较；列名不在数据列中直接抛错。

`where` 可以是条件数组（等于 `all`，兼容旧写法），也可以是 `{all:[…]}` / `{any:[…]}` / `{not:{…}}`，三者可任意嵌套——`matchWhere` 递归求值。

`describeQueryEntry()` 把一条已执行查询压成一行人话（含真实数字），用于步骤卡的「本轮计算」与档案。

## 自定义计算（`custom`）

标准 op 覆盖不到的分析（时间切片、逐段趋势、断档与采样间隔、滑窗、滞后自相关、自定义变换后重算），由模型自己写一段 JS，宿主在隔离环境里真跑。

**请求形状**：`{"op":"custom","purpose":"一句话用途","code":"…","where":{…},"timeoutMs":3000}`。`purpose` 会原样出现在界面、报告与导出文件名里，所以提示词要求它写成研究语言（不写「用脚本算」之类的内部说法）。`where` 先取子集再交给脚本（`subset`），`timeoutMs` 夹在 500–5000。

**隔离方式**（`sandbox.js`，这是整个功能的信任边界）：

1. 行数据 `JSON.stringify` 成字符串，作 `sandbox.__raw` 放进上下文；脚本在隔离环境内自己 `JSON.parse`。primitive string 的装箱对象来自隔离环境自己的 `String`，因此 `x.constructor.constructor('return process')()` 这类链断在第一步。
2. **不注入任何宿主对象**：数学工具全部是 `PRELUDE` 里的纯 JS 实现（`mean/sd/median/quantile/min/max/sum/count/round`、`pearson/spearman/fit/ols`、`parseTime/bucketTime/formatTime/diff/smooth/autocorr`）与取数工具（`toNum/numeric/col/pair/groupBy`）。
3. `codeGeneration:{strings:false, wasm:false}`，`eval` / `Function` / `WebAssembly` 直接不可用。
4. `PRELUDE + 用户脚本` 拼成**一份源码**，一次 `new vm.Script(source).runInContext(context, {timeout})`。这一点是踩坑换来的：把 `vm.Script` 编译出的函数拿出来再调用，执行就在 timeout 之外，`while(true){}` 会把整个宿主进程卡死。
5. 只暴露 `out()` 与 `log()`；`log` 进 `logs` 不回灌模型；不调 `out()` 视为脚本错误并原样回给模型。

**输出契约**（`normalizeOutput` 统一裁剪）：`{scalars, tables, series, expect, notes}`。

| 部分 | 形状 | 上限 |
|---|---|---|
| `scalars` | `{名称: 数值\|字符串}` | 40 项，名称 ≤ 60 字符 |
| `tables` | `{name, columns:[…], rows:[[…]]}` | 6 张，每张 200 行 |
| `series` | `{name, points:[{x,y}]}` | 6 条，每条 4000 点 |
| `expect` | `{kind:'mean'\|'sd'\|'median'\|'min'\|'max'\|'n', column, value}` 或 `{kind:'corr'\|'slope', x, y, value}` | 8 条 |
| `notes` | 字符串数组（断档、样本不足等） | 10 条 |

另有脚本长度 20000 字符、总输出 256 KB 两道闸。

**交叉复核**（`verifyExpectations`）：`expect` 里的每一条，宿主用 `runQuery` 的标准通道重算——`mean/sd/median/min/max` 走 `filter` 的单列统计、`n` 走行数、`corr` 走 `corr`、`slope` 走 `regression`——容差 `max(|expected|·1e-3, 1e-6)`，`n` 与整数值精确比对。结果 `checks:[{label,kind,expected,got,diff,ok,note}]` 进界面卡片、报告、导出。**不一致不阻止采信**，只标出来；设计意图是让「脚本算错了」和「脚本算对了」在读者眼里可区分，而不是把脚本一棒子打死。

**出图**：图表 spec 用 `{"fromCustom":{"index":N,"series":"序列名"}}`，`resolveCustomChartSpec` 从 `executed[N]` 取真实序列，`buildPrecomputedChart` 只画 line / bar（其他图型明确报错）。模型不能把点抄进 spec——抄进去就等于绕过「数字来自计算」这条底线。

**预算**：`MAX_CUSTOM_RUNS_ANALYZE = 3`、`MAX_CUSTOM_RUNS_CHAT = 2`，在 `runQueryLoop` 里独立记账，不占 14 / 8 条查询预算；超限时往 `errors` 推一条「已跑满 N 段」，模型能看见并改用标准计算，分析不中断。

**体积控制**：`compactExecutedForModel`（表格前 40 行 + 总行数、序列只给长度与首尾点、去 `code`/`logs`）用于回灌模型；`trimCustomForArchive`（序列裁到前 200 点 + 总点数 + 截断标记、去 `logs`、留 `code`）用于落盘、payload 与对话消息。两者分开，模型看到的和档案里存的不必一样。

**读者文案**：`USER_COPY_RULE` 注入 analyze / 各轮 / 收尾 / 对话全部提示词，要求步骤标题、方法、理由、结果、结论、回复里不出现 op 名、内部字段名、引擎名。界面上模型看到的是「自定义计算」，读者看到的是「自定义计算」标 + 用途 + 数字。

## 类型判定与覆盖

- `inferColumnType`：抽样前 500 个值；日期写法 ≥60% → `date`；可解析数值 ≥50% 且至少 2 个 → `numeric`；否则 `categorical`。
- `detectEncoding`：先做严格 UTF-8 解码（`TextDecoder('utf-8',{fatal:true})`），通过即认 UTF-8，其余情况才用 `chardet` 的采样猜测。理由是 chardet 在「少量中文 + 大量 ASCII」的小样本上会把 UTF-8 误判成 windows-1252，列名一变乱码、后续查询全军覆没。被覆盖时在 `warnings` 里写明原判与改判，用户仍可显式指定 `encoding`（`TEXT_ENCODINGS` 白名单）。
- `toNumber` 接受带单位、`±SD`、检出限 `<0.01`、千分位、科学计数、会计负数、全角数字；以字母/汉字开头的值不算数值（`S01` 不会被读成 1），日期字符串也不算数值。
- `profileDataset(columns, rows, { typeOverrides })` 支持强制类型；数值列额外回报 `excluded` 与 `excludedExamples`（非空但解析不了的行），日期列回报 `dates.min/max/spanDays`。
- 覆盖值经 `sanitizeTypeOverrides` 白名单校验后随档案持久化（`meta.columnTypes`），分析与对话都按它重算 profile。

## 研究档案

每次「开始分析」都会写入一份档案。

- 侧边栏「档案库」按更新时间倒序列出：名称、文件名、行列数、图表数、更新时间、研究问题，并标出当前打开的那一份。
- **打开**：恢复步骤、图表（含全部历史版本）、结论与对话。原始数据还在宿主侧，打开后不需要重新选文件就能追问；「重新分析」也会用已存的 `source.bin` 重跑。
- **重命名**：标题最长 120 字，留空被拒。重新分析不会覆盖用户改过的标题。
- **删除**：`DELETE /api/data-analysis/session?id=`，直接删目录，界面二次确认。
- 刷新页面时从 `localStorage` 的 `dsh-data-analysis:last-session` 恢复上次打开的档案。
- 每份档案只保留一份原始数据 `source.bin`；行数据不落盘（旧档案的 `rows.json` 会在下次保存时清掉）。
- 列类型覆盖（`meta.columnTypes`）、图表 `warnings`、步骤 `evidence` 都随档案保存，重新打开看到的是当时那份判断依据。
- `meta.analysisStatus` 记录这次分析是**怎么结束的**，供界面与导出报告自证：

  | 字段 | 含义 |
  |---|---|
  | `rounds` | 模型调用轮数 |
  | `queryCount` | 宿主真实执行的计算次数 |
  | `finishKind` | 最后一轮的结束原因（`stop` / `max-tokens` / 其他） |
  | `llmError` | 最后一轮的模型错误信息（有才写） |
  | `usedFallback` / `fallbackReason` | 是否走了兜底，以及断在哪一环（中断 / 截断 / 无内容 / 非 JSON） |
  | `outputTruncated` | 输出是否被长度上限截断 |
  | `planHint` | 模型原本计划的步骤标题（兜底时给用户看「它本来想做什么」） |

## 长任务：保活与停止/继续

一次分析可能持续数分钟，界面不该被「必须停在当前对话」绑架。

- 任务表：`activeJobs: Map<sessionId, { id, running, phase, startedAt, updatedAt, cancelled, error, payload }>`，`phase` 取 `idle` / `analyzing` / `stopping` / `stopped` / `done` / `failed`；非 running 的任务最多留 20 份（`MAX_KEPT_JOBS`），超出按插入顺序清理。
- 控制器：`activeStops: Map<sessionId, AbortController>`。`/analyze` 用**任务自己的** controller，而不是 `request.signal`——连接断开（切对话、刷新）不会中断分析。
- `GET /api/data-analysis/session/job?id=`：返回 `{ ok, known, running, phase, cancelled, error, startedAt, updatedAt, payload }`；`payload` 就是那次 `/analyze` 的完整响应体，界面重挂载时据此把结果铺回来。
- `POST /api/data-analysis/session/stop`，请求体 `{ id }`：abort 该任务并把 phase 置 `stopping`；`/analyze` 随即返回 `499 { error: 'stopped' }`，任务表落 `stopped`、`cancelled: true`。
- 并发：同一份档案正在跑时，第二次 `/analyze` 直接回 `409 { error: 'already_running', job }`，不排队也不并行。**收尾只属于真正开了任务的那次请求**（`jobController` 判据）：被 409 挡下的请求不能删别人正在跑的 controller，否则「停止」会变成点了没反应的按钮。
- 停止语义是**重跑而不是断点续跑**：`runQueryLoop` 遇到 abort 直接抛（不落进「模型调用失败」的降级分支），已执行的查询不当作结果返回，避免半程结果被当成完整结论。
- 客户端：发出分析前生成任务 id 并写 `localStorage['dsh-data-analysis:active-job']`；面板挂载时若读到该键就轮询 `/session/job`（2.5 秒），running 时显示「正在分析…」，done 时调用 `applyAnalyzePayload` 领回结果，stopped 时把主按钮切成「继续分析」。

## 研究过程与结论的渲染

- `src/markdown.js` 是自写渲染器，接收 `{ text, className }`，构造 React 元素（不走 `dangerouslySetInnerHTML`），支持标题、无序/有序列表（含一层嵌套）、粗体、斜体、行内代码、代码块、引用、分隔线、GFM 表格（`:---:` 对齐、`\|` 转义），链接只放行 `http(s)` 与 `mailto`。
- 界面里研究过程的标题/方法/依据/结果、证据行（拼成 `- ` 列表）、结论、对话气泡全部走 `<Markdown>`；`stepMethod` / `stepRationale` / `stepResult` 是新增的 i18n 标签。
- 宿主数据剖析步骤由 `profileMarkdownTable(profile, limit = 14)` 生成四列表格（列名/类型/缺失/概况）：数值列给均值、标准差、中位数、范围与 n；日期列给区间与天数；类别列给前 3 个取值与种类数；超过上限补一行「还有 N 列」。
- **步骤编号与引用**：步骤卡片标题前有 ①②③（`stepNumeral`，超过 20 用 `(21)`），并带 `data-step-no` / `data-step-id` 便于断言。结论下的「依据」由 `refLabel(id)` 渲染成 chip：能对上步骤就显示「④ 标题」，对上是图表就显示「图表：标题」，都对不上才显示原 id。
- 内部 id（`p1`、`p2`）与界面编号不是一回事：宿主数据剖析固定插在 `steps[0]`，所以模型的 `p1` 在界面上通常是 ②。`humanizeStepRefs` 按 id → 步骤顺序映射，把正文里残留的 `P1` 换成对应编号；提示词里的 `STEP_REF_RULE` 则要求模型一开始就别写代号（只约束表述，不约束分析内容）。

## 导出

`POST /api/data-analysis/session/export`，请求体 `{ id, options, chartImages }`，返回 `application/zip`（`content-disposition` 同时给 ASCII 兜底名与 `filename*=UTF-8''` 中文名）。

包内结构（根目录取档案标题，非法字符替换为 `_`）：

| 路径 | 内容 | 默认 |
|---|---|---|
| `原始数据/<原文件名>` | `source.bin` 原样复制，不解码不重写 | 开 |
| `数据说明/meta.json` | 解析参数（编码/分隔符/工作表）、列名、列类型覆盖、行列数、模型、sha256 指纹、条目计数 | 开（不可关） |
| `数据说明/columns.csv` | 每列类型（中文名）、缺失、数值统计或高频取值 | 开 |
| `分析结果/report.md` | 人读报告：概况 → 分析状态 → 结论 → 步骤（含每个步骤绑定的真实计算）→ 自定义计算（用途、复核明细、标量、表格、脚本原文）→ 图表清单（含降级告知）→ 对话记录。结论或图表为空时写明「本次没有得出任何结论/图表」并给出原因与重试建议 | 开 |
| `分析结果/analysis.json` | `steps` / `charts` / `chartVersions` / `conclusions` / `chat` 原样 | 开（不可关） |
| `计算明细/queries.jsonl` | 每次真实计算一行：来源消息、序号、query、ok、result 或 error | 开 |
| `计算明细/custom.jsonl` | 每段自定义计算一行：用途、参与行数、耗时、标量与表格摘要、序列摘要、交叉复核、附注、脚本字符数 | 开 |
| `脚本/NN-用途.js` | 自定义计算的脚本原文，头部注释写明用途、行数、耗时、复核通过数；用于逐行复看「这个数是哪来的」 | 开（导出对话框可关） |
| `图表/NN-标题.png` | 由前端栅格化得到的**真 PNG**（2 倍像素、背景取主题底色）；服务端验魔数，非 PNG 跳过并计入 `skippedImages` | 关（勾选后才有） |
| `README.md` | 包内说明：结构表、四步核对方法、口径提示 | 开（不可关） |
| `优化诊断/` | 运行记录（提示词、模型往返、时间线、事件、环境、基线、原始记录），见下一节。与上面所有内容**分目录存放**，读结论不需要打开 | 开（导出对话框可关） |

实现要点：

- **zip 自己写**：`exporter.js` 里 60 行，`deflateRawSync` + 手写本地头/中央目录/EOCD，通用位 11 置位（文件名 UTF-8），所以解压工具里中文目录名不乱码。为这点功能引第三方包不值得。
- **图表由宿主出图、前端栅格化**：宿主 `svg.js` 能生成 SVG，前端按「档案 + 图 id + 版本」从 `/session/chart?theme=…` 现取一份写死颜色的 SVG，再画进 `canvas` 得到 2 倍像素 PNG。因此不再依赖「图有没有在界面上渲染过」——档案库直接导出的档案也带图；`registerChartNode` 那套 DOM 登记已删除。
- **图片体积护栏**：单张 > 12 MB 或合计 > 60 MB 时跳过并在响应头 `x-export-notes` 里说明，不静默丢文件。
- **报告只写算过的数**：`report.md` 不改写、不补算，数值全部来自已保存的 `queries` / `steps` / `profile`；没绑定计算的步骤照原样标「未执行计算」。
- **两条入口**：顶栏「导出」弹出选项；档案库每行也有「导出」，两个入口都能带图（都走 `/session/chart`）。
- **弹窗单独成组件**：`ExportDialog`（逻辑仍由外层持有，props 只传状态与回调）；面板样式抽成导出的 `PANEL_CSS` 常量，`useStyles` 只负责注入。两处都为了能脱离 dsh 外壳单独渲染核对，行为不变。

## 优化诊断材料（`优化诊断/`）

面向的是「改这个插件的人」，不是「读结论的人」。它要回答四件事：模型当时看到了什么、模型实际吐了什么、时间花在哪、换台机器还复现吗。

**存储：只在档案目录内，一次运行一个文件**

```
$DSH_HOME/data-analysis/sessions/<id>/trace/
  analyze-20261215-101500.json
  chat-20261215-101700.json
```

- 文件名 `kind-<yyyyMMdd-HHmmss>.json`，同秒重复运行时追加 `-1`、`-2` 后缀，**不覆盖**：重跑分析会覆盖 `steps.json` / `charts.json`，但「改之前那次」必须留着才能对比。
- 每份档案最多 8 份（`MAX_TRACE_FILES`），按文件名排序淘汰最旧的。读不出来的单份直接跳过，不让一份坏 trace 把导出拖垮。
- 写 trace 整体包在 `try` 里：诊断材料写失败绝不影响用户拿到结果。

**分析 trace 的字段**

| 字段 | 内容 |
|---|---|
| `schema` | 诊断格式版本（当前 `1`）。跨版本对比先看版本号再看数字 |
| `runtime` | 插件版本、Node、平台、架构、OS release、`clientSize` / `clientBuiltAt`（判断跑的是不是最新构建）、`dshVersion`（尽力取，取不到为 `null`） |
| `environment` | 文件与解析参数、编码判定（`detected` 原判 / `final` 终判 / `overridden`）、行列数与 sha256、是否命中解析缓存、`warnings`、每列的类型/缺失/数值排除样例/日期区间、列类型覆盖 |
| `model` / `budgets` | provider、model、思考档位、token 上限、图表上限；轮数与查询上限、单轮上限、脚本段数上限、墙钟预算与收尾预留 |
| `prompts` | 三套系统提示全文（`first` / `next` / `final`）。**模型只有一轮就收尾时，`next` / `final` 没进 `rounds`，但它们恰恰最可疑，所以单独留** |
| `rounds[]` | 每轮：`role`（`first` / `next` / `final`）、`model`、`reasoningEffort`、`maxTokens`、`budget`（`queriesLeft` / `budgetLeftMs` / `allowedThisRound` / `isFinal`）、`startedAt`、`ms`、`finishKind`、`error`、`system`、`userText`（第二轮起含宿主注入的紧凑结果）、`output`（模型原文）、`parse`（是否解析出 JSON、几条查询、几个步骤/图表/结论、`reply` 长度；失败时给 `note` 与原文头部 300 字） |
| `timeline[]` | `phase` / `startedAt` / `ms` + 细节（`role`、`op`、`ok`、`outputChars`） |
| `events[]` | 模型调用失败、计算失败、自定义计算被限额拦下等 |
| `evidence.dropped[]` | 模型声明但指向不存在下标的 `evidence`（「凭空指认证据」的量化） |
| `outcome` | 是否兜底、兜底原因、中断、截断、`finishKind`、`llmError`、`planHint`、回复字数 |
| `baseline` | 见下 |

**基线口径**：`analysisBaseline` 把一次运行压成一行可对比的指标。`evidenceCoverage = 有 evidence 的步骤 / 模型给出的步骤数`，**分母排除宿主剖析步**（`id === 'host-profile'`）——它永远没有 evidence（它就是证据本身），算进去会让指标天然偏低、失去对比意义；宿主步数另给 `hostSteps`。另外给 `queries` / `queryErrors` / `customRuns` / `customChecks`（总数与不一致数）/ `charts` / `chartDegrades` / `conclusions` / `finishKind` / `usedFallback` / `outputTruncated` / `elapsedMs` / `data` / `model`。

**追问 trace**：结构同上，但没有 `environment`（追问不重新解析文件），多了 `question`；`baseline` 里 `steps` 为空、`evidenceCoverage` 为 `null`（追问不产出步骤）。

**导出时的九个部分**（`optimizationFiles`）

| 路径 | 来源与处理 |
|---|---|
| `README.md` | 用途说明 + 七步排查顺序（先看基线，再看提示词，再看往返……） |
| `manifest.json` | schema、生成时间、插件版本、每次运行的 `kind` / 模型 / 轮数 / 计算数 / 是否兜底 / 耗时、被截断的文件清单 |
| `环境.json` | 取最近一次带快照的运行，并注明取自哪一份 |
| `基线.json` | 所有运行的基线并排，附一句「怎么用它对比」 |
| `提示词/NN-<分析\|追问>-<首轮\|续轮\|收尾>-系统提示.md` | 全文，文件头注释写明来源 run、时间、字符数、是否截断 |
| `模型往返/NN-<分析\|追问>-第M轮-请求.json` | 该轮参数、预算、耗时、`finishKind`、`error`、`userText`（系统提示只留字符数，正文在 `提示词/`） |
| `模型往返/NN-…-解析.json` | `parse` 原样 |
| `模型往返/NN-…-输出.txt` | 模型原文 |
| `时间线.jsonl` / `事件.jsonl` | 所有运行展平，每行带 `run` 与 `kind`。**没有内容时写一行 `{"note": …}`**，避免空文件被误认为漏导 |
| `原始记录/<run>.json` | `slimTraceForArchive` 处理过：结构字段全留，长文本（`prompts.*.text`、`rounds[].system.text`、`rounds[].userText.text`、`rounds[].output.text`）换成 `{chars, truncated, see}` |

**脱敏与限额**

- `redactText` 把 `C:\Users\<名>`、`/home/<名>`、`/Users/<名>` 与 `homedir()` 替换成 `<HOME>`；`clipText` 在裁剪后统一过一遍。
- 单段文本 200000 字符、单文件 2 MB、整个 `优化诊断/` 8 MB。超限不是静默丢弃：单文件超长写「原始长度 N 字符」；因总量超限没写进去的进 `manifest.truncatedFiles`，并通过 `x-export-notes` 回告界面。
- `manifest.json` **最后生成、再挪到目录第二位**：它要汇报「哪些文件被截断 / 没写进去」，而这份清单只有在全部文件处理完之后才完整。第一版先写 manifest，结果 `truncatedFiles` 永远是空的——报告自己的输出还没产生。这条有专门的验收（构造 3 MB 的假 trace，断言截断清单非空）。

**为什么原始记录要瘦身**：第一版把 trace 原样写进 `原始记录/`，结果一份分析 trace 59.5 KB、诊断目录占全包 75%，而内容与 `提示词/` + `模型往返/` 完全重复。改成「结构留全、长文本指路」后同一份降到 6.4 KB。要脚本化对比时读 `原始记录/` 的结构字段，要读原文时去那两个目录，各取所需，不重复占体积。

## 可追溯性

- 第一步固定为「宿主数据剖析」，展示类型推断、描述统计与 Pearson 相关等真实计算结果。
- `plan` 每项的 `evidence: [index…]` 指向已执行查询；越界或非法下标被丢弃，`executed` 由是否有有效证据决定。没有证据的步骤在界面上标「未执行计算」，不冒充算过。
- 后续步骤、结论与图表规格来自模型 JSON；若模型失败或 JSON 不可用，宿主用基于真实统计的回退方案，仍能出图与结论，步骤统一标「插件自动生成，未经模型」。
- 兜底不是无声的：`analysisStatus` 会写清轮数、计算次数、结束原因与断在哪一环（中断 / 截断 / 无内容 / 非 JSON），提示语里附上模型原计划的步骤标题，报告里也照写。**探索轮的计划永不被当成结论**——这是早前空转事故的直接修法。
- 结论的 `basedOn` 会校验：指向不存在的步骤或图表时丢弃该引用，全部失效则回退到「宿主数据剖析」。
- 模型给出的列名若不在数据列中，图表构建直接抛错并生成错误卡片（含具体列名）。

## 限制（当前版本）

- 不做 PDF / JSON / 数据库等其它格式。
- 单个文件上限 32 MB；整份文件全部载入内存做剖析，未做分块外存。同一份文件在一次会话里只解析一次（解析缓存：sha256 + 扩展名 + sheet + 编码 + 分隔符为键，最多 4 份 / 60 万行，LRU 淘汰），预览、分析、追问共用这份结果。
- 图表类型 7 种；小提琴图、配对连线图、带拟合线的回归图尚未支持。多系列共用一条 Y 轴，量级差异大时只能靠 `log` 或先 `zscore`。
- 派生列只能从 `DERIVE_FUNCTIONS` 白名单里选。真正的自由计算走 `custom`：那段脚本在 `vm` 隔离环境里跑，**不是** OS 级隔离——能挡逃逸链、`eval`、死循环与超时，但挡不住 V8 引擎自身的漏洞；面向本机单用户场景，这个强度是匹配的。脚本里只能做「算数」，p 值/CI/校正这类推断必须回到宿主标准通道（可用 `expect` 让宿主复核关键数字）。
- 统计方法：8 种检验 + 3 种事后比较 + 多元 OLS（含 HC1/HC3 稳健标准误）+ 二分类 Logistic + 偏相关，分类自变量自动哑变量化。仍没有：Poisson/负二项等计数模型、混合效应/多层模型、生存分析、非线性回归（指数/幂函数拟合）、交互项与多项式项（要交互就先 `derive` 造乘积列）、逐步回归（避免用算法替代判断）。
- Logistic 不提供稳健标准误（`robust` 只作用于 OLS），也不做 Firth 惩罚或分离诊断之外的补救；`notes` 只负责如实告警。
- 偏相关只做线性口径，且 `spearman` + `controls` 组合时按 Pearson 残差算（见上文）。
- 哑变量化只做 treatment 编码（参照组 = 频次最高的水平），不提供 sum/helmert 等对比编码。
- 导出只出 zip（内含 Markdown / JSON / CSV / JSONL / PNG），不直接生成 Word、Excel 或 PDF；`report.md` 用 Typora/VSCode 预览或 `pandoc` 转 Word 即可。导出是**单份档案**，没有「一次导出整个档案库」。
- 图表是**静态图**：没有悬停读数、缩放平移、图例筛选。要读某个点的值请开临时对话问模型。
- 图表 PNG 由前端栅格化（宿主能出 SVG，但没有 canvas）：档案在、图在，就能进包。
- 思考档位完全跟着模型目录走：目录不声明 `reasoning.efforts` 的模型不显示该控件；插件不做「档位 → 温度 / token」的自行映射，也不校验某档位是否被具体模型支持（交给宿主）。
- 分析是「多轮 + 预算」的：默认最多 3 轮、14 次计算、300 秒，单轮输出上限 16384 token。模型思考过长（如 `high` 档）或输出啰嗦时仍可能撞上单轮上限，此时靠 `repairTruncatedJson` 抢救已写出的部分并标 `outputTruncated`；彻底失败则兜底，不会静默交付空结果。插件无法让模型「想得少一点」，只能在预算划分上给收尾留余量。
- 界面以功能完整为主，视觉后续再调。

## 变更历史

见 `README.md` 的「更新记录」一节；本文只描述当前实现。
