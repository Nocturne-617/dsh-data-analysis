/**
 * Host half of research data analysis plugin.
 */

import {
  parseDataFile,
  profileDataset,
  profileToPromptText,
  buildChart,
  extractJsonObject,
  prettyLabel,
  runQuery,
  describeQueryEntry,
  cleanupDerived,
  detectColumnTypes,
  sanitizeTypeOverrides,
  CHART_TYPES,
  AGGREGATIONS,
  TEXT_ENCODINGS,
  sha256Hex,
} from './compute.js'
import { TEST_KINDS } from './stats.js'
import { CUSTOM_TIMEOUT_MS } from './sandbox.js'
import { buildBundle } from './exporter.js'
import { renderChartSvg, resolveSvgColors } from './svg.js'
import {
  ensureLibrary,
  libraryRoot,
  listSessions,
  deleteSession,
  loadSession,
  loadTraces,
  newId,
  readSessionCharts,
  readSessionMeta,
  renameSession,
  saveSession,
  saveTrace,
} from './store.js'
import {
  DIAGNOSTICS_SCHEMA,
  clientBuildInfo,
  MAX_TEXT_CHARS,
  analysisBaseline,
  clipText,
  eventRecord,
  parseDiagnostics,
  redactText,
  roundRecord,
  runtimeSnapshot,
  timelineRecord,
} from './diagnostics.js'

export const name = 'data-analysis'
export const inject = ['llm', 'connection']

export const PREVIEW_PATH = '/api/data-analysis/preview'
export const ANALYZE_PATH = '/api/data-analysis/analyze'
export const CHAT_PATH = '/api/data-analysis/chat'
export const SESSION_PATH = '/api/data-analysis/session'
export const SESSIONS_PATH = '/api/data-analysis/sessions'
export const RENAME_PATH = '/api/data-analysis/session/rename'
export const EXPORT_PATH = '/api/data-analysis/session/export'
export const JOB_PATH = '/api/data-analysis/session/job'
export const STOP_PATH = '/api/data-analysis/session/stop'
export const CHART_PATH = '/api/data-analysis/session/chart'
export const ENCODINGS_PATH = '/api/data-analysis/encodings'

// Keeps a single analysis bounded: the whole file travels as base64 in a JSON body
// and is fully parsed in memory, so an unbounded file is a memory and disk hazard.
export const MAX_FILE_BYTES = 32 * 1024 * 1024

/**
 * 分析任务表：让「切到别的对话再切回来」时分析还在跑，界面上也能继续说上话。
 *
 * 关键点是 signal 的来源——这里用任务自己的 AbortController，而不是 request.signal。
 * 用 request.signal 的话，面板一卸载、连接一断，分析就跟着被取消，保活无从谈起。
 * 「停止分析」按钮打到 /session/stop，abort 的正是这个 controller。
 */
const activeJobs = new Map()
const activeStops = new Map()
const MAX_KEPT_JOBS = 20

function setJob(id, patch) {
  const key = String(id || '')
  if (!key) return null
  const prev = activeJobs.get(key) || {
    id: key, running: false, phase: 'idle', startedAt: null, updatedAt: Date.now(), cancelled: false, error: null, payload: null,
  }
  const next = { ...prev, ...patch, id: key, updatedAt: Date.now() }
  activeJobs.set(key, next)
  // 只保留最近的一批，避免长会话把内存攒满
  if (activeJobs.size > MAX_KEPT_JOBS) {
    for (const [jobId, job] of activeJobs) {
      if (activeJobs.size <= MAX_KEPT_JOBS) break
      if (!job.running) activeJobs.delete(jobId)
    }
  }
  return next
}

function getJob(id) {
  return activeJobs.get(String(id || '')) || null
}

/** 对外的任务快照：不把 AbortController 之类的东西漏出去。 */
function jobSnapshot(id) {
  const job = getJob(id)
  if (!job) return null
  return {
    id: job.id,
    running: Boolean(job.running),
    phase: job.phase,
    cancelled: Boolean(job.cancelled),
    error: job.error || null,
    startedAt: job.startedAt || null,
    updatedAt: job.updatedAt || null,
    payload: job.running ? null : (job.payload || null),
  }
}

function assertFileSize(bytes) {
  if (bytes.length > MAX_FILE_BYTES) {
    const mb = (bytes.length / 1048576).toFixed(1)
    throw new Error('文件过大（' + mb + ' MB），上限为 ' + (MAX_FILE_BYTES / 1048576) + ' MB')
  }
}

/**
 * 思考档位：模型目录里 `reasoning.efforts` 的 id（`off` 表示关闭思考，其余是档位）。
 * 只做形状校验——插件不维护档位白名单，否则模型目录一更新就得跟着改；
 * 档位是否属于该模型由宿主 llm 自己判断。空值等于「没选」，交给模型默认。
 */
export function sanitizeReasoningEffort(value) {
  if (typeof value !== 'string') return undefined
  const text = value.trim()
  if (!text || text.length > 40) return undefined
  if (!/^[A-Za-z0-9._-]+$/.test(text)) return undefined
  return text
}

// 自定义脚本的预算。脚本本身很便宜（本地算，不烧模型），但一段跑飞的脚本能占满
// 整轮时间，结果也要人看得懂，所以按「段数」而不是「行数」限制。
const MAX_CUSTOM_RUNS_ANALYZE = 3
const MAX_CUSTOM_RUNS_CHAT = 2

/**
 * 自定义计算（模型自己写脚本、宿主真跑）。这段说明是「让模型知道自由度」的关键：
 * 固定计算按动作组织，覆盖不了由数据形态决定的问题；脚本把这条路打开，但要
 * 说清可用工具、输出契约与复核方式，否则模型只会写出一段跑不通的东西。
 */
const CUSTOM_CAPABILITY = [
  '· {"op":"custom","purpose":"一句话说明要算什么","code":"脚本源码"} 自定义计算：上面的固定计算覆盖不了时——典型是按时间段切片、逐时段趋势、断档与采样间隔、滑动平均、滞后与自相关、拐点与分段——你可以自己写一段 JavaScript，由宿主在隔离环境里执行。',
  '  环境里有 rows（对象数组，键是列名，值是原始文本）与 columns（列名数组）；同步执行，超时 ' + Math.round(CUSTOM_TIMEOUT_MS / 1000) + ' 秒。要给数据加条件就在查询上用 where，宿主会先把子集给你。',
  '  取数：num(v) 转数字（空/非数→null）、nums(列表) 筛出数字、col(rows,"列名") 取一列、pair(rows,"x列","y列") 取对齐的成对数值、groupBy(rows,"列名") 或 groupBy(rows,函数) 分组',
  '  描述：mean sd median quantile(值,分位) min max sum count round(值,位数)',
  '  关系：pearson(x,y) spearman(x,y) fit(x,y)→{slope,intercept,r2,n}（单变量趋势，最适合判断「在升还是在降」）、ols(y,{x1:数组,x2:数组})→{terms,r2,n}（多元线性，只给系数与 R²）',
  '  时间：parseTime(文本)→毫秒时间戳、bucketTime(文本,宽度毫秒)→对齐后的时间戳（3600000 按小时、600000 按 10 分钟、86400000 按天）、formatTime(毫秒,"time"|"date")→可读标签、diff(数组) 相邻差、smooth(数组,窗宽) 滑动平均、autocorr(数组,滞后) 自相关',
  '  交付：脚本末尾调用 out({ scalars:{名称:数值}, tables:[{title,columns,rows}], series:[{name,xLabel,yLabel,points:[[x,y],…]}], expect:[…], notes:["…"] })；只有 out 出去的内容会回给你。上限：标量 40 项、表格 6 张（每张 200 行）、序列 6 条（每条 4000 点）。',
  '  expect 用来请宿主复核关键数字，形如 {"kind":"mean|sd|median|min|max|n","column":"列名","value":你算出的值}，或 {"kind":"corr","x":"列","y":"列","value":r}、{"kind":"slope","x":"列","y":"列","value":斜率}。宿主用自己的算法重算，一致就标「已核对」，不一致会明确标出——所以结论要引用的数字请一定写上 expect。',
  '  脚本算出的曲线可以直接出图：charts 里写 {"type":"line","title":"…","fromCustom":{"index":那段脚本的下标,"series":"序列名"}}，宿主会用那次的真实序列来画；不要把点自己抄进图表规格，抄进去的数字没有出处。',
  '  脚本段数有上限：一次分析最多 ' + MAX_CUSTOM_RUNS_ANALYZE + ' 段，临时对话里最多 ' + MAX_CUSTOM_RUNS_CHAT + ' 段。先判断固定计算够不够用——够了就别写，脚本慢，读者还要多花一步核对。',
  '  脚本只做计算：读文件、联网、访问宿主环境都做不到，写了也只会得到错误。',
].join('\n')

/**
 * 模型面对的是内部字段名（op、queries），读者面对的是一段自然语言。过去出现
 * 「依据 P1」这类让人看不懂的正文，就是内部标识漏到了正文里。这条规则统一约束
 * 所有面向读者的字段。
 */
const USER_COPY_RULE = '面向读者的文字（plan 的 title/method/rationale/resultSummary、conclusions 的 text、reply）一律用自然语言，不要出现内部术语：op、query/queries、JSON、沙箱、脚本引擎、字段名、p1/p2 这类代号都不要写。要指代时用看得懂的说法，例如「用自定义计算按小时聚合了温度」「这一步用自定义脚本算逐时斜率」。'

/**
 * 宿主能力清单。模型只有知道「能算什么、不能算什么」，才谈得上自由探索——
 * 否则它只能靠反复撞墙猜边界，或者干脆凭列名想象数字。
 * 内容从真实常量拼出来，避免和代码脱节。
 */
const CAPABILITIES = [
  '宿主可执行的计算（写进 queries，宿主真实执行，返回的数字可以直接引用）：',
  '· {"op":"groupStats","by":"分组列","value":"统计列"} 按 by 分组给出 n/均值/标准差/四分位/极值；value 省略则只计数；最多 30 组',
  '· {"op":"corr","x":"列A","y":"列B","method":"pearson|spearman"} 相关，返回 n、r、t、双侧 p 与 95% CI（Fisher z）',
  '  加 "controls":["控制列1"]（最多 5 个）则同时给出偏相关 partial：扣掉控制列线性影响后的 r、t、p 与 df（n−控制数−2）',
  '· {"op":"filter","where":[…]} 按条件过滤后返回子集各列的概况',
  '· {"op":"test","kind":"…"} 检验，kind 取 ' + TEST_KINDS.join('/'),
  '  其中 t_test 默认 Welch（equalVar=true 用 Student），也支持 x+y+paired=true 配对；mann_whitney 必须恰好两组；chi_square 用两个分类列；normality 需 n≥8',
  '· {"op":"regression","y":"因变量","x":["自变量1","自变量2"]} 多元 OLS：每个系数的 coef/se/t/p/95%CI、标准化系数、VIF、R²/调整 R²、F 与其 p、RMSE、残差摘要；自变量最多 12 个，intercept:false 可去截距',
  '  分类自变量不用自己编码：非数值列自动哑变量化（k 个水平出 k−1 列，参照组取样本量最大的水平，列名形如「组别=处理B」），用的参照组与生成的列名会在 dummyCoded 里回报；水平数 1 或 >12 会报错并提示用 where/derive 收敛',
  '  加 "robust":"hc1" 或 "hc3" 用异方差稳健标准误（三明治估计），terms 里同时给出 seClassic 与 seType；F 与 R² 仍是经典口径（notes 会写明）',
  '· {"op":"logistic","y":"0/1 因变量","x":[…]} 二分类 Logistic（IRLS/Newton 求 MLE）：每项 coef/se/z/p/95%CI 与 oddsRatio，整体 logLik/logLikNull/LR 检验/McFadden R²/AIC/BIC，判别力 baseRate/accuracy（0.5 阈值）/AUC；因变量必须严格是 0/1，否则报错——分类结局先用 derive fn=dummy 或用 where 拆子集；自变量同样自动哑变量化；完全分离或未收敛会在 notes 里写明',
  '· {"op":"posthoc","by":"分组列","value":"数值列","kind":"tukey|bonferroni|dunn"} 事后多重比较：tukey 用学生化极差（不等样本量走 Tukey-Kramer），bonferroni 是合并方差成对 t + Bonferroni 校正（adjust:"none" 可关校正），Dunn 是秩和成对比较（adjust 可选 bonferroni/bh）；返回逐对的 diff、校正后的 p、CI 与是否显著；最多 10 组',
  '  ANOVA 之后用 Tukey/Bonferroni，Kruskal-Wallis 之后用 Dunn；先跑总体检验再做事后比较，别跳过',
  '· {"op":"rows","limit":10,"columns":[…]} 采样原始行（limit ≤50），用来核对「30 是不是缺失」「单位是否一致」「日期写法」这类只有看原值才发现的问题',
  '· {"op":"derive","fn":"log","col":"产量_g","name":"ln产量"} 派生一列，只在本轮有效（不写档案），后续查询与图表可直接用这个列名',
  '  fn 取 ' + 'log/ln/log10/sqrt/square/inverse/exp/abs/zscore/rank/percentRank/ratio/diff/bin/dummy；ratio 与 diff 需再给 y；bin 需给 k（箱宽）；dummy 需给 value（把该取值编成 1，其余为 0）',
  '· {"op":"missingPattern"} 缺失模式：各列缺失数与缺失率、完整行数、以及「哪几列总是一起缺」',
  'where 的单条条件形如 {"column":"组别","op":"eq","value":"对照"}，op 取 eq/ne/gt/gte/lt/lte/in/contains/empty/notEmpty；',
  '组合写法 {"all":[…]} / {"any":[…]} / {"not":{…}} 可嵌套（直接给数组等于 all）。',
  '做多重比较或同时看很多相关系数时，报告的 p 值要说清是否校正（posthoc 已校正；单条 corr 的 p 值未校正）。',
  '宿主的标准计算不提供：混合效应/多层模型、生存分析、非线性回归（如指数拟合）、逐步回归（避免用算法替代判断）。',
  '这些不必硬试，也不要就此放弃：下面的自定义计算可以自己实现（拟合一条非线性曲线、算一套分层统计、按时间切片都可以），把关键数字用 expect 交给宿主复核即可。',
  CUSTOM_CAPABILITY,
  '可用图表：' + CHART_TYPES.join('/') + '。',
  '· bar / line：x 为类目列、y 为统计列；要画多条线时 y 传数组（宽表），或给 seriesBy 指定长表分组列（此时仍需 y）',
  '· scatter：x 与 y 都是数值列，groupBy 可选着色',
  '· hist：用 x 指定列，bins 指定分箱数',
  '· boxplot：y 为数值列，x 或 groupBy 分组；给出五数概括与离群点',
  '· errorbar：y 为数值列，err 取 sd/se/ci95（默认 sd）',
  '· heatmap：数值列相关矩阵，可用 columns 指定列',
  '· 任何图都可用 log:"x"|"y"|"xy" 换对数轴',
  '· agg 取 ' + AGGREGATIONS.join('/') + '；柱状图 sort 取 value（按数值降序，默认）/category（按类目）/order（按 order 数组顺序，用于低/中/高这类有序因子）；折线图默认按横轴顺序，若要固定类目顺序同样用 sort:\"order\" + order 数组',
  '宿主会校验列名与规格：列名不存在或类型不支持会直接报错，错误原文会回给你，据此修正。',
].join('\n')

/**
 * 步骤 id（p1、p2…）是宿主与界面之间的内部标识，读者在界面上看不到它们。
 * 模型若在正文里写「基于 P1」，读者无从对应；所以正文一律要求写步骤标题，
 * 只有机器字段 basedOn / evidence 才用 id。这是表述约定，不限制分析自由度。
 */
const STEP_REF_RULE = 'plan 的 id（p1、p2…）是宿主内部标识，读者看不到：不要在 text、rationale、resultSummary、reply 里写 p1、P1 这类代号，需要指代某一步时写那一步的标题（例如「据『滴加速率与釜温的单调关系』这一步」）。basedOn 仍填这些 id，那是给界面做索引用的。'

function analyzeSystem(maxCharts, maxQueries) {
  return [
    '你是科研数据分析助手，正在做一次开放的探索性分析。',
    '数据概况由宿主给出，是真实计算值。你可以先向宿主索取更多计算，再决定用什么方法。',
    '不要凭列名想象数字；需要数字就发 queries。',
    '数据里如果有时间或日期列，别只把它当一列普通字段：先弄清它的时间形状（覆盖多久、采样间隔多大、有没有整段缺失），再看各变量随时间怎么变。趋势、断档、周期这类问题通常比列与列的相关更值得先说。',
    CAPABILITIES,
    '只输出一个 JSON 对象，不要 Markdown 前言。字段：queries、plan、charts、conclusions、reply。',
    'queries 每项如上；不需要额外计算时给空数组。每轮最多 ' + maxQueries + ' 条。',
    'plan 每项含 id,title,method,rationale,resultSummary,evidence。',
    'evidence 是下标数组，指向你发过的 queries（按执行顺序从 0 开始累计，例如第 0、2 条就是 [0,2]），表示这一步的结论基于哪几次真实计算。',
    '没有对应计算的步骤 evidence 留空数组——界面上它会显示为「未执行计算」，这是诚实标注，不是错误。',
    'charts 每项含 id,type,title,x,y,groupBy,agg,bins,sort,order,err,log,seriesBy,columns,note，最多 ' + maxCharts + ' 个。',
    'conclusions 每项含 id,text,basedOn,numbersCited；basedOn 填 plan 或 charts 的 id。',
    STEP_REF_RULE,
    USER_COPY_RULE,
    '这一轮有两种走法，自己判断：',
    '　A. 摘要已经够用 → 直接给出完整分析（plan、charts、conclusions、reply 都要有，queries 给空数组）。',
    '　B. 还需要数字 → 只给 queries 与本轮想做的事（plan 可以是 1–3 条粗计划），charts 与 conclusions 给空数组，等拿到真实结果再下结论。',
    '不要在没有数据支撑的情况下先写结论再补计算：那样结论和数据很容易对不上。',
    '分析方法、图表类型、排序方式、图表数量都由你按数据特征决定，不要求套固定清单。',
    '文字简洁：每段不超过 120 字，reply 用简体中文。',
  ].join('\n')
}

function analyzeRoundSystem(maxCharts, maxQueries) {
  return [
    '你是科研数据分析助手。宿主已执行你上一轮提出的查询，真实结果随消息给出。',
    '现在可以：① 基于这些结果直接给出完整分析；② 若仍缺关键信息，再发一轮 queries。',
    '选 ① 时 queries 必须为空数组，且 plan / charts / conclusions / reply 都要写全——这一轮的输出就是最终报告。',
    '选 ② 时 charts 与 conclusions 先留空数组，只写 queries 与下一步打算，别提前下结论。',
    'evidence 的下标指向全部已执行查询的累计顺序（包含上一轮）。',
    '只输出一个 JSON 对象，字段：queries、plan、charts、conclusions、reply。每轮最多 ' + maxQueries + ' 条查询。',
    CAPABILITIES,
    'charts 每项含 id,type,title,x,y,groupBy,agg,bins,sort,order,err,log,seriesBy,columns,note，最多 ' + maxCharts + ' 个。',
    'plan 每项含 id,title,method,rationale,resultSummary,evidence；conclusions 每项含 id,text,basedOn,numbersCited。',
    STEP_REF_RULE,
    USER_COPY_RULE,
    '数字只能来自宿主返回的结果。reply 用简体中文，每段不超过 120 字。',
  ].join('\n')
}

function analyzeFinalSystem(maxCharts) {
  return [
    '你是科研数据分析助手。宿主已执行你提出的全部查询，真实结果随消息给出。',
    '这是最后一次输出，必须给出完整分析：queries 必须为空数组，plan、charts、conclusions、reply 一个都不能少。',
    '只输出一个 JSON 对象，字段：queries、plan、charts、conclusions、reply。',
    'plan 每项含 id,title,method,rationale,resultSummary,evidence；evidence 指向已执行查询的下标，没有对应计算就留空数组。',
    'charts 每项含 id,type,title,x,y,groupBy,agg,bins,sort,order,err,log,seriesBy,columns,note，最多 ' + maxCharts + ' 个。',
    'conclusions 每项含 id,text,basedOn,numbersCited；reply 用简体中文，数字只能来自宿主返回的结果。',
    '宁可少写两条结论，也不要因为写太长被截断——被截断就会整份结果作废。',
    STEP_REF_RULE,
    USER_COPY_RULE,
    CAPABILITIES,
  ].join('\n')
}

function chatSystem(maxQueries) {
  return [
    '你是科研数据分析助手，围绕当前数据集做临时对话。',
    '宿主提供真实统计摘要与已有图表的计算结果。不要编造数字。',
    '如果现有摘要不足以回答，向宿主索取计算：把查询写进 JSON 的 queries 数组，宿主会真实执行并回传结果。',
    CAPABILITIES,
    '每轮最多 ' + maxQueries + ' 条查询；不需要新计算时 queries 为空数组。',
    '若用户要求修改图表，在 chartUpdates 中给出；否则为空数组。',
    'chartUpdates 项含 id,action,type,title,x,y,groupBy,agg,bins,sort,order,err,log,seriesBy,columns,note,replaceId。',
    'action 为 create 或 revise；revise 时用 replaceId 指向原图表 id。',
    '只输出一个 JSON 对象，含 reply、chartUpdates、queries。',
    'reply 用简体中文；数字须来自摘要或宿主返回的计算结果。',
    USER_COPY_RULE,
  ].join('\n')
}

const CHAT_FINAL_SYSTEM = [
  '你是科研数据分析助手。宿主已执行你上一轮提出的查询，真实结果随消息给出。',
  '基于这些结果回答用户，数字只能引用宿主返回的结果，不要编造。',
  '不要再提出新的 queries，queries 必须为空数组。',
  '若用户要求修改图表，在 chartUpdates 中给出；否则为空数组。',
  'chartUpdates 项含 id,action,type,title,x,y,groupBy,agg,bins,sort,order,err,log,seriesBy,columns,note,replaceId。',
  '只输出一个 JSON 对象，含 reply、chartUpdates、queries。',
  'reply 用简体中文。',
  USER_COPY_RULE,
].join('')

// 查询预算：按「总条数 + 总时长」控制，而不是「每轮固定 6 条 × 固定轮数」。
// 模型可以 6+6，也可以 3+3+3 地自己分配；这样既放开探索空间，又保证点一下还能按时返回。
const MAX_QUERIES_TOTAL_ANALYZE = 14
const MAX_QUERIES_TOTAL_CHAT = 8
const MAX_ROUNDS_ANALYZE = 3
const MAX_ROUNDS_CHAT = 2
const MAX_QUERIES_PER_ROUND = 6
// 墙钟预算：7 万行数据 + 高档思考时，一次模型调用就可能吃掉一两分钟。150 秒常常
// 让「最后一轮」没机会跑完，结果只拿到探索计划。放到 5 分钟，并在预算将尽时
// 提前进入收尾轮（见 runQueryLoop 的 reserveMs）。
const ANALYZE_BUDGET_MS = 300000
// 留给「最后一轮必须出完整 JSON」的时间：预算剩下的不够这个数时就不再开新查询，
// 直接把结果回灌让模型收尾，避免死在「刚查完、还没写结论」的位置上。
const FINAL_ROUND_RESERVE_MS = 90000

/**
 * 回灌给模型时把自定义计算的结果压薄：表格只留前几十行并注明总行数，
 * 序列只给长度与首尾点——模型要引用序列时用 fromCustom 索引让宿主去取，
 * 不需要把上千个点塞进上下文。
 */
function compactExecutedForModel(executed) {
  return executed.map((entry) => {
    const result = entry && entry.result
    if (!result || result.op !== 'custom') return entry
    const tables = (result.tables || []).map(t => ({
      title: t.title,
      columns: t.columns,
      rows: t.rows.slice(0, 40),
      totalRows: t.rows.length,
    }))
    const series = (result.series || []).map(s => ({
      name: s.name,
      xLabel: s.xLabel,
      yLabel: s.yLabel,
      points: s.points.length,
      first: s.points[0] || null,
      last: s.points[s.points.length - 1] || null,
    }))
    return {
      ...entry,
      result: {
        ...result,
        tables,
        series,
        code: undefined,
        logs: undefined,
      },
    }
  })
}

/**
 * 模型提查询 → 宿主真算 → 结果回灌，直到给出最终 JSON 或用完预算。
 * /analyze 与 /chat 共用这一条通道，区别只在预算与提示词。
 */
/**
 * 落盘与导出时把自定义计算的序列点裁短：图表本身已经带着完整的点，计算明细
 * 里再存一份只会让档案和导出包翻倍。脚本源码保留——那是审计依据。
 */
function trimCustomForArchive(executed) {
  return executed.map((entry) => {
    const result = entry && entry.result
    if (!result || result.op !== 'custom') return entry
    return {
      ...entry,
      result: {
        ...result,
        series: (result.series || []).map(s => (
          s.points.length <= 200
            ? s
            : { ...s, points: s.points.slice(0, 200), totalPoints: s.points.length, truncated: true }
        )),
        logs: undefined,
      },
    }
  })
}

async function runQueryLoop(ctx, {
  provider, model, userText, columns, rows, signal, reasoningEffort,
  systems, maxRounds, maxTotalQueries, maxQueriesPerRound, maxTokens, deadline,
  maxCustomRuns = 0,
}) {
  const executed = []
  // 诊断材料：每轮往返的原文、每步耗时、异常时刻。只用于导出「优化诊断/」，不参与分析逻辑。
  const trace = []
  const timeline = []
  const events = []
  let customRuns = 0
  let raw = ''
  let llmError = null
  // finalObj 只装「模型说不再查了」那一轮的产物；planHint 是中途某一轮的探索计划，
  // 仅用于中断后向用户解释「它当时打算做什么」，绝不能当结论用。
  let finalObj = null
  let planHint = null
  let interrupted = false
  let rounds = 0
  let finishKind = null
  let finalTruncated = false
  for (let round = 0; ; round += 1) {
    // 停止请求可能在两轮之间到达：这里先断一次，别把整轮模型调用白跑完
    signal?.throwIfAborted?.()
    const budgetLeft = deadline ? deadline - Date.now() : Number.POSITIVE_INFINITY
    const queriesLeft = maxTotalQueries - executed.length
    // 预算不足 FINAL_ROUND_RESERVE_MS 时不再接受新查询：把最后一段时间专门留给
    // 「收尾出结论」，否则会出现「算了一堆、一个字结论都没有」的结果。
    const reserveLeft = deadline ? budgetLeft - FINAL_ROUND_RESERVE_MS : Number.POSITIVE_INFINITY
    const canQueryMore = round < maxRounds && reserveLeft > 0 && queriesLeft > 0 && budgetLeft > 0
    const isFinal = !canQueryMore
    const allowedThisRound = Math.min(maxQueriesPerRound, queriesLeft)
    const system = round === 0 ? systems.first : (isFinal ? systems.final : (systems.next || systems.first))
    const roundText = round === 0 ? userText : [
      userText,
      '',
      '宿主已执行你的查询，真实结果如下（数字可直接引用，其中 index 是可用于 evidence 的下标）：',
      JSON.stringify(compactExecutedForModel(executed)),
      '',
      isFinal
        ? '请基于这些结果给出最终 JSON，queries 必须为空数组。'
        : '如仍缺信息可再发 queries（本轮最多 ' + allowedThisRound + ' 条，剩余总预算 ' + queriesLeft + ' 条）；不需要再查就直接给出最终 JSON，此时 queries 必须为空数组。',
    ].join('\n')
    rounds = round + 1
    const roundStart = Date.now()
    const role = round === 0 ? 'first' : (isFinal ? 'final' : 'next')
    const budgetSnapshot = {
      round,
      queriesLeft,
      budgetLeftMs: Number.isFinite(budgetLeft) ? budgetLeft : null,
      allowedThisRound,
      isFinal,
    }
    try {
      const streamed = await streamLlmText(ctx, {
        provider, model, system, userText: roundText, signal, maxTokens, reasoningEffort,
      })
      raw = streamed.text
      finishKind = streamed.finishKind
    } catch (error) {
      // 用户点了「停止分析」：这不是模型故障，不能当成「调用失败」继续走降级兜底，
      // 否则界面上会拿到一份「已停止」请求产出的看似正常的结果。
      const stopped = error?.name === 'AbortError' || signal?.aborted
      trace.push(roundRecord({
        round, role, system, userText: roundText, raw: '', finishKind: null,
        parse: { ok: false, note: stopped ? '用户停止' : '模型调用失败' },
        budget: budgetSnapshot, startedAt: roundStart, ms: Date.now() - roundStart,
        error: stopped ? '用户停止' : (error instanceof Error ? error.message : String(error)),
        maxTokens, reasoningEffort, model,
      }))
      timeline.push(timelineRecord('模型调用-第' + rounds + '轮', roundStart, Date.now(), { role, ok: false }))
      if (stopped) throw error
      llmError = error instanceof Error ? error.message : String(error)
      interrupted = true
      events.push(eventRecord('模型调用失败', { round: rounds, role, message: llmError }))
      break
    }
    const obj = extractJsonObject(raw)
    if (obj && Array.isArray(obj.plan) && obj.plan.length) planHint = obj
    const queries = obj && Array.isArray(obj.queries) ? obj.queries : []
    trace.push(roundRecord({
      round, role, system, userText: roundText, raw, finishKind,
      parse: obj
        ? {
          ok: true,
          queries: queries.length,
          keys: Object.keys(obj).slice(0, 20),
          planSteps: Array.isArray(obj.plan) ? obj.plan.length : 0,
          charts: Array.isArray(obj.charts) ? obj.charts.length : 0,
          conclusions: Array.isArray(obj.conclusions) ? obj.conclusions.length : 0,
          replyChars: typeof obj.reply === 'string' ? obj.reply.length : 0,
        }
        : {
          ok: false,
          note: finishKind === 'max-tokens' ? '输出触达长度上限，没能拿到完整 JSON' : '输出里没有可用 JSON',
          head: String(raw || '').slice(0, 300),
        },
      budget: budgetSnapshot, startedAt: roundStart, ms: Date.now() - roundStart,
      maxTokens, reasoningEffort, model,
    }))
    timeline.push(timelineRecord('模型调用-第' + rounds + '轮', roundStart, Date.now(), {
      role, ok: Boolean(obj), outputChars: String(raw || '').length, finishKind: finishKind || null,
    }))
    // 只有「这一轮不再要求查算」时，它才是最终产物。中间轮那些「先核对一下」的计划
    // 一旦被当成结论，界面就会出现「只有一步、没有图表、没有结论」的空壳（真实踩过）。
    if (!queries.length || isFinal) {
      finalObj = obj
      finalTruncated = Boolean(obj) && finishKind === 'max-tokens'
      break
    }
    for (const query of queries.slice(0, allowedThisRound)) {
      const index = executed.length
      const opName = String(query && query.op ? query.op : '').trim()
      const queryStart = Date.now()
      // 脚本段数单独记账：它不占用「查几条」的预算，但也不能无限跑。
      if (opName === 'custom') {
        if (customRuns >= maxCustomRuns) {
          executed.push({
            index,
            query: { op: 'custom', purpose: query && query.purpose },
            error: maxCustomRuns > 0
              ? '自定义脚本这次已经跑满 ' + maxCustomRuns + ' 段，后面的分析请用已有的计算结果'
              : '当前场景不支持自定义脚本',
          })
          events.push(eventRecord('自定义计算被限额拦下', { index, round: rounds, limit: maxCustomRuns }))
          timeline.push(timelineRecord('计算-' + index, queryStart, Date.now(), { op: opName, ok: false, limited: true }))
          continue
        }
        customRuns += 1
      }
      try {
        executed.push({ index, query, result: runQuery(query, columns, rows) })
        timeline.push(timelineRecord('计算-' + index, queryStart, Date.now(), { op: opName, ok: true }))
      } catch (error) {
        executed.push({ index, query, error: error instanceof Error ? error.message : String(error) })
        events.push(eventRecord('计算失败', {
          index, round: rounds, op: opName,
          message: error instanceof Error ? error.message : String(error),
        }))
        timeline.push(timelineRecord('计算-' + index, queryStart, Date.now(), { op: opName, ok: false }))
      }
    }
  }
  return {
    obj: finalObj, planHint, raw, llmError, executed, rounds, finishKind, interrupted, finalTruncated, customRuns,
    trace, timeline, events,
  }
}

/**
 * 派生列只在这一轮请求内有效：模型可能用 derive 造出「ln产量」再画图或做检验，
 * 但这些列不该写进档案，也不该污染解析缓存里的原始行。请求结束时统一清掉。
 * cleanupDerived 是纯数据操作，实现放在 compute.js，与 derive 本身待在一起。
 */

export function apply(ctx) {
  const routes = [
    [PREVIEW_PATH, ['POST'], 'buffered', (req) => handlePreview(req)],
    [ANALYZE_PATH, ['POST'], 'buffered', (req) => handleAnalyze(ctx, req)],
    [CHAT_PATH, ['POST'], 'buffered', (req) => handleChat(ctx, req)],
    [SESSIONS_PATH, ['GET'], 'buffered', () => handleListSessions()],
    [SESSION_PATH, ['GET', 'DELETE'], 'buffered', (req) => (
      String(req.method || 'GET').toUpperCase() === 'DELETE' ? handleDeleteSession(req) : handleGetSession(req)
    )],
    [RENAME_PATH, ['POST'], 'buffered', (req) => handleRenameSession(req)],
    [EXPORT_PATH, ['POST'], 'buffered', (req) => handleExportSession(req)],
    [JOB_PATH, ['GET'], 'buffered', (req) => handleJobStatus(req)],
    [STOP_PATH, ['POST'], 'buffered', (req) => handleStopJob(req)],
    [CHART_PATH, ['GET'], 'buffered', (req) => handleChartSvg(req)],
    [ENCODINGS_PATH, ['GET'], 'buffered', () => jsonResponse({ ok: true, encodings: TEXT_ENCODINGS })],
  ]
  for (const [path, methods, requestBody, fetch] of routes) {
    ctx.effect(
      () => ctx.connection.fetch.register({ path, methods, requestBody, fetch }),
      'data-analysis: ' + path,
    )
  }
  ctx.effect(() => {
    void ensureLibrary().catch(() => {})
    return () => {}
  }, 'data-analysis: ensure library')
}

/**
 * 尽力取宿主版本：不同 dsh 版本把版本号挂在不同的地方，取不到就写 null，
 * 不让「诊断材料缺一个字段」变成一次异常。
 */
function detectDshVersion(ctx) {
  // Cordis 对未 inject 的服务用 Proxy：读 ctx.app 会直接抛
  // 「cannot get property "app" without inject」，可选链挡不住。
  // 诊断落盘不能被这一下带崩，所以每个候选都单独 try。
  const read = (getter) => {
    try {
      const value = getter()
      if (typeof value === 'string' && value.trim()) return value.trim()
    } catch {
      /* 未注入或不可读：跳过 */
    }
    return null
  }
  return read(() => ctx?.app?.version)
    || read(() => ctx?.version)
    || read(() => ctx?.host?.version)
    || read(() => ctx?.env?.dshVersion)
    || null
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })
}

function decodeFileBase64(fileBase64) {
  if (typeof fileBase64 !== 'string' || !fileBase64) throw new Error('missing_file')
  const cleaned = fileBase64.includes(',') ? fileBase64.split(',').pop() : fileBase64
  return Buffer.from(cleaned, 'base64')
}

/**
 * 解析缓存：同一份文件在 预览 → 分析 → 每次追问 之间不再重复解析。
 * 32 MB 的 CSV 解析一次要几百毫秒到数秒，追问时重解析会让每句话都卡一下。
 * 键里带扩展名（编码探测与 Excel/CSV 分支取决于它）和图省/编码/分隔符参数。
 */
const PARSE_CACHE_MAX_ENTRIES = 4
const PARSE_CACHE_MAX_ROWS = 600000
const parseCache = new Map()
let parseCacheRows = 0

function cacheableParse({ bytes, fileName, encoding, sheetName, delimiter }) {
  const ext = /\.([^.\\/]+)$/.exec(String(fileName || ''))?.[1]?.toLowerCase() || ''
  const hash = sha256Hex(bytes)
  const key = [hash, ext, sheetName || '', encoding || '', delimiter || ''].join('|')
  const hit = parseCache.get(key)
  if (hit) {
    // LRU：命中后移到队尾
    parseCache.delete(key)
    parseCache.set(key, hit)
    return { parsed: hit.parsed, cached: true }
  }
  const parsed = parseDataFile({ bytes, fileName, encoding, sheetName, delimiter })
  const record = { parsed, rows: parsed.rowCount }
  // 同时登记「本次请求的参数」和「实际生效的参数」两个键：预览/分析用自动识别（参数为空），
  // 追问用档案里解析出的编码与分隔符，两者应当命中同一条缓存。
  const canonicalKey = [hash, ext, sheetName || '', parsed.encoding || '', parsed.delimiterRaw || ''].join('|')
  parseCache.set(key, record)
  if (canonicalKey !== key) parseCache.set(canonicalKey, record)
  parseCacheRows += parsed.rowCount
  while (parseCache.size > PARSE_CACHE_MAX_ENTRIES || parseCacheRows > PARSE_CACHE_MAX_ROWS) {
    const oldest = parseCache.keys().next()
    if (oldest.done) break
    const evicted = parseCache.get(oldest.value)
    parseCache.delete(oldest.value)
    // 同一条记录可能挂在两个键上，只有它是最后一份引用时才扣减行数
    if (![...parseCache.values()].includes(evicted)) parseCacheRows -= evicted.rows
  }
  return { parsed, cached: false }
}

async function streamLlmText(ctx, { provider, model, system, userText, signal, maxTokens, reasoningEffort }) {
  const call = await ctx.llm.prepareCall({
    provider,
    model,
    maxTokens: maxTokens || 4096,
    // 只有用户显式选了档位才传：不传时沿用该模型自己的默认档位
    ...(reasoningEffort ? { reasoningEffort } : {}),
  }, signal)
  const options = {
    ...call.config,
    system,
    messages: [{ role: 'user', content: [{ type: 'text', text: userText }] }],
    signal,
  }
  let text = ''
  let finish = null
  for await (const chunkEvent of call.stream(options)) {
    signal?.throwIfAborted?.()
    if (chunkEvent?.type === 'text-delta' && typeof chunkEvent.text === 'string') text += chunkEvent.text
    if (chunkEvent?.type === 'finish') finish = chunkEvent.reason || null
  }
  if (finish && finish.kind === 'error') {
    const msg = finish.failure && (finish.failure.message || finish.failure.code)
    throw new Error('模型返回错误' + (msg ? '：' + msg : ''))
  }
  return { text: text.trim(), finishKind: finish ? finish.kind : null }
}

async function handlePreview(request) {
  try {
    const body = await request.json().catch(() => null)
    if (!body || typeof body !== 'object') return jsonResponse({ error: 'invalid_json', message: '请求体必须是 JSON' }, 400)
    const fileName = typeof body.fileName === 'string' ? body.fileName : 'data.csv'
    const encoding = typeof body.encoding === 'string' && body.encoding ? body.encoding : undefined
    const sheetName = typeof body.sheetName === 'string' ? body.sheetName : undefined
    const delimiter = typeof body.delimiter === 'string' ? body.delimiter : undefined
    let bytes
    try { bytes = decodeFileBase64(body.fileBase64) } catch {
      return jsonResponse({ error: 'missing_file', message: '请先选择数据文件' }, 400)
    }
    if (!bytes.length) return jsonResponse({ error: 'empty_file', message: '文件为空' }, 400)
    assertFileSize(bytes)
    const { parsed, cached: parsedFromCache } = cacheableParse({ bytes, fileName, encoding, sheetName, delimiter })
    return jsonResponse({
      ok: true,
      parsedFromCache,
      kind: parsed.kind,
      encoding: parsed.encoding,
      encodingConfidence: parsed.encodingConfidence,
      detectedEncoding: parsed.detectedEncoding ?? null,
      delimiter: parsed.delimiter,
      delimiterRaw: parsed.delimiterRaw ?? null,
      sheetNames: parsed.sheetNames,
      activeSheet: parsed.activeSheet,
      columns: parsed.columns,
      // Detected types travel with the preview so the user can override them before
      // analysis — the automatic guess must never be the only word on the subject.
      columnTypes: detectColumnTypes(parsed.columns, parsed.rows),
      rowCount: parsed.rowCount,
      colCount: parsed.colCount,
      previewRows: parsed.previewRows,
      warnings: parsed.warnings,
      hash: parsed.hash,
      supportedEncodings: parsed.supportedEncodings || TEXT_ENCODINGS,
    })
  } catch (error) {
    return jsonResponse({ error: 'preview_failed', message: error instanceof Error ? error.message : String(error) }, 422)
  }
}

function fmtStat(v) {
  if (v === null || v === undefined || !Number.isFinite(Number(v))) return '—'
  const n = Number(v)
  return Number.isInteger(n) ? String(n) : String(Number(n.toFixed(3)))
}

function defaultPlan(profile) {
  const steps = [
    {
      id: 's1', title: '数据概览', method: '描述统计与缺失检查', rationale: '确认样本量、列类型与缺失情况',
      resultSummary: '共 ' + profile.rowCount + ' 行 ' + profile.colCount + ' 列',
      executed: true, evidence: [], evidenceLines: ['宿主计算：描述统计与缺失检查'],
    },
  ]
  const charts = []
  // Prefer a grouping column with a small number of repeated categories (skip ID-like columns).
  const catCandidates = (profile.columns || []).filter(c => c.type === 'categorical' && c.counts && c.counts.unique >= 2 && c.counts.unique <= 12 && c.counts.unique < profile.rowCount)
  const cat = catCandidates.length ? catCandidates[0].name : null
  const num = profile.numericColumns?.[0]
  const num2 = profile.numericColumns?.[1]
  if (cat) charts.push({ id: 'c1', type: 'bar', title: prettyLabel(cat) + ' 计数', x: cat, agg: 'count', note: '分组样本量' })
  if (num) charts.push({ id: 'c2', type: 'hist', title: prettyLabel(num) + ' 分布', x: num, note: '数值分布' })
  if (num && cat) charts.push({ id: 'c3', type: 'bar', title: '各组' + prettyLabel(num) + '均值（按' + prettyLabel(cat) + '）', x: cat, y: num, agg: 'mean', note: '分组比较' })
  if (num && num2) charts.push({ id: 'c4', type: 'scatter', title: prettyLabel(num) + ' 与 ' + prettyLabel(num2) + ' 的关系', x: num, y: num2, note: '相关散点' })
  const conclusions = []
  for (const col of profile.columns || []) {
    if (col.type === 'numeric' && col.stats) {
      conclusions.push({
        id: 'k-' + col.name,
        text: prettyLabel(col.name) + '：均值 ' + fmtStat(col.stats.mean) + '，标准差 ' + fmtStat(col.stats.std) + '，范围 ' + fmtStat(col.stats.min) + '–' + fmtStat(col.stats.max) + '（n=' + col.stats.count + '）',
        basedOn: ['s1'],
        numbersCited: [col.stats.mean, col.stats.std, col.stats.min, col.stats.max],
      })
    }
  }
  if (profile.correlations?.[0]) {
    const c = profile.correlations[0]
    conclusions.push({ id: 'k-corr', text: prettyLabel(c.a) + ' 与 ' + prettyLabel(c.b) + ' 的 Pearson r = ' + c.r + '（n = ' + c.n + '）', basedOn: ['s1', 'c4'], numbersCited: [c.r, c.n] })
  }
  return { plan: steps, charts, conclusions, reply: '已由插件根据计算结果生成探索性分析（未经模型）。' }
}

/**
 * 图表可以引用自定义脚本算出的序列：{"fromCustom":{"index":3,"series":"温度"}}。
 * index 指向已执行的查询下标——宿主去那里取真实结果，模型不需要（也不应该）把
 * 数字抄进图表规格里。抄进去就等于绕过了「数字来自计算」这条线。
 */
function resolveCustomChartSpec(spec, executed) {
  const ref = spec && spec.fromCustom
  if (!ref) return spec
  const index = Number(ref.index)
  const entry = Array.isArray(executed) ? executed[index] : null
  if (!entry) throw new Error('图表引用的计算编号不存在：' + (ref.index === undefined ? '（缺 index）' : ref.index))
  if (entry.error) throw new Error('图表引用的那次计算失败了：' + entry.error)
  const result = entry.result || {}
  if (result.op !== 'custom') {
    throw new Error('图表只能引用自定义脚本算出的序列，编号 ' + index + ' 是「' + describeQueryEntry(entry) + '」')
  }
  const list = Array.isArray(result.series) ? result.series : []
  if (!list.length) throw new Error('编号 ' + index + ' 的自定义计算没有产出序列（只给了标量或表格），无法画图')
  const want = ref.series ? String(ref.series) : null
  const picked = want ? list.filter(s => s.name === want) : list
  if (!picked.length) {
    throw new Error('编号 ' + index + ' 的计算里没有名为「' + want + '」的序列，可用：' + list.map(s => s.name).join('/'))
  }
  const first = picked[0]
  return {
    ...spec,
    points: picked.length === 1 ? first.points : null,
    seriesList: picked.length > 1 ? picked.map(s => ({ name: s.name, points: s.points })) : null,
    seriesName: first.name,
    xLabel: spec.xLabel || first.xLabel,
    yLabel: spec.yLabel || first.yLabel,
    customIndex: index,
  }
}

function materializeCharts(specs, columns, rows, existingVersions, executed) {
  const charts = []
  const chartVersions = { ...(existingVersions || {}) }
  for (const spec of specs || []) {
    if (!spec || typeof spec !== 'object') continue
    try {
      const chart = buildChart(resolveCustomChartSpec(spec, executed), columns, rows)
      const prev = chartVersions[chart.id] || []
      const version = prev.length + 1
      chart.version = version
      const stamped = { ...chart, version }
      chartVersions[chart.id] = [...prev, stamped]
      charts.push(stamped)
    } catch (error) {
      charts.push({
        id: spec.id || ('err-' + Date.now()),
        title: spec.title || '图表失败',
        error: error instanceof Error ? error.message : String(error),
        version: 1,
      })
    }
  }
  return { charts, chartVersions }
}

/**
 * Keeps only conclusions that actually point at something the UI can show.
 * A dangling basedOn id breaks the traceability promise, so those refs are dropped
 * and the conclusion falls back to the always-present host profile step.
 */
function sanitizeConclusions(list, validRefs) {
  const out = []
  for (const raw of Array.isArray(list) ? list : []) {
    if (!raw || typeof raw !== 'object') continue
    const text = typeof raw.text === 'string' ? raw.text.trim() : ''
    if (!text) continue
    const declared = Array.isArray(raw.basedOn) ? raw.basedOn : (raw.basedOn ? [raw.basedOn] : [])
    let basedOn = declared.map(String).filter(id => validRefs.has(id))
    if (!basedOn.length) basedOn = validRefs.has('host-profile') ? ['host-profile'] : []
    out.push({ ...raw, text, basedOn })
  }
  return out
}

/**
 * 数据剖析的 markdown 表格。界面与导出报告都按 markdown 渲染，
 * 所以这里直接给表，而不是用 `|` 把十二行摘要拼成一行文本。
 */
export function profileMarkdownTable(profile, limit = 14) {
  const cols = Array.isArray(profile?.columns) ? profile.columns : []
  const typeLabel = { numeric: '数值', date: '日期', categorical: '类别' }
  const num = (v) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? '—' : String(Number(Number(v).toFixed(3))))
  const cell = (text) => String(text ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ')
  const lines = [
    '| 列名 | 类型 | 缺失 | 概况 |',
    '| --- | --- | ---: | --- |',
  ]
  for (const col of cols.slice(0, limit)) {
    let detail = '—'
    if (col.stats) {
      const s = col.stats
      detail = '均值 ' + num(s.mean) + '，标准差 ' + num(s.std) + '，中位数 ' + num(s.median)
        + '，范围 ' + num(s.min) + '–' + num(s.max) + '，n = ' + (s.count ?? '—')
    } else if (col.dates) {
      detail = '时间 ' + (col.dates.min || '—') + ' 至 ' + (col.dates.max || '—')
        + (col.dates.spanDays !== null && col.dates.spanDays !== undefined ? '（' + num(col.dates.spanDays) + ' 天）' : '')
    } else if (col.counts && Array.isArray(col.counts.top) && col.counts.top.length) {
      detail = '取值 ' + col.counts.top.slice(0, 3).map(v => v.value + '(' + v.count + ')').join('、')
        + (col.counts.unique > 3 ? ' 等 ' + col.counts.unique + ' 种' : '')
    }
    if (col.excluded > 0) detail += '；' + col.excluded + ' 个非数值已排除'
    lines.push('| ' + cell(col.name) + ' | ' + (typeLabel[col.type] || col.type || '—') + ' | ' + (col.missing ?? 0) + ' | ' + cell(detail) + ' |')
  }
  if (cols.length > limit) {
    lines.push('| … | | | 还有 ' + (cols.length - limit) + ' 列，见「数据预览」 |')
  }
  return lines.join('\n')
}

async function handleAnalyze(ctx, request) {
  // 放在 try 外面：catch/finally 要靠它把任务状态收尾（abort 之后也还知道是哪个任务）
  let sessionIdForJob = null
  // 只有真正开了任务的那次请求才配收尾。并发被挡下（409）、参数不全（400）的请求
  // 也会走到 finally，若不加这个判断，它会把别人正在跑的任务的 controller 删掉，
  // 之后「停止分析」就变成一个点了没反应的按钮。
  let jobController = null
  try {
    const body = await request.json().catch(() => null)
    if (!body || typeof body !== 'object') return jsonResponse({ error: 'invalid_json', message: '请求体必须是 JSON' }, 400)
    const provider = typeof body.provider === 'string' ? body.provider.trim() : ''
    const model = typeof body.model === 'string' ? body.model.trim() : ''
    let fileName = typeof body.fileName === 'string' ? body.fileName : 'data.csv'
    let encoding = typeof body.encoding === 'string' && body.encoding ? body.encoding : undefined
    let sheetName = typeof body.sheetName === 'string' ? body.sheetName : undefined
    let delimiter = typeof body.delimiter === 'string' ? body.delimiter : undefined
    const question = typeof body.question === 'string' ? body.question.trim() : ''
    const sessionId = typeof body.sessionId === 'string' && body.sessionId ? body.sessionId : newId()
    const reasoningEffort = sanitizeReasoningEffort(body.reasoningEffort)
    sessionIdForJob = sessionId
    if (!provider || !model) return jsonResponse({ error: 'missing_model', message: '请先选择已配置的模型' }, 400)
    // 同一份档案不并行跑两次：第二次直接回「正在分析」，交给界面去显示进度
    if (getJob(sessionId)?.running) {
      return jsonResponse({ error: 'already_running', message: '这份档案正在分析中', job: jobSnapshot(sessionId) }, 409)
    }

    // Re-analysing an archived study: the source file already lives on disk, so the
    // client may omit fileBase64 and only send the session id.
    let bytes
    if (body.fileBase64) {
      try { bytes = decodeFileBase64(body.fileBase64) } catch {
        return jsonResponse({ error: 'missing_file', message: '请先选择数据文件' }, 400)
      }
    } else {
      const stored = await loadSession(sessionId)
      if (!stored || !stored.fileBytes) {
        return jsonResponse({ error: 'missing_file', message: '请先选择数据文件，或从档案中打开一份研究' }, 400)
      }
      bytes = stored.fileBytes
      fileName = stored.fileName || fileName
      encoding = encoding || stored.encoding || undefined
      sheetName = sheetName || stored.activeSheet || undefined
      delimiter = delimiter || stored.delimiterRaw || undefined
    }
    assertFileSize(bytes)
    const typeOverrides = sanitizeTypeOverrides(body.columnTypes)
    const { parsed, cached: parsedFromCache } = cacheableParse({ bytes, fileName, encoding, sheetName, delimiter })
    const profile = profileDataset(parsed.columns, parsed.rows, { typeOverrides })
    const fileMeta = {
      fileName, kind: parsed.kind, encoding: parsed.encoding, delimiter: parsed.delimiter, activeSheet: parsed.activeSheet,
    }
    const summary = profileToPromptText(profile, fileMeta)
    const userText = [
      '统计摘要（宿主计算，真实数字）：',
      summary,
      '',
      question ? ('用户研究需求：' + question) : '用户未提出具体需求：请做整体探索性分析。',
      '',
      '先判断这份摘要够不够支撑你的分析：不够就发 queries 向宿主索取计算，够了直接输出分析 JSON。',
    ].join('\n')

    // 图表上限随列数放宽，但保底 4 张、封顶 8 张：既不强迫模型只画 4 张，也不让它画 30 张。
    const maxCharts = Math.max(4, Math.min(8, parsed.colCount))
    // 任务自己的 controller：面板卸载、连接断开都不会取消它，只有「停止分析」会
    const controller = new AbortController()
    jobController = controller
    activeStops.set(sessionId, controller)
    setJob(sessionId, {
      running: true, phase: 'analyzing', cancelled: false, error: null, payload: null, startedAt: Date.now(),
    })
    const signal = controller.signal
    // 工作集：derive 派生的列挂在这里，本请求算完统一清理，不写档案也不进缓存。
    const workColumns = [...parsed.columns]
    const workRows = parsed.rows
    // 提示词先构造好再传进去：诊断材料要存一份完整原文，才能事后 diff「改了哪句话」
    const analyzeSystems = {
      first: analyzeSystem(maxCharts, MAX_QUERIES_PER_ROUND),
      next: analyzeRoundSystem(maxCharts, MAX_QUERIES_PER_ROUND),
      final: analyzeFinalSystem(maxCharts),
    }
    const analysisStartedAt = Date.now()
    let loop
    try {
      loop = await runQueryLoop(ctx, {
        provider, model, userText, columns: workColumns, rows: workRows, signal, reasoningEffort,
        systems: analyzeSystems,
        maxRounds: MAX_ROUNDS_ANALYZE,
        maxTotalQueries: MAX_QUERIES_TOTAL_ANALYZE,
        maxQueriesPerRound: MAX_QUERIES_PER_ROUND,
        maxTokens: 16384,
        deadline: Date.now() + ANALYZE_BUDGET_MS,
        maxCustomRuns: MAX_CUSTOM_RUNS_ANALYZE,
      })
    } catch (error) {
      cleanupDerived(workRows, workColumns, parsed.columns.length)
      throw error
    }
    const { obj, planHint, raw, llmError, executed, rounds, finishKind, interrupted, finalTruncated, customRuns } = loop
    const lastTrace = Array.isArray(loop.trace) ? loop.trace : []
    const lastTimeline = Array.isArray(loop.timeline) ? loop.timeline : []
    const lastEvents = Array.isArray(loop.events) ? loop.events : []

    let planObj = obj
    let usedFallback = false
    let fallbackReason = null
    // 模型声明的 evidence 里指向不存在下标的那些：模型「凭空指认证据」的量化指标
    const evidenceDropped = []
    // 「有东西可交」才算成功：模型偶尔会规规矩矩回一份四个字段全空的 JSON（尤其在
    // 思考档位高、被要求「先别下结论」之后），单看 plan 是数组就会误判成正常结果，
    // 界面上又是一个只有宿主剖析的空壳。
    const hasAnyContent = Boolean(planObj) && (
      (Array.isArray(planObj.plan) && planObj.plan.length > 0)
      || (Array.isArray(planObj.charts) && planObj.charts.length > 0)
      || (Array.isArray(planObj.conclusions) && planObj.conclusions.length > 0)
    )
    if (!hasAnyContent) {
      usedFallback = true
      // 说清是哪一种失败：模型报错、输出被截断、还是干脆没吐 JSON。用户和模型
      // 都要能据此判断「该重试、该换模型、还是该缩小问题范围」。
      if (interrupted) {
        fallbackReason = '模型在补充计算后没有给出最终分析' + (llmError ? '（' + llmError + '）' : '')
          + (executed.length ? '，此前已完成 ' + executed.length + ' 次计算' : '')
      } else if (finishKind === 'max-tokens') {
        fallbackReason = '模型输出达到长度上限被截断，未能得到完整的分析 JSON'
      } else if (!raw) {
        fallbackReason = '模型没有返回内容'
      } else if (!planObj) {
        fallbackReason = '模型返回的内容不是可用的分析 JSON'
      } else {
        fallbackReason = '模型返回的 JSON 里没有任何步骤、图表或结论'
      }
      planObj = defaultPlan(profile)
    }

    // Always prepend a host-computed profile step for traceability
    const hostStep = {
      id: 'host-profile',
      title: '宿主数据剖析',
      method: '编码解析、类型推断、描述统计与 Pearson 相关',
      rationale: '所有后续结论与图表数值均来自宿主计算结果，而非模型臆造',
      resultSummary: profileMarkdownTable(profile),
      executed: true,
      custom: false,
      evidence: [],
      evidenceLines: ['宿主计算：' + parsed.rowCount + ' 行 × ' + parsed.colCount + ' 列的解析、类型推断与描述统计'],
    }

    // 模型给的 evidence 是「我这一步基于哪几次真实计算」，越界或非法的一律丢掉，
    // 没有证据的步骤保留但不冒充已执行——界面上会标成「未执行计算」。
    const modelSteps = usedFallback ? [] : (planObj.plan || []).map((s, i) => {
      const declared = Array.isArray(s.evidence) ? s.evidence : (Number.isInteger(s.evidence) ? [s.evidence] : [])
      const numbers = declared.map(n => Number(n))
      const dropped = numbers.filter(n => !(Number.isInteger(n) && n >= 0 && n < executed.length))
      if (dropped.length) evidenceDropped.push({ step: s.id || ('s' + (i + 1)), dropped: dropped.slice(0, 12), declared: numbers.length })
      const evidence = numbers
        .filter(n => Number.isInteger(n) && n >= 0 && n < executed.length)
        .filter((n, idx, arr) => arr.indexOf(n) === idx)
      const customEvidence = evidence.filter(n => executed[n] && executed[n].result && executed[n].result.op === 'custom')
      return {
        id: s.id || ('s' + (i + 1)),
        title: s.title || ('步骤 ' + (i + 1)),
        method: s.method || '',
        rationale: s.rationale || '',
        resultSummary: s.resultSummary || '',
        evidence,
        // 这一步有没有用到自定义计算：界面上要把这类结果和标准计算分开标出来
        custom: customEvidence.length > 0,
        customEvidence,
        customRuns: customEvidence.map((n) => {
          const r = executed[n].result || {}
          return {
            index: n,
            purpose: r.purpose || '',
            code: r.code || '',
            ms: r.ms,
            rowsUsed: r.rowsUsed,
            ofRows: r.ofRows,
            scalars: r.scalars || [],
            notes: r.notes || [],
            checks: r.checks || [],
            tables: (r.tables || []).length,
            series: (r.series || []).length,
          }
        }),
        executed: evidence.length > 0,
        evidenceLines: evidence.map(n => describeQueryEntry(executed[n])),
      }
    })
    let mergedSteps
    if (usedFallback) {
      mergedSteps = [hostStep, ...(planObj.plan || []).map((s, i) => ({
        id: s.id || ('s' + (i + 1)),
        title: (s.title || ('步骤 ' + (i + 1))) + '（插件自动生成，未经模型）',
        method: s.method || '',
        rationale: s.rationale || '',
        resultSummary: s.resultSummary || '',
        evidence: [],
        executed: true,
        evidenceLines: ['宿主计算（非模型）：' + (s.method || '描述统计')],
      }))]
    } else {
      mergedSteps = [hostStep, ...modelSteps.filter(s => s.id !== 'host-profile')]
    }

    // 图表可以用本轮 derive 出来的列，所以按工作集（含派生列）构建；构建完再清掉派生列。
    const { charts, chartVersions } = materializeCharts(planObj.charts || [], workColumns, workRows, {}, executed)
    cleanupDerived(workRows, workColumns, parsed.columns.length)
    const rawConclusions = Array.isArray(planObj.conclusions) ? planObj.conclusions : defaultPlan(profile).conclusions
    const validRefs = new Set([
      ...mergedSteps.map(s => s.id).filter(Boolean),
      ...charts.map(c => c.id).filter(Boolean),
    ])
    let conclusions = sanitizeConclusions(rawConclusions, validRefs)
    let reply = typeof planObj.reply === 'string' && planObj.reply.trim() ? planObj.reply.trim() : '分析完成'
    // 模型中途给过的探索计划：分析中断时用它告诉用户「AI 本来打算做什么」，
    // 比只说「未经模型分析」有用得多。
    const planHintTitles = (planHint && Array.isArray(planHint.plan) ? planHint.plan : [])
      .map(s => (s && typeof s.title === 'string' ? s.title.trim() : ''))
      .filter(Boolean)
      .slice(0, 4)
    const fallbackNotice = usedFallback
      ? ('注意：本次结果没有经过模型分析（' + fallbackReason + '）。'
        + (planHintTitles.length ? '模型原本打算做：' + planHintTitles.join(' → ') + '，但没走到结论。' : '')
        + '下面的步骤、图表和结论由插件根据实际计算结果自动生成，不是 AI 给出的结论；可点「继续分析」重试。')
      : (finalTruncated ? '提示：模型这次输出触达长度上限，结果按已产出的部分整理，可能不完整。' : null)
    if (usedFallback) {
      conclusions = conclusions.map(c => ({ ...c, source: 'host-fallback' }))
      reply = fallbackNotice
    }

    const seedChat = [{
      id: newId(),
      role: 'assistant',
      content: reply,
      createdAt: new Date().toISOString(),
      queries: trimCustomForArchive(executed),
      kind: 'analysis',
    }]

    const existingMeta = await readSessionMeta(sessionId)
    // 这次分析到底发生了什么，跟着档案落盘：导出包里也能看到「模型跑了几轮、
    // 是不是被截断、为什么走了兜底」，不必再靠翻日志猜。
    const analysisStatus = {
      rounds,
      queryCount: executed.length,
      customCount: customRuns,
      finishKind: finishKind || null,
      llmError: llmError || null,
      usedFallback,
      fallbackReason,
      outputTruncated: finalTruncated,
      planHint: planHintTitles,
    }
    const meta = await saveSession({
      id: sessionId,
      title: existingMeta?.title ?? null,
      createdAt: existingMeta?.createdAt,
      fileName,
      hash: parsed.hash,
      kind: parsed.kind,
      encoding: parsed.encoding,
      delimiter: parsed.delimiter,
      delimiterRaw: parsed.delimiterRaw,
      activeSheet: parsed.activeSheet,
      sheetNames: parsed.sheetNames,
      columns: parsed.columns,
      columnTypes: typeOverrides,
      rowCount: parsed.rowCount,
      colCount: parsed.colCount,
      question,
      provider,
      model,
      // 记下这次用的档位：重开档案时界面能还原，导出包里的 meta.json 也看得到口径
      reasoningEffort: reasoningEffort || existingMeta?.reasoningEffort || null,
      analysisStatus,
      profile,
      steps: mergedSteps,
      charts,
      chartVersions,
      conclusions,
      chat: seedChat,
      fileBytes: bytes,
    })

    // 诊断材料落盘：提示词原文、每轮往返、时间线、事件、环境快照、基线指标。
    // 单独写 trace/ 目录，不塞进 meta.json——档案是给界面读的，这是给改代码的人读的。
    // 写失败绝不影响用户拿到结果，所以整体 try 住。
    const elapsedMs = Date.now() - analysisStartedAt
    try {
      const buildInfo = await clientBuildInfo()
      await saveTrace(sessionId, 'analyze', {
        schema: DIAGNOSTICS_SCHEMA,
        kind: 'analyze',
        createdAt: new Date().toISOString(),
        runtime: runtimeSnapshot({ ...buildInfo, dshVersion: detectDshVersion(ctx) }),
        environment: parseDiagnostics({ fileMeta, parsed, profile, columnTypes: typeOverrides, parsedFromCache }),
        model: { provider, model, reasoningEffort: reasoningEffort || null, maxTokens: 16384, maxCharts },
        budgets: {
          rounds: MAX_ROUNDS_ANALYZE,
          queries: MAX_QUERIES_TOTAL_ANALYZE,
          queriesPerRound: MAX_QUERIES_PER_ROUND,
          customRuns: MAX_CUSTOM_RUNS_ANALYZE,
          wallMs: ANALYZE_BUDGET_MS,
          finalReserveMs: FINAL_ROUND_RESERVE_MS,
        },
        // 提示词全文单独留一份：模型只有一轮就收尾时，续轮/收尾那两套没进 rounds，
        // 但它们恰恰是「为什么不深入」最可疑的地方，必须能看到原文。
        prompts: {
          first: clipText(analyzeSystems.first),
          next: clipText(analyzeSystems.next),
          final: clipText(analyzeSystems.final),
        },
        rounds: lastTrace,
        timeline: lastTimeline,
        events: lastEvents,
        evidence: { dropped: evidenceDropped },
        outcome: {
          usedFallback,
          fallbackReason: fallbackReason ? redactText(fallbackReason) : null,
          interrupted,
          outputTruncated: finalTruncated,
          finishKind: finishKind || null,
          llmError: llmError ? redactText(llmError) : null,
          planHint: planHintTitles,
          replyChars: reply.length,
        },
        baseline: analysisBaseline({
          session: {
            fileName, rowCount: parsed.rowCount, colCount: parsed.colCount, hash: parsed.hash,
            provider, model, reasoningEffort: reasoningEffort || null,
          },
          status: analysisStatus,
          steps: mergedSteps,
          charts,
          conclusions,
          queries: executed,
          elapsedMs,
        }),
      })
    } catch { /* 诊断材料写失败不影响主流程 */ }

    const payload = {
      ok: true,
      sessionId,
      meta,
      profile,
      steps: mergedSteps,
      charts,
      chartVersions,
      conclusions,
      reply,
      chat: seedChat,
      queries: trimCustomForArchive(executed),
      queryRounds: rounds,
      columnTypes: typeOverrides,
      llmRaw: raw ? raw.slice(0, 6000) : null,
      finishKind,
      llmError,
      usedFallback,
      fallbackReason,
      fallbackNotice,
      analysisStatus,
      outputTruncated: finalTruncated,
      planHint: planHintTitles,
      reasoningEffort: reasoningEffort || existingMeta?.reasoningEffort || null,
      modelUsed: !usedFallback,
      parsedFromCache,
      libraryRoot: libraryRoot(),
    }
    // 结果留在任务表里：界面上切走再回来仍能把这批结果领走
    setJob(sessionId, { running: false, phase: 'done', payload })
    return jsonResponse(payload)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (!jobController) return jsonResponse({ error: 'analyze_failed', message }, 502)
    if (error?.name === 'AbortError') {
      setJob(sessionIdForJob, { running: false, phase: 'stopped', cancelled: true })
      return jsonResponse({ error: 'stopped', message: '分析已停止' }, 499)
    }
    setJob(sessionIdForJob, { running: false, phase: 'failed', error: message })
    return jsonResponse({ error: 'analyze_failed', message }, 502)
  } finally {
    if (jobController && activeStops.get(sessionIdForJob) === jobController) activeStops.delete(sessionIdForJob)
  }
}

async function handleChat(ctx, request) {
  try {
    const body = await request.json().catch(() => null)
    if (!body || typeof body !== 'object') return jsonResponse({ error: 'invalid_json', message: '请求体必须是 JSON' }, 400)
    const provider = typeof body.provider === 'string' ? body.provider.trim() : ''
    const model = typeof body.model === 'string' ? body.model.trim() : ''
    const question = typeof body.question === 'string' ? body.question.trim() : ''
    const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : ''
    const history = Array.isArray(body.history) ? body.history : []
    const reasoningEffort = sanitizeReasoningEffort(body.reasoningEffort)
    if (!provider || !model) return jsonResponse({ error: 'missing_model', message: '请先选择已配置的模型' }, 400)
    if (!question) return jsonResponse({ error: 'missing_question', message: '请输入问题' }, 400)
    if (!sessionId) return jsonResponse({ error: 'missing_session', message: '请先完成数据分析' }, 400)

    const session = await loadSession(sessionId)
    if (!session) return jsonResponse({ error: 'session_not_found', message: '会话不存在，请重新分析' }, 404)

    // 这次没选档位就沿用档案里记的：重开档案直接追问，口径应和上次分析一致
    const effectiveEffort = reasoningEffort || session.reasoningEffort || null

    // 列类型：请求里带了就以请求为准（用户刚改过），否则沿用档案里保存的那份。
    const typeOverrides = Object.keys(sanitizeTypeOverrides(body.columnTypes)).length
      ? sanitizeTypeOverrides(body.columnTypes)
      : sanitizeTypeOverrides(session.columnTypes)

    // Rows are no longer persisted: the source file is the single copy on disk. Re-parsing
    // goes through the cache, so repeated follow-up questions in the same session are free.
    // Legacy sessions that still carry rows.json keep working.
    let rows = null
    let columns = session.columns
    let profile = session.profile
    let parsedFromCache = false
    if (session.fileBytes) {
      const parsedResult = cacheableParse({
        bytes: session.fileBytes,
        fileName: session.fileName,
        encoding: session.encoding || undefined,
        sheetName: session.activeSheet || undefined,
        delimiter: session.delimiterRaw || undefined,
      })
      parsedFromCache = parsedResult.cached
      rows = parsedResult.parsed.rows
      columns = parsedResult.parsed.columns
      profile = profileDataset(columns, rows, { typeOverrides })
    } else if (session.rows && session.columns) {
      rows = session.rows
      columns = session.columns
      profile = profileDataset(columns, rows, { typeOverrides })
    } else {
      return jsonResponse({ error: 'session_incomplete', message: '会话缺少数据，请重新加载文件并分析' }, 422)
    }

    const summary = profileToPromptText(profile || profileDataset(columns, rows), {
      fileName: session.fileName,
      kind: session.kind,
      encoding: session.encoding,
      delimiter: session.delimiter,
      activeSheet: session.activeSheet,
    })
    const chartBrief = (session.charts || []).map(c => ({
      id: c.id, title: c.title, type: c.type, version: c.version, computed: c.computed,
      xLabel: c.xLabel, yLabel: c.yLabel, warnings: c.warnings || [],
    }))

    const histLines = []
    for (const item of history.slice(-8)) {
      if (!item || typeof item !== 'object') continue
      const role = item.role === 'assistant' ? '助手' : '用户'
      const content = typeof item.content === 'string' ? item.content.trim() : ''
      if (content) histLines.push(role + '：' + content)
    }

    const userText = [
      '统计摘要：', summary, '',
      '已有图表：' + JSON.stringify(chartBrief), '',
      '近期对话：', histLines.join('\n') || '（无）', '',
      '用户消息：' + question,
    ].join('\n')

    // 与 /analyze 同一条查询通道：模型先说要算什么，宿主真算，再把结果回给模型作答。
    // 工作集与派生列的生命周期跟着一次请求走。
    const workColumns = [...columns]
    const workRows = rows
    const chatSystems = { first: chatSystem(MAX_QUERIES_PER_ROUND), next: chatSystem(MAX_QUERIES_PER_ROUND), final: CHAT_FINAL_SYSTEM }
    const chatStartedAt = Date.now()
    const chatLoop = await runQueryLoop(ctx, {
      provider, model, userText, columns: workColumns, rows: workRows, signal: request.signal, reasoningEffort: effectiveEffort,
      systems: chatSystems,
      maxRounds: MAX_ROUNDS_CHAT,
      maxTotalQueries: MAX_QUERIES_TOTAL_CHAT,
      maxQueriesPerRound: MAX_QUERIES_PER_ROUND,
      maxTokens: 4096,
      deadline: null,
      maxCustomRuns: MAX_CUSTOM_RUNS_CHAT,
    })
    const { obj: chatObj, raw, llmError, executed } = chatLoop
    let obj = chatObj

    let chatFallback = false
    let replyText
    if (obj && typeof obj.reply === 'string' && obj.reply.trim()) {
      replyText = obj.reply.trim()
    } else if (llmError || !raw) {
      chatFallback = true
      obj = { chartUpdates: [] }
      replyText = '模型调用失败（' + (llmError || '模型没有返回内容') + '），本次没有得到模型回答，图表未修改。'
    } else if (obj) {
      // Valid JSON but no reply field: show a placeholder instead of an empty bubble.
      replyText = '（模型这次没有给出文字说明，图表未修改）'
    } else {
      // Model answered in plain text instead of JSON: show its text, no chart changes.
      obj = { chartUpdates: [] }
      replyText = raw
    }
    let charts = session.charts || []
    let chartVersions = session.chartVersions || {}
    const updates = Array.isArray(obj.chartUpdates) ? obj.chartUpdates : []
    const applied = []

    for (const upd of updates) {
      if (!upd || typeof upd !== 'object') continue
      const action = upd.action === 'revise' ? 'revise' : 'create'
      const spec = {
        id: action === 'revise' && upd.replaceId ? upd.replaceId : (upd.id || ('chart-' + Date.now())),
        type: upd.type,
        title: upd.title,
        x: upd.x,
        y: upd.y,
        groupBy: upd.groupBy,
        agg: upd.agg,
        bins: upd.bins,
        sort: upd.sort,
        order: upd.order,
        err: upd.err,
        log: upd.log,
        seriesBy: upd.seriesBy,
        columns: upd.columns,
        fromCustom: upd.fromCustom,
        note: upd.note || question,
      }
      try {
        const built = buildChart(resolveCustomChartSpec(spec, executed), workColumns, workRows)
        const id = spec.id
        built.id = id
        const prev = chartVersions[id] || []
        built.version = prev.length + 1
        chartVersions[id] = [...prev, built]
        const idx = charts.findIndex(c => c.id === id)
        if (idx >= 0) charts = charts.map((c, i) => (i === idx ? built : c))
        else charts = [...charts, built]
        applied.push({ id, version: built.version, action })
      } catch (error) {
        // Keep the id so the UI can point at which requested chart failed.
        applied.push({ id: spec.id, action, error: error instanceof Error ? error.message : String(error) })
      }
    }

    const userMsg = { id: newId(), role: 'user', content: question, createdAt: new Date().toISOString() }
    cleanupDerived(workRows, workColumns, columns.length)
    const assistantMsg = {
      id: newId(),
      role: 'assistant',
      content: replyText,
      createdAt: new Date().toISOString(),
      chartUpdates: applied,
      queries: trimCustomForArchive(executed),
      modelFailed: chatFallback,
    }
    const chat = [...(session.chat || []), userMsg, assistantMsg]

    // `rows` is deliberately dropped: keeping it would duplicate the dataset on disk.
    const { rows: legacyRows, fileBytes: sessionBytes, ...restSession } = session
    await saveSession({
      ...restSession,
      id: sessionId,
      columns,
      columnTypes: typeOverrides,
      profile: profile || session.profile,
      charts,
      chartVersions,
      chat,
      provider,
      model,
      reasoningEffort: effectiveEffort,
      fileBytes: sessionBytes,
    })

    // 追问也要留痕：这一层最容易出「模型答得很客气但没算任何东西」，
    // 没有提示词原文和模型输出，事后只能靠猜。
    try {
      const buildInfo = await clientBuildInfo()
      await saveTrace(sessionId, 'chat', {
        schema: DIAGNOSTICS_SCHEMA,
        kind: 'chat',
        createdAt: new Date().toISOString(),
        runtime: runtimeSnapshot({ ...buildInfo, dshVersion: detectDshVersion(ctx) }),
        model: { provider, model, reasoningEffort: effectiveEffort || null, maxTokens: 4096 },
        budgets: {
          rounds: MAX_ROUNDS_CHAT,
          queries: MAX_QUERIES_TOTAL_CHAT,
          queriesPerRound: MAX_QUERIES_PER_ROUND,
          customRuns: MAX_CUSTOM_RUNS_CHAT,
          wallMs: null,
        },
        question: redactText(question).slice(0, 2000),
        prompts: {
          first: clipText(chatSystems.first),
          final: clipText(chatSystems.final),
        },
        rounds: Array.isArray(chatLoop.trace) ? chatLoop.trace : [],
        timeline: Array.isArray(chatLoop.timeline) ? chatLoop.timeline : [],
        events: Array.isArray(chatLoop.events) ? chatLoop.events : [],
        outcome: {
          modelFailed: chatFallback,
          replyChars: replyText.length,
          chartUpdates: applied.length,
          llmError: llmError ? redactText(llmError) : null,
        },
        baseline: analysisBaseline({
          session: {
            fileName: session.fileName, rowCount: session.rowCount, colCount: session.colCount, hash: session.hash ?? null,
            provider, model, reasoningEffort: effectiveEffort || null,
          },
          status: { rounds: chatLoop.rounds, finishKind: chatLoop.finishKind, usedFallback: chatFallback, llmError },
          steps: [],
          charts,
          conclusions: [],
          queries: executed,
          elapsedMs: Date.now() - chatStartedAt,
        }),
      })
    } catch { /* 诊断材料写失败不影响主流程 */ }

    return jsonResponse({
      ok: true,
      sessionId,
      message: assistantMsg,
      charts,
      chartVersions,
      applied,
      queries: trimCustomForArchive(executed),
      columnTypes: typeOverrides,
      parsedFromCache,
      llmError,
      modelFailed: chatFallback,
      reasoningEffort: effectiveEffort,
    })
  } catch (error) {
    if (error?.name === 'AbortError') return jsonResponse({ error: 'aborted', message: '对话已取消' }, 499)
    return jsonResponse({ error: 'chat_error', message: error instanceof Error ? error.message : String(error) }, 502)
  }
}

async function handleGetSession(request) {
  try {
    const url = new URL(request.url, 'http://localhost')
    const id = (url.searchParams.get('id') || '').trim()
    if (!id) return jsonResponse({ error: 'missing_id', message: '缺少会话 id' }, 400)
    const session = await loadSession(id)
    if (!session) return jsonResponse({ error: 'not_found', message: '会话不存在' }, 404)
    const { fileBytes, rows, ...rest } = session
    // Sessions saved before basedOn normalization may hold strings, and older charts
    // may be gone; normalise on read so the UI never shows a dangling reference.
    if (Array.isArray(rest.conclusions)) {
      const validRefs = new Set([
        ...(rest.steps || []).map(s => s.id).filter(Boolean),
        ...(rest.charts || []).map(c => c.id).filter(Boolean),
      ])
      rest.conclusions = sanitizeConclusions(rest.conclusions, validRefs)
    }
    // 重开档案时把数据预览一并带回：source.bin 还在，界面不该只剩「请先加载文件」。
    // 解析失败不拖垮打开本身——预览空着，步骤/结论/图照常恢复。
    let preview = null
    if (fileBytes && fileBytes.length) {
      try {
        const { parsed } = cacheableParse({
          bytes: fileBytes,
          fileName: session.fileName,
          encoding: session.encoding || undefined,
          sheetName: session.activeSheet || undefined,
          delimiter: session.delimiterRaw || undefined,
        })
        preview = {
          kind: parsed.kind,
          encoding: parsed.encoding,
          encodingConfidence: parsed.encodingConfidence,
          detectedEncoding: parsed.detectedEncoding ?? null,
          delimiter: parsed.delimiter,
          delimiterRaw: parsed.delimiterRaw ?? null,
          sheetNames: parsed.sheetNames,
          activeSheet: parsed.activeSheet,
          columns: parsed.columns,
          columnTypes: detectColumnTypes(parsed.columns, parsed.rows),
          rowCount: parsed.rowCount,
          colCount: parsed.colCount,
          previewRows: parsed.previewRows,
          warnings: parsed.warnings,
          hash: parsed.hash,
          supportedEncodings: parsed.supportedEncodings || TEXT_ENCODINGS,
          fromArchive: true,
        }
      } catch {
        preview = null
      }
    }
    return jsonResponse({
      ok: true,
      session: { ...rest, hasFile: Boolean(fileBytes), hasRows: Array.isArray(rows) },
      preview,
      libraryRoot: libraryRoot(),
    })
  } catch (error) {
    return jsonResponse({ error: 'get_failed', message: error instanceof Error ? error.message : String(error) }, 500)
  }
}

/**
 * 单张图的 SVG：前端拿到后原样插进 DOM。
 * `theme` 传 light/dark 时把 CSS 变量换成写死的颜色——导出 PNG/SVG 时页面 CSS 不参与，
 * 不换就会拿到「变量没定义」的透明字。不传则保留变量，界面切深浅色自动跟随。
 */
async function handleChartSvg(request) {
  try {
    const url = new URL(request.url, 'http://localhost')
    const id = (url.searchParams.get('id') || '').trim()
    const chartId = (url.searchParams.get('chart') || '').trim()
    if (!id) return jsonResponse({ error: 'missing_id', message: '缺少档案 id' }, 400)
    if (!chartId) return jsonResponse({ error: 'missing_chart', message: '缺少图表 id' }, 400)
    const data = await readSessionCharts(id)
    if (!data) return jsonResponse({ error: 'not_found', message: '档案不存在' }, 404)
    const pool = []
    if (Array.isArray(data.charts)) pool.push(...data.charts)
    for (const list of Object.values(data.chartVersions || {})) {
      if (Array.isArray(list)) pool.push(...list)
    }
    const wantVersion = Number(url.searchParams.get('v') || '')
    const chart = pool.find(item => item && item.id === chartId
      && (!Number.isFinite(wantVersion) || Number(item.version) === wantVersion))
    if (!chart) return jsonResponse({ error: 'chart_not_found', message: '图表不存在或已更新' }, 404)

    const widthParam = Number(url.searchParams.get('w'))
    const width = Math.min(2400, Math.max(360, Number.isFinite(widthParam) && widthParam > 0 ? widthParam : 880))
    const heightParam = Number(url.searchParams.get('h'))
    const height = Number.isFinite(heightParam) && heightParam > 0
      ? Math.min(1600, Math.max(200, heightParam))
      : undefined
    let svg = renderChartSvg(chart, { width, height })
    const theme = String(url.searchParams.get('theme') || '').trim().toLowerCase()
    if (SVG_EXPORT_THEMES[theme]) svg = resolveSvgColors(svg, SVG_EXPORT_THEMES[theme])
    return new Response(svg, {
      status: 200,
      headers: { 'content-type': 'image/svg+xml; charset=utf-8', 'cache-control': 'no-store' },
    })
  } catch (error) {
    if (error instanceof Error && error.message === 'invalid_session_id') {
      return jsonResponse({ error: 'invalid_id', message: '档案 id 不合法' }, 400)
    }
    return jsonResponse({ error: 'chart_failed', message: error instanceof Error ? error.message : String(error) }, 500)
  }
}

/** 导出时用的两套写死色板，与界面深浅色的观感对齐（页面里那份走 CSS 变量） */
const SVG_EXPORT_THEMES = {
  light: { text: '#1c1c1e', muted: '#6b6b70', grid: '#d5d5d9', axis: '#9a9aa0', bg: '#ffffff' },
  dark: { text: '#f0f0f3', muted: '#c6c6cd', grid: '#3a3a41', axis: '#b9b9c1', bg: '#1b1b1f' },
}

async function handleListSessions() {
  try {
    const items = await listSessions()
    return jsonResponse({ ok: true, sessions: items, libraryRoot: libraryRoot() })
  } catch (error) {
    return jsonResponse({ error: 'list_failed', message: error instanceof Error ? error.message : String(error) }, 500)
  }
}

async function handleDeleteSession(request) {
  try {
    const url = new URL(request.url, 'http://localhost')
    const id = (url.searchParams.get('id') || '').trim()
    if (!id) return jsonResponse({ error: 'missing_id', message: '缺少档案 id' }, 400)
    const removed = await deleteSession(id)
    if (!removed) return jsonResponse({ error: 'not_found', message: '档案不存在或已被删除' }, 404)
    return jsonResponse({ ok: true, id })
  } catch (error) {
    if (error instanceof Error && error.message === 'invalid_session_id') {
      return jsonResponse({ error: 'invalid_id', message: '档案 id 不合法' }, 400)
    }
    return jsonResponse({ error: 'delete_failed', message: error instanceof Error ? error.message : String(error) }, 500)
  }
}

/**
 * 导出档案：把原始数据 + 结果 + 执行轨迹打成一个 zip 回给前端。
 * 前端会把当前已渲染的图表 PNG（dataURL）一并传上来——宿主侧没有渲染器，
 * 图只能由界面提供；传不上来时导出依旧成功，只是包内没有 `图表/`。
 */
async function handleExportSession(request) {
  try {
    const body = await request.json().catch(() => null)
    if (!body || typeof body !== 'object') return jsonResponse({ error: 'invalid_json', message: '请求体必须是 JSON' }, 400)
    const id = typeof body.id === 'string' ? body.id.trim() : ''
    if (!id) return jsonResponse({ error: 'missing_id', message: '缺少档案 id' }, 400)
    const session = await loadSession(id)
    if (!session) return jsonResponse({ error: 'not_found', message: '档案不存在' }, 404)

    const rawImages = Array.isArray(body.chartImages) ? body.chartImages : []
    const options = body.options && typeof body.options === 'object' ? body.options : {}
    const wantsImages = options.chartImages === true && rawImages.length > 0
    // 单张 12 MB、合计 60 MB：够放下 2 倍像素密度的矢量转位图，又不至于把内存撑爆
    const MAX_IMAGE_BYTES = 12 * 1024 * 1024
    const MAX_IMAGES_BYTES = 60 * 1024 * 1024
    let imageBytes = 0
    const notes = []
    const chartImages = []
    if (wantsImages) {
      for (const item of rawImages.slice(0, 12)) {
        const dataUrl = String(item?.dataUrl || '')
        const comma = dataUrl.indexOf(',')
        if (comma < 0) continue
        const size = Math.floor((dataUrl.length - comma - 1) * 3 / 4)
        if (size > MAX_IMAGE_BYTES) { notes.push('图表「' + String(item?.title || item?.id || '') + '」图片过大，已略过'); continue }
        if (imageBytes + size > MAX_IMAGES_BYTES) { notes.push('图表图片总量超过 60 MB，其余已略过'); break }
        imageBytes += size
        chartImages.push({ id: item?.id || null, title: item?.title || '', dataUrl })
      }
    }

    const traces = await loadTraces(id)
    const bundle = buildBundle(session, {
      options: { ...options, chartImages: wantsImages && chartImages.length > 0 },
      chartImages,
      traces,
    })
    // 诊断材料被截断或有文件没写进去，也要在响应里回告，不能悄悄少东西
    for (const item of bundle.diagnostics?.truncated || []) {
      notes.push('诊断材料「' + item.path + '」' + (item.reason || '未能完整导出'))
    }
    // 前端给的图若不是真 PNG（例如只拿到 SVG），打包时会跳过，这里必须把话说清楚
    for (const skipped of bundle.skippedImages || []) notes.push('图表「' + skipped + '」未随包导出')
    return new Response(bundle.bytes, {
      status: 200,
      headers: {
        'content-type': 'application/zip',
        'content-disposition': 'attachment; filename="' + bundle.asciiName + '"; filename*=UTF-8\'\'' + encodeURIComponent(bundle.fileName),
        'cache-control': 'no-store',
        'x-export-entries': String(bundle.entries.length),
        'x-export-images': String(bundle.images.length),
        'x-export-bytes': String(bundle.bytes.length),
        ...(notes.length ? { 'x-export-notes': encodeURIComponent(notes.join('；')) } : {}),
      },
    })
  } catch (error) {
    if (error instanceof Error && error.message === 'invalid_session_id') {
      return jsonResponse({ error: 'invalid_id', message: '档案 id 不合法' }, 400)
    }
    return jsonResponse({ error: 'export_failed', message: error instanceof Error ? error.message : String(error) }, 500)
  }
}

/** 查询分析任务：界面切走再回来时靠它决定「接着等」还是「直接领结果」。 */
async function handleJobStatus(request) {
  const url = new URL(request.url)
  const id = (url.searchParams.get('id') || '').trim()
  if (!id) return jsonResponse({ error: 'missing_id', message: '缺少档案 id' }, 400)
  const job = jobSnapshot(id)
  if (!job) return jsonResponse({ ok: true, id, known: false, running: false, phase: 'unknown' })
  return jsonResponse({ ok: true, id, known: true, ...job })
}

/** 停止分析：abort 掉任务自己的 controller，已经跑出来的部分留在任务表里。 */
async function handleStopJob(request) {
  try {
    const body = await request.json().catch(() => null)
    if (!body || typeof body !== 'object') return jsonResponse({ error: 'invalid_json', message: '请求体必须是 JSON' }, 400)
    const id = typeof body.id === 'string' ? body.id.trim() : ''
    if (!id) return jsonResponse({ error: 'missing_id', message: '缺少档案 id' }, 400)
    const controller = activeStops.get(id)
    const job = getJob(id)
    if (!controller || !job?.running) {
      return jsonResponse({ ok: true, id, stopped: false, running: Boolean(job?.running), phase: job?.phase || 'idle' })
    }
    controller.abort()
    setJob(id, { phase: 'stopping' })
    return jsonResponse({ ok: true, id, stopped: true, running: false, phase: 'stopping' })
  } catch (error) {
    return jsonResponse({ error: 'stop_failed', message: error instanceof Error ? error.message : String(error) }, 500)
  }
}

async function handleRenameSession(request) {
  try {
    const body = await request.json().catch(() => null)
    if (!body || typeof body !== 'object') return jsonResponse({ error: 'invalid_json', message: '请求体必须是 JSON' }, 400)
    const id = typeof body.id === 'string' ? body.id.trim() : ''
    const title = typeof body.title === 'string' ? body.title : ''
    if (!id) return jsonResponse({ error: 'missing_id', message: '缺少档案 id' }, 400)
    if (!title.trim()) return jsonResponse({ error: 'empty_title', message: '档案名称不能为空' }, 400)
    const meta = await renameSession(id, title)
    if (!meta) return jsonResponse({ error: 'not_found', message: '档案不存在' }, 404)
    return jsonResponse({ ok: true, id, title: meta.title, updatedAt: meta.updatedAt })
  } catch (error) {
    if (error instanceof Error && error.message === 'invalid_session_id') {
      return jsonResponse({ error: 'invalid_id', message: '档案 id 不合法' }, 400)
    }
    return jsonResponse({ error: 'rename_failed', message: error instanceof Error ? error.message : String(error) }, 500)
  }
}

