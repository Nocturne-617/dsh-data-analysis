import React from 'react'
import { ChartView, exportPng, exportSvg, hasChartData, chartPngDataUrl, readTheme } from './chart.js'
import { Markdown } from './markdown.js'

const { useCallback, useEffect, useMemo, useRef, useState } = React;
const h = React.createElement;

const PANEL_ID = 'data-analysis';
const NS = 'dataAnalysis';
const PREVIEW_ROUTE = 'api/data-analysis/preview';
const ANALYZE_ROUTE = 'api/data-analysis/analyze';
const CHAT_ROUTE = 'api/data-analysis/chat';
const SESSION_ROUTE = 'api/data-analysis/session';
const SESSIONS_ROUTE = 'api/data-analysis/sessions';
const RENAME_ROUTE = 'api/data-analysis/session/rename';
const EXPORT_ROUTE = 'api/data-analysis/session/export';
const JOB_ROUTE = 'api/data-analysis/session/job';
const STOP_ROUTE = 'api/data-analysis/session/stop';
const LAST_SESSION_KEY = 'dsh-data-analysis:last-session';
// 正在跑的分析：切到别的对话、面板卸载之后，靠它把任务接回来
const ACTIVE_JOB_KEY = 'dsh-data-analysis:active-job';

function newRunId() {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  } catch { /* ignore */ }
  return 'job-' + Date.now() + '-' + Math.random().toString(16).slice(2, 10);
}

// 步骤在界面上用 ①②③… 编号。模型和档案里用的是 p1/p2 这类内部 id，
// 读者看不到 id，所以凡是展示给人看的地方都换成这个序号，两者才能对上。
const STEP_NUMERALS = ['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧', '⑨', '⑩', '⑪', '⑫', '⑬', '⑭', '⑮', '⑯', '⑰', '⑱', '⑲', '⑳'];
function stepNumeral(index) {
  return STEP_NUMERALS[index] || '(' + (index + 1) + ')';
}
// Keep in sync with TEXT_ENCODINGS in compute.js so the picker is complete before
// the first preview round-trip.
const ALL_ENCODINGS = ['UTF-8', 'GB18030', 'GBK', 'GB2312', 'Big5', 'UTF-16LE', 'UTF-16BE', 'ISO-8859-1', 'windows-1252'];
// 拖入文件时的可接受扩展名，与 file input 的 accept 一致
const DROP_ACCEPT = ['.csv', '.tsv', '.txt', '.xlsx', '.xls', '.xlsm'];
// 与 index.js 的 MAX_FILE_BYTES 一致：前端先挡一次，省得把几十 MB 转成 base64 再被宿主拒
const MAX_FILE_BYTES = 32 * 1024 * 1024;
const MAX_FILE_MB = MAX_FILE_BYTES / 1048576;

const zh = {
  panel: '数据分析',
  chooseFile: '选择数据文件',
  chooseModel: '选择模型',
  refreshModels: '刷新模型',
  encoding: '文本编码',
  delimiter: '分隔符',
  delimiterAuto: '自动识别',
  delimiterComma: '逗号',
  delimiterTab: '制表符',
  delimiterSemi: '分号',
  delimiterPipe: '竖线',
  columnTypes: '列类型',
  typeAuto: '自动',
  typeNumeric: '数值',
  typeCategorical: '类别',
  typeDate: '日期',
  typeHint: '自动判定可能出错（例如混了「未测」的数值列），可手动指定后再分析',
  unexecuted: '未执行计算',
  evidenceTitle: '本轮计算',
  customBadge: '自定义计算',
  customStepHint: '这一步的部分结果由自定义脚本算出，和常规统计分列显示',
  customScriptTitle: '自定义脚本',
  customScriptHint: '点开可看这段脚本做了什么，脚本原文也是复核依据',
  customRows: '{used} / {total} 行',
  customChecks: '交叉复核',
  customChecked: '已核对 {n}/{m}',
  customMismatch: '与标准算法不一致',
  customNotes: '脚本附注',
  customNoSeries: '这段脚本没有输出序列',
  sheet: '工作表',
  repreview: '重新预览',
  confirmAnalyze: '确认并开始分析',
  analyzing: '正在分析…',
  stopAnalyze: '停止分析',
  resumeAnalyze: '继续分析',
  statusStopping: '正在停止…',
  statusStopped: '已停止，可点「继续分析」重新开始',
  loadingModels: '正在加载模型列表…',
  noModels: '当前没有可用模型。请先在设置中配置模型服务商。',
  modelLoadError: '加载模型列表失败',
  noFile: '未选择文件',
  dropHint: '松开鼠标，载入这份数据',
  dropSub: '也支持 .csv / .tsv / .txt / .xlsx / .xls / .xlsm',
  dropBusy: '分析还在进行，先停止或等它结束再换文件',
  dropBadType: '不支持的文件类型：{ext}，请用 .csv / .tsv / .txt / .xlsx / .xls / .xlsm',
  dropUnknownType: '未知扩展名',
  dropTooBig: '文件过大（{size} MB），上限 {max} MB',
  dropMultiple: '一次只能分析一份数据，已载入 {n} 个文件中的第一个',
  noModel: '未选择模型',
  statusNeed: '请选择数据文件与模型，并确认预览无误',
  statusPreview: '请确认编码与预览，然后开始分析',
  statusReady: '可以开始分析',
  statusDone: '分析完成',
  statusError: '出错',
  previewTitle: '数据预览',
  metaTitle: '文件信息',
  stepsTitle: '研究过程（可追溯）',
  stepMethod: '方法',
  stepRationale: '理由',
  stepResult: '结果',
  stepNoHint: '步骤编号：结论里的「依据」按这个编号对应',
  basedOnLabel: '依据',
  chartRef: '图表',
  chartsTitle: '图表',
  conclusionsTitle: '研究结论',
  chatTitle: '临时对话',
  chatPlaceholder: '提出研究问题，或指定修改图表…',
  sendChat: '发送',
  clearChat: '清空对话',
  chatting: '正在回答…',
  version: '版本',
  rows: '行',
  cols: '列',
  empty: '请先加载 CSV / Excel 数据文件',
  pickTypes: '支持 .csv / .tsv / .xlsx / .xls',
  autoDetect: '自动识别',
  questionHint: '可选：写下本次想研究的问题（留空则做探索性分析）',
  questionPlaceholder: '例如：比较各组产量差异，并查看温度与产量的关系',
  archive: '档案库',
  archiveTitle: '研究档案',
  archiveEmpty: '还没有保存的研究档案',
  archiveLoading: '正在加载档案…',
  archiveRefresh: '刷新',
  archiveClose: '关闭',
  archiveOpen: '打开',
  archiveDelete: '删除',
  archiveConfirmDelete: '确认删除',
  archiveCancel: '取消',
  archiveRename: '重命名',
  archiveSave: '保存',
  archiveOpened: '已打开档案',
  archiveDeleted: '档案已删除',
  archiveRenamed: '档案已重命名',
  archiveCurrent: '当前',
  archiveConfirmHint: '删除后不可恢复，确认删除？',
  archiveNoSource: '缺少原始数据',
  archiveQuestion: '问题',
  archiveReanalyze: '重新分析',
  reanalyzeHint: '当前是已打开的档案：可直接追问或重新分析，无需再次选文件',
  thinking: '思考',
  thinkingLevel: '思考档位',
  thinkingHint: '关掉后模型直接作答，响应更快；档位越高思考越久，通常也更稳。不选则用该模型自己的默认档位',
  noChartData: '这张图没有可绘制的数据',
  exportPng: '导出 PNG',
  exportSvg: '导出 SVG',
  export: '导出',
  exportTitle: '导出这份档案',
  exportIntro: '打包成 zip：原始数据、结果与每一次真实计算都在里面，拿到的人可以自行核对与复算。',
  exportRaw: '原始数据文件',
  exportReport: '分析报告（report.md）',
  exportQueries: '计算明细（每次真实查询与结果）',
  exportScripts: '自定义计算的脚本原文（便于复核）',
  exportDiagnostics: '优化诊断材料（提示词、模型原始输出、时间线，供排查问题）',
  exportDiagnosticsHint: '「优化诊断」是单独一个文件夹，专门放排查用的运行记录：读结论、看图表都不用打开它；只想拿结果时可以取消勾选',
  exportColumns: '列说明（可直接用表格软件打开）',
  exportChartImages: '图表 PNG（按当前视图渲染）',
  exportChartImagesHint: '未渲染过的图表不会有图片，图表规格与数值仍记录在报告里',
  exportAlways: '无论怎么勾选，包里都带 meta.json、analysis.json 与包内说明，保证拿到的人能看懂、能核对',
  exportRun: '开始导出',
  exportBusy: '正在打包…',
  exportReady: '导出完成',
  exportFailed: '导出失败',
  exportNote: '档案库里直接导出时不带图表图片（图表只在界面上渲染过才有图）',
  zoomHint: '滚轮缩放，拖动平移，工具箱可还原视图',
};

const en = { ...zh, panel: 'Data analysis', basedOnLabel: 'Based on', chartRef: 'Chart', stepNoHint: 'Step number: the "Based on" line of each conclusion refers to it' };

function tr(dict, key, vars) {
  let s = dict[key] ?? zh[key] ?? key;
  if (vars) for (const [k, v] of Object.entries(vars)) s = s.replace('{' + k + '}', String(v));
  return s;
}

// 思考档位：宿主模型目录把可选项放在 model.reasoning.efforts，
// 'off' 这个 id 表示关闭思考，其余是档位（low/medium/high…名字由宿主给）。
const modelEfforts = (m) => (m && Array.isArray(m.efforts) ? m.efforts : []);
const offEffort = (m) => modelEfforts(m).find(e => e.id === 'off') || null;
const levelEfforts = (m) => modelEfforts(m).filter(e => e.id !== 'off');
// 界面显示用：用户选过就用选的，否则落回模型默认，再不行取最高档
const resolvedEffort = (m, chosen) => {
  const efforts = modelEfforts(m);
  if (!efforts.length) return '';
  if (chosen && efforts.some(e => e.id === chosen)) return chosen;
  if (m.defaultEffort && efforts.some(e => e.id === m.defaultEffort)) return m.defaultEffort;
  const levels = levelEfforts(m);
  return levels.length ? levels[levels.length - 1].id : efforts[0].id;
};

function PanelIcon({ size }) {
  const s = size || 20;
  return h('svg', { width: s, height: s, viewBox: '0 0 36 36', 'aria-hidden': true, style: { display: 'block' } },
    h('rect', { x: 5, y: 6, width: 26, height: 24, rx: 3, fill: '#1F6B5C' }),
    h('path', { d: 'M10 24V16.5M15.5 24V12M21 24V15M26.5 24V10.5', stroke: '#E8F6F2', strokeWidth: 2.2, strokeLinecap: 'round' }),
  );
}

// 面板样式抽成常量：一是 useStyles 只负责注入，二是导出弹窗的视觉核对脚本能直接复用同一份 CSS
export const PANEL_CSS = [
      '.da-root{display:flex;flex-direction:column;height:100%;min-height:0;background:var(--dsw-alias-bg-base);position:relative}',
      // 拖入文件时的投放区：铺满面板但 pointer-events 关掉，否则它会吃掉 dragover/drop 事件导致闪烁
      '.da-drop{position:absolute;inset:0;z-index:30;pointer-events:none;display:flex;align-items:center;justify-content:center;background:rgba(31,107,92,.10);border:2px dashed #1F6B5C;border-radius:12px;margin:6px}',
      '.da-drop-inner{background:var(--dsw-alias-bg-layer-2);border:1px solid #1F6B5C;border-radius:12px;padding:16px 24px;text-align:center;box-shadow:0 10px 30px rgba(0,0,0,.22);max-width:80%}',
      '.da-drop-title{font-size:14px;font-weight:600;color:var(--dsw-alias-label-primary);margin-bottom:4px}',
      '.da-drop-sub{font-size:12px;color:var(--dsw-alias-label-secondary)}',
      '.da-toolbar{display:flex;flex-wrap:wrap;gap:8px;align-items:center;padding:12px 16px;border-bottom:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1)}',
      '.da-group{display:flex;flex-wrap:wrap;gap:8px;align-items:center}',
      '.da-btn,.da-select,.da-input,.da-textarea{font:inherit;font-size:13px;border-radius:8px;border:1px solid var(--dsw-alias-border-l3);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);padding:6px 12px}',
      '.da-btn{cursor:pointer}',
      '.da-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}',
      '.da-btn:disabled,.da-select:disabled,.da-input:disabled,.da-textarea:disabled{opacity:.55;cursor:not-allowed}',
      // Brand variables resolve to a light colour in dark themes, which made white
      // label text disappear on the primary button. Pin the accent instead.
      '.da-btn-primary{background:#1F6B5C;color:#fff;border-color:transparent}',
      '.da-btn-primary:hover:not(:disabled){background:#25796A}',
      '.da-btn-primary:disabled{color:#fff}',
      '.da-btn-danger{background:#B94A48;color:#fff;border-color:transparent}',
      '.da-btn-danger:hover:not(:disabled){background:#C75B59}',
      // 思考开关：圆点亮=开着，整体用品牌色描边，避免和普通按钮混成一片
      '.da-toggle{font:inherit;font-size:13px;border-radius:999px;border:1px solid var(--dsw-alias-border-l3);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);padding:5px 12px;cursor:pointer;display:inline-flex;align-items:center;gap:6px}',
      '.da-toggle:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}',
      '.da-toggle[aria-pressed=true]{background:rgba(31,107,92,.12);border-color:#1F6B5C;color:#1F6B5C;font-weight:600}',
      '.da-toggle::before{content:"";width:8px;height:8px;border-radius:50%;background:currentColor;opacity:.35}',
      '.da-toggle[aria-pressed=true]::before{opacity:1}',
      '.da-toggle:disabled{opacity:.55;cursor:not-allowed}',
      '.da-select[data-effort-select]{min-width:96px}',
      '.da-input::placeholder,.da-textarea::placeholder{color:var(--dsw-alias-label-secondary,#8f8f8f);opacity:1}',
      '.da-select option{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}',
      '.da-select{min-width:160px;max-width:300px}',
      '.da-status{font-size:12px;color:var(--dsw-alias-label-secondary)}',
      '.da-status[data-tone=error]{color:var(--dsw-alias-state-error-primary)}',
      '.da-status[data-tone=success]{color:var(--dsw-alias-state-success-primary)}',
      '.da-status[data-tone=warn]{color:var(--dsw-alias-state-warn-primary)}',
      '.da-main{display:grid;grid-template-columns:1.2fr 0.9fr;gap:0;flex:1;min-height:0}',
      '.da-left,.da-right{display:flex;flex-direction:column;min-height:0;min-width:0;overflow:auto}',
      '.da-left{border-right:1px solid var(--dsw-alias-border-l2)}',
      '.da-section{border-bottom:1px solid var(--dsw-alias-border-l3)}',
      '.da-h{padding:10px 14px;font-size:12px;font-weight:600;color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-1);display:flex;justify-content:space-between;align-items:center;gap:8px}',
      '.da-b{padding:12px 14px}',
      '.da-meta{display:flex;flex-wrap:wrap;gap:8px 16px;font-size:12px;color:var(--dsw-alias-label-secondary);margin-bottom:8px}',
      '.da-meta b{color:var(--dsw-alias-label-primary);font-weight:600}',
      '.da-table-wrap{overflow:auto;max-height:260px;border:1px solid var(--dsw-alias-border-l3);border-radius:8px}',
      '.da-table{border-collapse:collapse;width:100%;font-size:12px}',
      '.da-table th,.da-table td{border-bottom:1px solid var(--dsw-alias-border-l4);padding:6px 8px;text-align:left;white-space:nowrap}',
      '.da-table th{position:sticky;top:0;background:var(--dsw-alias-bg-layer-2);z-index:1}',
      '.da-step{border:1px solid var(--dsw-alias-border-l3);border-radius:8px;padding:10px;margin-bottom:8px;background:var(--dsw-alias-bg-base)}',
      '.da-step-title{font-size:13px;font-weight:600;margin-bottom:4px;display:flex;align-items:baseline;gap:6px;flex-wrap:wrap}',
      '.da-step-no{flex-shrink:0;font-size:12px;font-weight:600;color:#1F6B5C}',
      '.da-refs{display:flex;flex-wrap:wrap;gap:4px 6px;align-items:baseline;margin-top:6px;font-size:12px}',
      '.da-refs-label{color:var(--dsw-alias-label-secondary)}',
      '.da-ref-chip{border:1px solid var(--dsw-alias-border-l3);border-radius:999px;padding:1px 8px;color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-base)}',
      '.da-step-field{margin-top:6px}',
      '.da-step-label{font-size:11px;letter-spacing:.04em;color:var(--dsw-alias-label-tertiary,rgba(128,128,136,1));margin-bottom:2px}',
      // markdown 渲染（研究过程 / 结论 / 对话气泡共用）
      '.da-md{font-size:12.5px;line-height:1.62;color:var(--dsw-alias-label-primary);word-break:break-word}',
      '.da-md-inline{font-size:inherit;line-height:inherit}',
      '.da-md .da-md-p{margin:0 0 6px}',
      '.da-md .da-md-p:last-child{margin-bottom:0}',
      '.da-md .da-md-h{font-size:13px;font-weight:600;margin:10px 0 5px}',
      '.da-md .da-md-h:first-child{margin-top:0}',
      '.da-md .da-md-list{margin:0 0 6px;padding-left:18px}',
      '.da-md .da-md-list:last-child{margin-bottom:0}',
      '.da-md .da-md-list li{margin:2px 0}',
      '.da-md .da-md-code{font-family:"Cascadia Mono",Consolas,monospace;font-size:11.5px;background:var(--dsw-alias-bg-layer-2);border-radius:4px;padding:1px 4px}',
      '.da-md .da-md-pre{margin:0 0 6px;padding:8px 10px;overflow:auto;background:var(--dsw-alias-bg-layer-2);border-radius:6px}',
      '.da-md .da-md-pre code{font-family:"Cascadia Mono",Consolas,monospace;font-size:11.5px;white-space:pre}',
      '.da-md .da-md-tablewrap{overflow:auto;margin:0 0 8px;border:1px solid var(--dsw-alias-border-l3);border-radius:6px}',
      '.da-md .da-md-table{border-collapse:collapse;width:100%;font-size:12px}',
      '.da-md .da-md-table th,.da-md .da-md-table td{border-bottom:1px solid var(--dsw-alias-border-l4);padding:5px 8px;text-align:left;vertical-align:top}',
      '.da-md .da-md-table th{background:var(--dsw-alias-bg-layer-2);font-weight:600;white-space:nowrap}',
      '.da-md .da-md-table tr:last-child td{border-bottom:none}',
      '.da-md .da-md-quote{margin:0 0 6px;padding-left:9px;border-left:3px solid var(--dsw-alias-border-l3);color:var(--dsw-alias-label-secondary)}',
      '.da-md .da-md-hr{border:none;border-top:1px solid var(--dsw-alias-border-l3);margin:9px 0}',
      '.da-md a{color:var(--dsw-alias-state-success-primary,#1F6B5C)}',
      '.da-step-meta{font-size:12px;color:var(--dsw-alias-label-secondary);white-space:pre-wrap;word-break:break-word}',
      '.da-chart{border:1px solid var(--dsw-alias-border-l3);border-radius:8px;padding:10px;margin-bottom:12px;background:var(--dsw-alias-bg-base)}',
      '.da-chart-head .da-btn{font-size:12px;padding:3px 8px}',
      '.da-chart-head{display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:space-between;margin-bottom:8px}',
      '.da-chart svg{display:block;max-width:100%}',
      '.da-conclusion{border-left:3px solid #1F6B5C;padding:8px 10px;margin-bottom:8px;background:var(--dsw-alias-bg-layer-1);font-size:13px;line-height:1.55}',
      '.da-chat-log{display:flex;flex-direction:column;gap:8px;max-height:280px;overflow:auto}',
      '.da-bubble{padding:8px 10px;border-radius:8px;font-size:13px;line-height:1.55;white-space:pre-wrap;word-break:break-word}',
        '.da-bubble[data-role=user]{background:var(--dsw-alias-bg-layer-2)}',
        '.da-bubble[data-role=assistant]{background:var(--dsw-alias-interactive-bg-active,var(--dsw-alias-bg-layer-2))}',
        '.da-trace{margin-top:8px;padding-top:6px;border-top:1px dashed var(--dsw-alias-border-l3);font-size:11px;line-height:1.6;color:var(--dsw-alias-label-secondary);white-space:normal}',
      '.da-compose{display:flex;flex-direction:column;gap:6px;padding-top:8px}',
      '.da-textarea{width:100%;min-height:64px;resize:vertical;box-sizing:border-box}',
      '.da-input{box-sizing:border-box}',
      '.da-hidden{position:absolute;width:1px;height:1px;opacity:0;pointer-events:none}',
      '.da-file{font-size:12px;color:var(--dsw-alias-label-secondary)}',
      '.da-warn{color:var(--dsw-alias-state-warn-primary);font-size:12px}',
      '.da-fallback{margin:12px 14px 0;padding:10px 12px;border:1px solid var(--dsw-alias-state-warn-primary,#c47a2c);border-left-width:4px;border-radius:8px;background:rgba(196,122,44,.10);color:var(--dsw-alias-label-primary);font-size:13px;line-height:1.55}',
      '.da-empty{padding:24px;text-align:center;color:var(--dsw-alias-label-secondary);font-size:13px}',
      '.da-modal{position:fixed;inset:0;background:rgba(0,0,0,.42);display:flex;align-items:center;justify-content:center;z-index:60;padding:24px}',
      '.da-modal-card{width:min(720px,100%);max-height:80vh;display:flex;flex-direction:column;background:var(--dsw-alias-bg-base);border:1px solid var(--dsw-alias-border-l2);border-radius:12px;overflow:hidden;box-shadow:0 18px 48px rgba(0,0,0,.28)}',
      '.da-modal-head{display:flex;justify-content:space-between;align-items:center;gap:8px;padding:12px 16px;border-bottom:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1)}',
      '.da-modal-body{padding:12px 16px;overflow:auto;display:flex;flex-direction:column;gap:10px}',
      '.da-archive-row{display:flex;gap:12px;justify-content:space-between;align-items:flex-start;border:1px solid var(--dsw-alias-border-l3);border-radius:8px;padding:10px 12px;background:var(--dsw-alias-bg-layer-1)}',
      '.da-archive-main{min-width:0;flex:1}',
      '.da-archive-title{font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary);display:flex;align-items:center;gap:6px;word-break:break-all}',
      '.da-archive-meta{font-size:12px;color:var(--dsw-alias-label-secondary);margin-top:3px;word-break:break-word}',
      '.da-archive-actions{display:flex;flex-wrap:wrap;gap:6px;justify-content:flex-end;align-items:center;flex-shrink:0;max-width:60%}',
      '.da-archive-rename{display:flex;gap:6px;width:100%;align-items:center}',
      '.da-archive-rename .da-input{flex:1;min-width:0}',
      '.da-export-options{display:flex;flex-direction:column;gap:6px;padding:8px 10px;border:1px solid var(--dsw-alias-border-l3);border-radius:8px;background:var(--dsw-alias-bg-layer-1)}',
      '.da-export-option{display:flex;align-items:center;gap:8px;font-size:13px;color:var(--dsw-alias-label-primary);cursor:pointer}',
      '.da-badge{font-size:11px;padding:1px 6px;border-radius:999px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);font-weight:500;flex-shrink:0}',
      '.da-badge-warn{background:rgba(196,122,44,.16);color:var(--dsw-alias-state-warn-primary,#c47a2c)}',
      // 自定义计算与常规统计在视觉上要一眼分得开：统一用紫色实边，不跟常规结果混在一起
      '.da-badge-custom{background:rgba(112,86,196,.14);color:#6a53c4;border:1px solid rgba(112,86,196,.42)}',
      '.da-custom{margin-top:8px;border:1px solid rgba(112,86,196,.34);border-left-width:3px;border-radius:8px;background:rgba(112,86,196,.05);padding:8px 10px}',
      '.da-custom-head{display:flex;flex-wrap:wrap;align-items:center;gap:6px;font-size:12px;color:var(--dsw-alias-label-primary);font-weight:600}',
      '.da-custom-purpose{font-weight:500;color:var(--dsw-alias-label-primary);word-break:break-word}',
      '.da-custom-meta{font-size:11px;color:var(--dsw-alias-label-secondary);margin-top:3px}',
      '.da-custom-rows{display:flex;flex-wrap:wrap;gap:4px;margin-top:6px}',
      '.da-custom-chip{font-size:11px;padding:1px 6px;border-radius:6px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary)}',
      '.da-custom-chip-ok{background:rgba(56,140,96,.14);color:#2f7d55}',
      '.da-custom-chip-bad{background:rgba(198,63,63,.14);color:#c0392b}',
      '.da-custom-code{margin:6px 0 0}',
      '.da-custom-code summary{font-size:11px;color:var(--dsw-alias-label-secondary);cursor:pointer;user-select:none}',
      '.da-custom-pre{margin:6px 0 0;padding:8px 10px;border-radius:6px;background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l3);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px;line-height:1.55;color:var(--dsw-alias-label-primary);white-space:pre;overflow:auto;max-height:260px}',
      '.da-types{padding:8px 14px 4px;display:flex;flex-direction:column;gap:6px}',
      '.da-types-head{font-size:12px;color:var(--dsw-alias-label-secondary);display:flex;flex-wrap:wrap;gap:6px;align-items:baseline}',
      '.da-types-list{display:flex;flex-wrap:wrap;gap:6px}',
      '.da-type-chip{display:flex;align-items:center;gap:4px;font-size:12px;border:1px solid var(--dsw-alias-border-l3);border-radius:8px;padding:2px 6px;background:var(--dsw-alias-bg-layer-1);max-width:100%}',
      '.da-type-name{max-width:130px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-primary)}',
      '.da-type-select{font:inherit;font-size:11px;border:none;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;max-width:150px}',
      '.da-chart-warn{font-size:12px;color:var(--dsw-alias-state-warn-primary,#c47a2c);margin-top:4px;line-height:1.5}',
      '.da-svg-box{width:100%;line-height:0;margin:2px 0 4px}',
      '.da-svg-box svg.da-svg{display:block;width:100%;height:auto;max-width:100%}',
      '.da-trace-head{font-weight:600;margin-bottom:2px}',
      '@media (max-width:1100px){.da-main{grid-template-columns:1fr}}',
].join('');

function useStyles() {
  useEffect(() => {
    const id = 'dsh-data-analysis-style';
    if (document.getElementById(id)) return undefined;
    const style = document.createElement('style');
    style.id = id;
    style.textContent = PANEL_CSS;
    document.head.appendChild(style);
    return () => { style.remove(); };
  }, []);
}

function fmtNum(v, d) {
  if (v === null || v === undefined || !Number.isFinite(Number(v))) return '—';
  const n = Number(v);
  return Number.isInteger(n) ? String(n) : String(Number(n.toFixed(d === undefined ? 3 : d)));
}

function describeComputed(chart) {
  const c = chart.computed || {};
  const parts = [];
  if (c.source === 'custom') {
    parts.push('数据来自自定义计算');
    if (c.points) parts.push(c.points + ' 个点');
    if (c.seriesCount > 1) parts.push(c.seriesCount + ' 条序列');
    if (c.seriesName) parts.push('序列「' + c.seriesName + '」');
    if (c.fromIndex !== null && c.fromIndex !== undefined) parts.push('计算序号 ' + (c.fromIndex + 1));
    return parts.join(' · ');
  }
  if (chart.type === 'hist') {
    const st = c.stats || {};
    parts.push('n = ' + fmtNum(c.n));
    if (st.mean !== undefined) parts.push('均值 ' + fmtNum(st.mean));
    if (st.std !== undefined) parts.push('标准差 ' + fmtNum(st.std));
    if (st.min !== undefined) parts.push('范围 ' + fmtNum(st.min) + '–' + fmtNum(st.max));
    if (c.binWidth) parts.push('组距 ' + fmtNum(c.binWidth));
  } else if (chart.type === 'scatter') {
    parts.push('n = ' + fmtNum(c.n));
    if (c.pearson !== null && c.pearson !== undefined) parts.push('Pearson r = ' + fmtNum(c.pearson));
    if (c.plotted && c.n && c.plotted < c.n) parts.push('绘制 ' + c.plotted + ' 点（已抽样）');
    if (c.groupCount) parts.push('分组 ' + c.groupCount);
  } else if (chart.type === 'boxplot') {
    parts.push('n = ' + fmtNum(c.n));
    if (c.nGroups) parts.push('分组 ' + fmtNum(c.nGroups));
    if (c.outlierTotal !== undefined) parts.push('离群点 ' + fmtNum(c.outlierTotal));
    if (Array.isArray(c.medians) && c.medians.length) parts.push('中位数 ' + c.medians.slice(0, 6).join('；'));
  } else if (chart.type === 'errorbar') {
    parts.push('n = ' + fmtNum(c.n));
    if (c.err) parts.push('误差 ' + c.err);
    if (Array.isArray(c.values) && c.values.length) parts.push(c.values.slice(0, 6).join('；'));
  } else if (chart.type === 'heatmap') {
    parts.push('列数 ' + fmtNum(c.n) + '（' + (c.method || 'pearson') + '）');
    if (Array.isArray(c.strongest) && c.strongest.length) parts.push('最强 ' + c.strongest.join('；'));
  } else if (Array.isArray(chart.multi) && chart.multi.length) {
    parts.push('系列 ' + chart.multi.length);
    if (c.categories) parts.push('类目 ' + fmtNum(c.categories));
    if (c.agg) parts.push('聚合 ' + c.agg);
  } else if (c.nGroups !== undefined) {
    parts.push('分组数 ' + fmtNum(c.nGroups));
    if (c.truncated) parts.push('共 ' + fmtNum(c.totalGroups) + ' 组，已截断');
  }
  if (chart.series && chart.series.length && chart.type !== 'scatter' && chart.type !== 'hist'
    && chart.type !== 'boxplot' && chart.type !== 'heatmap' && !(chart.multi && chart.multi.length)) {
    parts.push(chart.series.map(pt => String(pt.x) + ': ' + fmtNum(pt.y)).slice(0, 12).join('；'));
  }
  return parts.join('，');
}

const TYPE_LABELS = { numeric: 'typeNumeric', categorical: 'typeCategorical', date: 'typeDate' };

function ColumnTypes({ columns, detected, overrides, disabled, onChange, t }) {
  if (!Array.isArray(columns) || !columns.length) return null;
  return h('div', { className: 'da-types' },
    h('div', { className: 'da-types-head' }, h('strong', null, t('columnTypes')), h('span', null, t('typeHint'))),
    h('div', { className: 'da-types-list' }, columns.map(name => {
      const auto = detected[name];
      return h('label', { key: name, className: 'da-type-chip', title: name },
        h('span', { className: 'da-type-name' }, name),
        h('select', {
          className: 'da-type-select',
          value: overrides[name] || '',
          disabled,
          onChange: (e) => onChange(name, e.target.value),
        },
          h('option', { value: '' }, t('typeAuto') + (auto ? '（' + t(TYPE_LABELS[auto] || auto) + '）' : '')),
          h('option', { value: 'numeric' }, t('typeNumeric')),
          h('option', { value: 'categorical' }, t('typeCategorical')),
          h('option', { value: 'date' }, t('typeDate')),
        ),
      );
    })),
  );
}

function bytesToBase64(bytes) {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(binary);
}

function formatTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const pad = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate())
    + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
}

function describeQuery(item) {
  const q = (item && item.query) || {};
  const result = (item && item.result) || null;
  const opName = q.op === 'groupStats' ? '分组统计'
    : q.op === 'corr' ? '相关分析'
    : q.op === 'filter' ? '子集概况'
    : q.op === 'test' ? ('检验 · ' + String(q.kind || ''))
    : q.op === 'rows' ? '原始行采样'
    : q.op === 'derive' ? ('派生列 · ' + String(q.fn || ''))
    : q.op === 'missingPattern' ? '缺失模式'
    : q.op === 'regression' ? 'OLS 回归'
    : q.op === 'logistic' ? 'Logistic 回归'
    : q.op === 'posthoc' ? ('事后比较 · ' + String(q.kind || 'tukey'))
    : String(q.op || '计算');
  const xList = Array.isArray(q.x) ? q.x : null;
  const target = q.by ? ('按 ' + q.by + ' 分组' + (q.value ? '，比较 ' + q.value : ''))
    : ((q.op === 'regression' || q.op === 'logistic') && q.y ? (q.y + ' ~ ' + (xList || [q.x]).join(' + '))
      : (q.x && q.y ? (q.x + ' × ' + q.y) : (q.value ? String(q.value) : '')));
  let detail = '';
  if (item && item.error) detail = '失败：' + item.error;
  else if (result) {
    if (q.op === 'groupStats') detail = (result.totalGroups || 0) + ' 组' + (result.truncated ? '（已截断）' : '');
    else if (q.op === 'corr') {
      detail = (result.method === 'spearman' ? 'Spearman' : 'Pearson') + ' r = ' + fmtNum(result.r);
      if (result.p !== null && result.p !== undefined) detail += '，p = ' + fmtNum(result.p, 4);
      detail += '，n = ' + result.n;
      if (result.partial) detail += '；偏相关 r = ' + fmtNum(result.partial.r, 4) + '（控制 ' + (result.partial.controls || []).join('、') + '）';
    } else if (q.op === 'filter') detail = result.rows + ' / ' + result.ofRows + ' 行';
    else if (q.op === 'rows') detail = (result.rows ? result.rows.length : 0) + ' / ' + result.ofRows + ' 行' + (result.sampled ? '（等距抽样）' : '');
    else if (q.op === 'derive') detail = result.name + '，n = ' + result.n + (result.skipped ? '，跳过 ' + result.skipped : '');
    else if (q.op === 'missingPattern') detail = '完整行 ' + result.completeRows + ' / ' + result.rows;
    else if (q.op === 'regression') {
      detail = 'R² = ' + fmtNum(result.r2, 3);
      if (result.adjR2 !== null && result.adjR2 !== undefined) detail += '，调整 R² = ' + fmtNum(result.adjR2, 3);
      if (result.fP !== null && result.fP !== undefined) detail += '，F p = ' + fmtNum(result.fP, 4);
      if (result.seType && result.seType !== 'classic') detail += '，' + String(result.seType).toUpperCase() + ' 稳健 SE';
      if (result.dummyCoded && result.dummyCoded.length) detail += '，哑变量 ' + result.dummyCoded.map(d => d.column).join('、');
      detail += '，n = ' + result.n;
    } else if (q.op === 'logistic') {
      if (result.mcfaddenR2 !== null && result.mcfaddenR2 !== undefined) detail = 'McFadden R² = ' + fmtNum(result.mcfaddenR2, 3);
      if (result.auc !== null && result.auc !== undefined) detail += (detail ? '，' : '') + 'AUC = ' + fmtNum(result.auc, 3);
      if (result.lrP !== null && result.lrP !== undefined) detail += '，LR p = ' + fmtNum(result.lrP, 4);
      detail += '，命中率 ' + fmtNum(result.accuracy, 3) + '，n = ' + result.n;
      if (result.converged === false) detail += '（未收敛）';
    } else if (q.op === 'posthoc') {
      detail = (result.k || 0) + ' 组 / ' + (result.familySize || 0) + ' 对，显著 ' + (result.significantPairs || 0) + ' 对';
    } else if (q.op === 'test') {
      if (result.p !== null && result.p !== undefined) {
        detail = 'p = ' + fmtNum(result.p, 4);
        const eff = result.effect;
        if (eff && eff.value !== null && eff.value !== undefined) detail += '，' + eff.name + ' = ' + fmtNum(eff.value);
      } else if (result.note) detail = result.note;
    }
  }
  return opName + (target ? '：' + target : '') + (detail ? ' · ' + detail : '');
}

/**
 * 思考开关 + 档位选择。抽成独立组件有两个原因：工具栏只负责持有状态（选中模型、当前档位），
 * 以及它能脱离 dsh 外壳单独渲染做视觉与结构核对（`verify-thinking-ui.mjs`）。
 * 模型在目录里没声明 efforts 时返回 null——不是所有模型都能开关思考，别硬塞一个假控件。
 */
export function ThinkingControls({ t, model, effort, onChange, busy }) {
  // 关掉思考前记住当前档位，重新打开时回到同一档
  const lastLevelRef = useRef('');
  const efforts = modelEfforts(model);
  if (!efforts.length) return null;
  const off = offEffort(model);
  const levels = levelEfforts(model);
  const current = resolvedEffort(model, effort);
  const thinkingOn = !(off && current === 'off');
  const shownLevel = thinkingOn
    ? current
    : (lastLevelRef.current && levels.some(e => e.id === lastLevelRef.current)
      ? lastLevelRef.current
      : (levels.length ? levels[levels.length - 1].id : ''));
  return h('div', { className: 'da-group', 'data-thinking-controls': '1' },
    off ? h('button', {
      type: 'button',
      className: 'da-toggle',
      role: 'switch',
      'aria-checked': thinkingOn ? 'true' : 'false',
      'aria-pressed': thinkingOn ? 'true' : 'false',
      'data-thinking-toggle': '1',
      title: t('thinkingHint'),
      disabled: busy,
      onClick: () => {
        if (thinkingOn) {
          if (current && current !== 'off') lastLevelRef.current = current;
          onChange('off');
        } else {
          const remembered = lastLevelRef.current;
          const fallback = remembered && levels.some(e => e.id === remembered)
            ? remembered
            : (levels.length ? levels[levels.length - 1].id : '');
          onChange(fallback);
        }
      },
    }, t('thinking')) : null,
    levels.length ? h('label', { className: 'da-file' }, t('thinkingLevel')) : null,
    levels.length ? h('select', {
      className: 'da-select',
      'data-effort-select': '1',
      value: shownLevel,
      disabled: busy || !thinkingOn,
      onChange: (e) => onChange(e.target.value),
    }, levels.map(e => h('option', { key: e.id, value: e.id }, e.name))) : null,
  );
}

/**
 * 导出选项弹窗。抽成独立组件是为了能单独渲染做视觉核对（`verify-export-ui.mjs`）；
 * 逻辑仍由外层持有：勾了什么、能不能跑、点了之后怎么走，都由 props 传进来。
 */
export function ExportDialog({ t, options, onChange, busy, error, canRun, onRun, onClose }) {
  const items = [
    ['raw', 'exportRaw'],
    ['report', 'exportReport'],
    ['queries', 'exportQueries'],
    ['scripts', 'exportScripts'],
    ['diagnostics', 'exportDiagnostics'],
    ['columns', 'exportColumns'],
    ['chartImages', 'exportChartImages'],
  ];
  return h('div', {
    className: 'da-modal', role: 'dialog', 'aria-modal': 'true',
    onClick: () => { if (!busy) onClose(); },
  },
    h('div', { className: 'da-modal-card', onClick: (e) => e.stopPropagation() },
      h('div', { className: 'da-modal-head' },
        h('strong', null, t('exportTitle')),
        h('div', { className: 'da-group' },
          h('button', { type: 'button', className: 'da-btn', disabled: busy, onClick: () => onClose() }, t('archiveCancel')),
        ),
      ),
      h('div', { className: 'da-modal-body' },
        h('div', { className: 'da-file' }, t('exportIntro')),
        h('div', { className: 'da-export-options' },
          items.map(([key, label]) => h('label', { key, className: 'da-export-option' },
            h('input', {
              type: 'checkbox', 'data-export-option': key,
              checked: Boolean(options && options[key]), disabled: busy,
              onChange: (e) => onChange(key, e.target.checked),
            }),
            h('span', null, t(label)),
          )),
        ),
        h('div', { className: 'da-file' }, t('exportChartImagesHint')),
        h('div', { className: 'da-file', 'data-export-diag-hint': '1' }, t('exportDiagnosticsHint')),
        h('div', { className: 'da-file' }, t('exportAlways')),
        error ? h('div', { className: 'da-status', 'data-tone': 'error' }, t('exportFailed') + '：' + error) : null,
        h('div', { className: 'da-group' },
          h('button', {
            type: 'button', className: 'da-btn da-btn-primary',
            'data-export-run': '1',
            disabled: busy || !canRun,
            onClick: () => onRun(),
          }, busy ? t('exportBusy') : t('exportRun')),
        ),
      ),
    ),
  );
}

// 自定义计算的展示。和常规统计在视觉上分开（紫色边框 + 「自定义计算」标），
// 并且一定要能展开看到脚本原文：读者要复核的正是「它到底算了什么」。
function CustomRunCard({ run, t }) {
  const checks = Array.isArray(run.checks) ? run.checks : []
  const okCount = checks.filter(c => c.ok).length
  const mismatch = checks.some(c => !c.ok)
  return h('div', { className: 'da-custom', 'data-custom-index': run.index },
    h('div', { className: 'da-custom-head' },
      h('span', { className: 'da-badge da-badge-custom' }, t('customBadge')),
      run.purpose ? h('span', { className: 'da-custom-purpose' }, run.purpose) : null,
    ),
    h('div', { className: 'da-custom-meta' },
      t('customRows').replace('{used}', String(run.rowsUsed ?? '?')).replace('{total}', String(run.ofRows ?? '?'))
      + (typeof run.ms === 'number' ? ' · ' + run.ms + ' ms' : '')
      + (run.tables ? ' · ' + run.tables + ' 张表' : '')
      + (run.series ? ' · ' + run.series + ' 条序列' : '')),
    run.scalars && run.scalars.length
      ? h('div', { className: 'da-custom-rows' },
        run.scalars.slice(0, 8).map((s, i) => h('span', { key: 's' + i, className: 'da-custom-chip' }, s.label + ' = ' + s.value)))
      : null,
    checks.length
      ? h('div', { className: 'da-custom-rows' }, [
        h('span', { key: 'head', className: 'da-custom-chip' }, t('customChecks') + ' ' + okCount + '/' + checks.length),
        ...checks.map((c, i) => h('span', {
          key: 'c' + i,
          className: 'da-custom-chip ' + (c.ok ? 'da-custom-chip-ok' : 'da-custom-chip-bad'),
          title: c.note || (c.expected !== undefined ? '脚本 ' + c.expected + ' / 标准计算 ' + (c.got === null ? '—' : c.got) : ''),
        }, (c.ok ? '✓ ' : '✗ ') + c.label)),
      ])
      : null,
    mismatch ? h('div', { className: 'da-warn' }, t('customMismatch')) : null,
    run.notes && run.notes.length
      ? h('div', { className: 'da-custom-meta' }, t('customNotes') + '：' + run.notes.join('；'))
      : null,
    run.code
      ? h('details', { className: 'da-custom-code' },
        h('summary', null, t('customScriptTitle') + ' · ' + t('customScriptHint')),
        h('pre', { className: 'da-custom-pre' }, run.code))
      : null,
  );
}

function ChartCard({ chart, shown, versions, version, onPickVersion, sessionId, t }) {
  const usable = !shown.error && hasChartData(shown);
  // 出图与导出的参数一致：档案 + 图 id + 版本；导出时把颜色写死，页面 CSS 不参与
  const opts = () => ({ sessionId, chartId: chart.id, version, theme: readTheme(document.body) });
  return h('div', { className: 'da-chart' },
    h('div', { className: 'da-chart-head' },
      h('div', null,
        h('strong', null, shown.title || chart.title),
        shown.computed && shown.computed.source === 'custom'
          ? h('span', { className: 'da-badge da-badge-custom', style: { marginLeft: '6px' } }, t('customBadge'))
          : null,
        h('div', { className: 'da-file' }, (shown.type || '') + ' · v' + (shown.version || 1)),
      ),
      h('div', { className: 'da-group' },
        versions.length > 1 ? h('select', {
          className: 'da-select',
          value: String(version),
          onChange: (e) => onPickVersion(e.target.value),
        }, versions.map(v => h('option', { key: v.version, value: v.version }, t('version') + ' ' + v.version))) : null,
        usable ? h('button', {
          type: 'button', className: 'da-btn', title: t('exportPng'),
          onClick: () => { void exportPng(opts(), shown.title || 'chart'); },
        }, 'PNG') : null,
        usable ? h('button', {
          type: 'button', className: 'da-btn', title: t('exportSvg'),
          onClick: () => { void exportSvg(opts(), shown.title || 'chart'); },
        }, 'SVG') : null,
      ),
    ),
    shown.error
      ? h('div', { className: 'da-status', 'data-tone': 'error' }, shown.error)
      : (usable
        ? h(ChartView, { sessionId, chartId: chart.id, version, chart: shown })
        : h('div', { className: 'da-empty' }, t('noChartData'))),
    shown.note ? h('div', { className: 'da-file' }, shown.note) : null,
    shown.computed ? h('div', { className: 'da-file' }, describeComputed(shown)) : null,
    (shown.warnings || []).length ? h('div', { className: 'da-chart-warn' },
      shown.warnings.map((w, i) => h('div', { key: i }, '· ' + w))) : null,
  );
}

// 导出给界面验收脚本用（headless 页面直接挂这个组件），不影响宿主里的注册方式
export function DataAnalysisPage({ remote, t }) {
  useStyles();
  const fileRef = useRef(null);
  const [models, setModels] = useState([]);
  const [modelsStatus, setModelsStatus] = useState('loading');
  const [modelsError, setModelsError] = useState(null);
  const [selection, setSelection] = useState('');
  // 思考档位：'' 表示没选过（交给模型默认），'off' 表示关闭思考
  const [effort, setEffort] = useState('');
  const [fileName, setFileName] = useState('');
  const [fileBase64, setFileBase64] = useState(null);
  const [encoding, setEncoding] = useState('');
  const [encodings, setEncodings] = useState(ALL_ENCODINGS);
  const [delimiterChoice, setDelimiterChoice] = useState('');
  const [typeOverrides, setTypeOverrides] = useState({});
  const [detectedTypes, setDetectedTypes] = useState({});
  const [sheetName, setSheetName] = useState('');
  const [sheetNames, setSheetNames] = useState([]);
  const [preview, setPreview] = useState(null);
  const [question, setQuestion] = useState('');
  const [busy, setBusy] = useState(false);
  // 停止之后主按钮变成「继续分析」；pendingJobId 是这一轮失败/中断时用来认领任务的 id
  const [stopped, setStopped] = useState(false);
  const [pendingJobId, setPendingJobId] = useState(null);
  const [chatBusy, setChatBusy] = useState(false);
  const [status, setStatus] = useState({ tone: 'warn', text: t('statusNeed') });
  const [sessionId, setSessionId] = useState(null);
  const [steps, setSteps] = useState([]);
  const [charts, setCharts] = useState([]);
  const [chartVersions, setChartVersions] = useState({});
  const [viewVersion, setViewVersion] = useState({});
  const [conclusions, setConclusions] = useState([]);
  const [chat, setChat] = useState([]);
  const [chatInput, setChatInput] = useState('');
  const [profile, setProfile] = useState(null);
  const [fallbackNotice, setFallbackNotice] = useState(null);
  const [currentTitle, setCurrentTitle] = useState('');
  const [archives, setArchives] = useState([]);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [archiveBusy, setArchiveBusy] = useState(null);
  const [archiveError, setArchiveError] = useState(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);
  const [renamingId, setRenamingId] = useState(null);
  const [renameValue, setRenameValue] = useState('');
  // 导出：选项弹窗 + 打包中状态；图表 DOM 按 id 登记，导出时逐个取 PNG
  const [exportOpen, setExportOpen] = useState(false);
  const [exportBusy, setExportBusy] = useState(false);
  const [exportError, setExportError] = useState(null);
  const [exportOptions, setExportOptions] = useState({ raw: true, columns: true, report: true, queries: true, scripts: true, diagnostics: true, chartImages: true });
  // 拖入文件：只要拖的是文件（不是选中的文字）就亮起投放区
  const [dragActive, setDragActive] = useState(false);
  // 载入文件时要说的一句话（例如「从 3 个文件里取了第一个」）。单独存是因为
  // 状态栏随后会被「预览完成」覆盖，混在一起用户就看不到了。
  const [fileNote, setFileNote] = useState('');
  // 第几次载入。用它触发预览，而不是靠 fileBase64/fileName 变化——同一份文件
  // 再拖一次时这两个都不变，预览就不会重跑，界面会停在空白。
  const [loadSeq, setLoadSeq] = useState(0);

  const selected = useMemo(() => models.find(m => m.key === selection) || null, [models, selection]);
  // An opened archive already has its source file on the host, so re-analysis does
  // not need a fresh upload.
  const canAnalyze = Boolean(selected && !busy && (fileBase64 ? preview : Boolean(sessionId)));

  const loadModels = useCallback(async () => {
    setModelsStatus('loading');
    setModelsError(null);
    try {
      if (!remote.models || typeof remote.models.catalog !== 'function') {
        throw new Error('当前 dsh 不支持 remote.models.catalog()，本插件仅支持 dsh ≥0.3.0-alpha.1');
      }
      const result = await remote.models.catalog();
      if (!result.ok) throw new Error((result.error && result.error.message) || t('modelLoadError'));
      const catalog = result.value;
      const options = [];
      for (const group of catalog.groups || []) {
        for (const model of group.models || []) {
          const efforts = Array.isArray(model.reasoning && model.reasoning.efforts)
            ? model.reasoning.efforts
              .filter(e => e && typeof e.id === 'string' && e.id)
              .map(e => ({ id: e.id, name: typeof e.name === 'string' && e.name ? e.name : e.id }))
            : [];
          options.push({
            key: group.id + '::' + model.id,
            provider: group.id,
            model: model.id,
            label: (group.name || group.id) + ' / ' + (model.name || model.id),
            efforts,
            defaultEffort: typeof (model.reasoning && model.reasoning.defaultEffort) === 'string' ? model.reasoning.defaultEffort : '',
          });
        }
      }
      setModels(options);
      setModelsStatus('ready');
      if (options.length === 1) setSelection(options[0].key);
      else if (catalog.default && catalog.default.provider && catalog.default.model) {
        const key = catalog.default.provider + '::' + catalog.default.model;
        if (options.some(o => o.key === key)) setSelection(key);
      }
    } catch (error) {
      setModels([]);
      setModelsStatus('error');
      setModelsError(error instanceof Error ? error.message : String(error));
    }
  }, [remote, t]);

  useEffect(() => { void loadModels(); }, [loadModels]);

  const runPreview = useCallback(async (override = {}) => {
    if (!fileBase64) return;
    setBusy(true);
    try {
      const res = await fetch(PREVIEW_ROUTE, {
        method: 'POST', credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          fileBase64,
          fileName,
          encoding: override.encoding !== undefined ? override.encoding : (encoding || undefined),
          sheetName: override.sheetName !== undefined ? override.sheetName : (sheetName || undefined),
          delimiter: override.delimiter !== undefined ? (override.delimiter || undefined) : (delimiterChoice || undefined),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.ok !== true) throw new Error(data.message || t('statusError'));
      setPreview(data);
      if (data.encoding) setEncoding(data.encoding);
      if (data.delimiterRaw) setDelimiterChoice(data.delimiterRaw);
      if (Array.isArray(data.columnTypes)) {
        const map = {};
        data.columnTypes.forEach(item => { if (item && item.name) map[item.name] = item.type; });
        setDetectedTypes(map);
      }
      if (Array.isArray(data.supportedEncodings) && data.supportedEncodings.length) setEncodings(data.supportedEncodings);
      if (Array.isArray(data.sheetNames)) {
        setSheetNames(data.sheetNames);
        setSheetName(data.activeSheet || data.sheetNames[0] || '');
      } else {
        setSheetNames([]);
        setSheetName('');
      }
      setStatus({ tone: 'muted', text: t('statusPreview') });
    } catch (error) {
      setPreview(null);
      setStatus({ tone: 'error', text: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(false);
    }
  }, [fileBase64, fileName, encoding, sheetName, delimiterChoice, t]);

  /**
   * 载入一份数据文件。点「选择数据文件」和把文件拖进面板走的是同一条路，
   * 校验与状态清理只写一份，避免两个入口行为不一致。
   */
  const loadFile = useCallback(async (file, note) => {
    if (!file) return;
    const name = String(file.name || '');
    const dot = name.lastIndexOf('.');
    const ext = dot >= 0 ? name.slice(dot).toLowerCase() : '';
    if (!DROP_ACCEPT.includes(ext)) {
      setStatus({ tone: 'error', text: t('dropBadType', { ext: ext || t('dropUnknownType') }) });
      return;
    }
    if (file.size > MAX_FILE_BYTES) {
      setStatus({
        tone: 'error',
        text: t('dropTooBig', { size: (file.size / 1024 / 1024).toFixed(1), max: String(MAX_FILE_MB) }),
      });
      return;
    }
    let bytes;
    try {
      bytes = new Uint8Array(await file.arrayBuffer());
    } catch (error) {
      setStatus({ tone: 'error', text: '读取文件失败：' + (error instanceof Error ? error.message : String(error)) });
      return;
    }
    setFileName(name);
    setFileBase64(bytesToBase64(bytes));
    setPreview(null);
    setSessionId(null);
    setFallbackNotice(null);
    setSteps([]);
    setCharts([]);
    setChartVersions({});
    setConclusions([]);
    setChat([]);
    setProfile(null);
    setEncoding('');
    setDelimiterChoice('');
    setTypeOverrides({});
    setDetectedTypes({});
    setCurrentTitle('');
    setStopped(false);
    setPendingJobId(null);
    try { localStorage.removeItem(LAST_SESSION_KEY); } catch { /* ignore */ }
    try { localStorage.removeItem(ACTIVE_JOB_KEY); } catch { /* ignore */ }
    setStatus({ tone: 'muted', text: t('statusPreview') });
    setFileNote(note || '');
    // 最后一步：把这次载入标成「新的一次」，预览才会重跑（哪怕文件内容与上次相同）
    setLoadSeq(n => n + 1);
  }, [t]);

  const onPickFile = useCallback(async (ev) => {
    const file = ev.target.files && ev.target.files[0];
    ev.target.value = '';
    await loadFile(file);
  }, [loadFile]);

  // 拖拽：dragenter/dragleave 会在子元素之间反复触发，所以只看「离开后落到哪」——
  // 还落在面板里就保持高亮，落到外面（或拖出窗口、relatedTarget 为空）才收起来。
  const isFileDrag = (ev) => {
    const dt = ev.dataTransfer;
    if (!dt) return false;
    const types = dt.types ? Array.from(dt.types) : [];
    return types.includes('Files');
  };
  const onDragEnter = (ev) => {
    if (!isFileDrag(ev)) return;
    ev.preventDefault();
    setDragActive(true);
  };
  const onDragOver = (ev) => {
    if (!isFileDrag(ev)) return;
    // 不拦下 dragover，浏览器会把文件当成导航目标直接打开，插件状态全丢
    ev.preventDefault();
    try { ev.dataTransfer.dropEffect = busy ? 'none' : 'copy'; } catch { /* ignore */ }
  };
  const onDragLeave = (ev) => {
    if (!isFileDrag(ev)) return;
    ev.preventDefault();
    const next = ev.relatedTarget;
    const root = ev.currentTarget;
    if (next && root && typeof root.contains === 'function' && root.contains(next)) return;
    setDragActive(false);
  };
  const onDrop = (ev) => {
    const files = ev.dataTransfer && ev.dataTransfer.files ? Array.from(ev.dataTransfer.files) : [];
    if (!files.length && !isFileDrag(ev)) return;
    ev.preventDefault();
    setDragActive(false);
    if (!files.length) return;
    if (busy) {
      setStatus({ tone: 'warn', text: t('dropBusy') });
      return;
    }
    // 一次只分析一份数据：多选时取第一个，并在状态栏说清楚，免得用户以为都载入了
    void loadFile(files[0], files.length > 1 ? t('dropMultiple', { n: String(files.length) }) : '');
  };

  useEffect(() => {
    if (loadSeq && fileBase64 && fileName) void runPreview({ encoding: encoding || undefined });
    // 载入序号变化 = 换了一份数据（含重复拖入同一份），此时才重跑预览
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadSeq]);

  /**
   * 把一次分析的结果铺到界面上。抽出来是因为有两个来源：
   * 本面板发出的请求（正常路径），以及切回来时从任务表里领回的结果（保活路径）。
   */
  const applyAnalyzePayload = useCallback((data) => {
    if (!data || data.ok !== true) return;
    setSessionId(data.sessionId || null);
    if (data.meta && data.meta.title) setCurrentTitle(data.meta.title);
    setSteps(data.steps || []);
    setCharts(data.charts || []);
    setChartVersions(data.chartVersions || {});
    setConclusions(data.conclusions || []);
    setProfile(data.profile || null);
    // 分析可能沿用了档案里的档位，把界面同步成实际用的那一档
    if (typeof data.reasoningEffort === 'string') setEffort(data.reasoningEffort);
    // 分析「跑完了」不等于「分析出来了」：模型可能中途失败、输出被截断，或者只给了
    // 探索计划就结束。这三种都要在界面上说清楚，否则用户只会看到一份很浅的结果。
    const notice = data.usedFallback
      ? (data.fallbackNotice || '注意：本次结果没有经过模型分析（插件根据计算结果自动生成）。')
      : (data.outputTruncated ? (data.fallbackNotice || '提示：模型输出触达长度上限，结果可能不完整。') : null);
    setFallbackNotice(notice);
    setViewVersion({});
    if (Array.isArray(data.chat) && data.chat.length) setChat(data.chat);
    else if (data.reply) setChat([{ id: 'sys-reply', role: 'assistant', content: data.reply, createdAt: new Date().toISOString(), queries: data.queries || [] }]);
    const emptyResult = !data.usedFallback && !(data.conclusions || []).length;
    setStatus(
      data.usedFallback
        ? { tone: 'warn', text: '已生成结果，但未经模型分析（插件自动生成）' }
        : (emptyResult
          ? { tone: 'warn', text: '模型这次没有给出结论，可点「继续分析」重试' }
          : { tone: 'success', text: t('statusDone') }),
    );
  }, [t]);

  const runAnalyze = useCallback(async () => {
    if (!canAnalyze) return;
    // 新分析在客户端就定好 id：面板被卸载后要靠这个 id 把结果领回来
    const runId = sessionId || newRunId();
    setBusy(true);
    setStopped(false);
    setPendingJobId(runId);
    try { localStorage.setItem(ACTIVE_JOB_KEY, runId); } catch { /* ignore */ }
    setStatus({ tone: 'muted', text: t('analyzing') });
    try {
      const res = await fetch(ANALYZE_ROUTE, {
        method: 'POST', credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          fileBase64: fileBase64 || undefined,
          fileName,
          encoding: encoding || undefined,
          sheetName: sheetName || undefined,
          delimiter: delimiterChoice || undefined,
          columnTypes: Object.keys(typeOverrides).length ? typeOverrides : undefined,
          provider: selected.provider,
          model: selected.model,
          reasoningEffort: effort || undefined,
          question,
          sessionId: runId,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 499 || data.error === 'stopped') {
        setStopped(true);
        setStatus({ tone: 'muted', text: t('statusStopped') });
        return;
      }
      if (!res.ok || data.ok !== true) throw new Error(data.message || t('statusError'));
      applyAnalyzePayload(data);
      try { localStorage.setItem(LAST_SESSION_KEY, data.sessionId); } catch { /* ignore */ }
      try { localStorage.removeItem(ACTIVE_JOB_KEY); } catch { /* ignore */ }
      setSteps(data.steps || []);
      applyAnalyzePayload(data)
    } catch (error) {
      setStatus({ tone: 'error', text: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(false);
      setPendingJobId(null);
    }
  }, [canAnalyze, fileBase64, fileName, encoding, sheetName, delimiterChoice, typeOverrides, selected, effort, question, sessionId, t, applyAnalyzePayload]);

  /** 停止分析：请宿主 abort 这个任务的 controller，界面立刻回到可操作状态。 */
  const stopAnalyze = useCallback(async () => {
    const id = pendingJobId || sessionId;
    if (!id) return;
    setStatus({ tone: 'muted', text: t('statusStopping') });
    try {
      await fetch(STOP_ROUTE, {
        method: 'POST', credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id }),
      });
      setStopped(true);
      setStatus({ tone: 'muted', text: t('statusStopped') });
      try { localStorage.removeItem(ACTIVE_JOB_KEY); } catch { /* ignore */ }
    } catch (error) {
      setStatus({ tone: 'error', text: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(false);
      setPendingJobId(null);
    }
  }, [pendingJobId, sessionId, t]);

  /**
   * 保活：面板重新挂载时先看一眼有没有在跑的任务。
   * 跑着就继续等（宿主那边不会因为连接断开而停下），跑完就把结果领回来，
   * 被停止过就显示「继续分析」。这样切到别的对话再回来，看到的是同一份分析。
   */
  useEffect(() => {
    let cancelled = false;
    let timer = 0;
    let id = null;
    try { id = localStorage.getItem(ACTIVE_JOB_KEY); } catch { id = null; }
    if (!id) return undefined;

    const poll = async (jobId) => {
      if (cancelled) return;
      let data = null;
      try {
        const res = await fetch(JOB_ROUTE + '?id=' + encodeURIComponent(jobId), { credentials: 'include' });
        data = await res.json();
      } catch { data = null; }
      if (cancelled) return;
      if (data && data.ok && data.running) {
        setBusy(true);
        setPendingJobId(jobId);
        setStatus({ tone: 'muted', text: t('analyzing') });
        timer = setTimeout(() => { void poll(jobId); }, 2500);
        return;
      }
      try { localStorage.removeItem(ACTIVE_JOB_KEY); } catch { /* ignore */ }
      setBusy(false);
      setPendingJobId(null);
      if (data && data.payload) {
        applyAnalyzePayload(data.payload);
        try { localStorage.setItem(LAST_SESSION_KEY, data.payload.sessionId); } catch { /* ignore */ }
      } else if (data && data.phase === 'stopped') {
        setStopped(true);
        setStatus({ tone: 'muted', text: t('statusStopped') });
      }
    };
    void poll(id);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [applyAnalyzePayload, t]);

  const sendChat = useCallback(async () => {
    if (!sessionId || !selected || !chatInput.trim() || chatBusy) return;
    const q = chatInput.trim();
    setChatInput('');
    setChatBusy(true);
    setChat(prev => [...prev, { id: 'u-' + Date.now(), role: 'user', content: q, createdAt: new Date().toISOString() }]);
    try {
      const res = await fetch(CHAT_ROUTE, {
        method: 'POST', credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          sessionId,
          provider: selected.provider,
          model: selected.model,
          reasoningEffort: effort || undefined,
          question: q,
          columnTypes: Object.keys(typeOverrides).length ? typeOverrides : undefined,
          history: chat.map(m => ({ role: m.role, content: m.content })),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.ok !== true) throw new Error(data.message || t('statusError'));
      if (data.message) setChat(prev => [...prev, data.message]);
      if (data.charts) setCharts(data.charts);
      if (data.chartVersions) setChartVersions(data.chartVersions);
      if (typeof data.reasoningEffort === 'string') setEffort(data.reasoningEffort);
    } catch (error) {
      setChat(prev => [...prev, { id: 'e-' + Date.now(), role: 'assistant', content: error instanceof Error ? error.message : String(error), createdAt: new Date().toISOString() }]);
    } finally {
      setChatBusy(false);
    }
  }, [sessionId, selected, effort, chatInput, chatBusy, chat, typeOverrides, t]);

  const resetAnalysis = useCallback(() => {
    setSessionId(null);
    setSteps([]);
    setCharts([]);
    setChartVersions({});
    setConclusions([]);
    setChat([]);
    setProfile(null);
    setFallbackNotice(null);
    setViewVersion({});
    setCurrentTitle('');
    try { localStorage.removeItem(LAST_SESSION_KEY); } catch { /* ignore */ }
  }, []);

  const refreshArchives = useCallback(async () => {
    setArchiveBusy('list');
    setArchiveError(null);
    try {
      const res = await fetch(SESSIONS_ROUTE, { credentials: 'include' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.ok !== true) throw new Error(data.message || t('statusError'));
      setArchives(Array.isArray(data.sessions) ? data.sessions : []);
    } catch (error) {
      setArchives([]);
      setArchiveError(error instanceof Error ? error.message : String(error));
    } finally {
      setArchiveBusy(null);
    }
  }, [t]);

  const openArchive = useCallback(async (id, opts = {}) => {
    if (!id) return;
    setArchiveBusy('open:' + id);
    try {
      const res = await fetch(SESSION_ROUTE + '?id=' + encodeURIComponent(id), { credentials: 'include' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.ok !== true) throw new Error(data.message || t('statusError'));
      const s = data.session || {};
      const archivedPreview = data.preview && typeof data.preview === 'object' ? data.preview : null;
      setSessionId(s.id);
      setFileName(s.fileName || '');
      setFileBase64(null);
      // 宿主会按档案里的 source.bin 重解析一份预览；没有文件时才显示空态。
      setPreview(archivedPreview);
      setEncoding((archivedPreview && archivedPreview.encoding) || s.encoding || '');
      setSheetName((archivedPreview && archivedPreview.activeSheet) || s.activeSheet || '');
      setSheetNames(Array.isArray(archivedPreview && archivedPreview.sheetNames)
        ? archivedPreview.sheetNames
        : (Array.isArray(s.sheetNames) ? s.sheetNames : []));
      setQuestion(typeof s.question === 'string' ? s.question : '');
      setSteps(s.steps || []);
      setCharts(s.charts || []);
      setChartVersions(s.chartVersions || {});
      setConclusions(s.conclusions || []);
      setChat(s.chat || []);
      setProfile(s.profile || null);
      // 打开旧档案时也要知道那次分析是否走了兜底：否则只会看到一份"很简单"的结果
      const archived = s.analysisStatus && typeof s.analysisStatus === 'object' ? s.analysisStatus : null;
      setFallbackNotice(archived && archived.usedFallback
        ? '这份档案的结果未经模型分析（' + (archived.fallbackReason || '模型未给出可用结果') + '）。可点「重新分析」重试。'
        : (archived && archived.outputTruncated ? '这份档案的模型输出触达长度上限，结果可能不完整。' : null));
      setViewVersion({});
      // Archive carries its own column types (explicit overrides + what was detected),
      // so reopening a study keeps the same classification the user signed off on.
      setTypeOverrides(s.columnTypes && typeof s.columnTypes === 'object' ? s.columnTypes : {});
      const detected = {};
      for (const col of (s.profile && Array.isArray(s.profile.columns) ? s.profile.columns : [])) {
        if (col && col.name) detected[col.name] = col.declaredType || col.detectedType || col.type;
      }
      if (archivedPreview && Array.isArray(archivedPreview.columnTypes)) {
        for (const item of archivedPreview.columnTypes) {
          if (item && item.name && !detected[item.name]) detected[item.name] = item.type;
        }
      }
      setDetectedTypes(detected);
      setDelimiterChoice((archivedPreview && archivedPreview.delimiterRaw) || s.delimiterRaw || '');
      if (archivedPreview && Array.isArray(archivedPreview.supportedEncodings) && archivedPreview.supportedEncodings.length) {
        setEncodings(archivedPreview.supportedEncodings);
      }
      setCurrentTitle(s.title || s.fileName || '');
      setStopped(false);
      if (s.provider && s.model) setSelection(s.provider + '::' + s.model);
      setEffort(typeof s.reasoningEffort === 'string' ? s.reasoningEffort : '');
      try { localStorage.setItem(LAST_SESSION_KEY, s.id); } catch { /* ignore */ }
      setArchiveOpen(false);
      setConfirmDeleteId(null);
      setRenamingId(null);
      setStatus({ tone: 'success', text: t('archiveOpened') + '：' + (s.title || s.fileName || '') });
    } catch (error) {
      if (opts.silent) {
        try { localStorage.removeItem(LAST_SESSION_KEY); } catch { /* ignore */ }
      } else {
        setStatus({ tone: 'error', text: error instanceof Error ? error.message : String(error) });
      }
    } finally {
      setArchiveBusy(null);
    }
  }, [t]);

  const deleteArchive = useCallback(async (id) => {
    setArchiveBusy('delete:' + id);
    try {
      const res = await fetch(SESSION_ROUTE + '?id=' + encodeURIComponent(id), { method: 'DELETE', credentials: 'include' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.ok !== true) throw new Error(data.message || t('statusError'));
      setArchives(prev => prev.filter(item => item.id !== id));
      setConfirmDeleteId(null);
      if (id === sessionId) {
        resetAnalysis();
        setFileName('');
        setFileBase64(null);
        setPreview(null);
        setChat([]);
      }
      setStatus({ tone: 'success', text: t('archiveDeleted') });
    } catch (error) {
      setStatus({ tone: 'error', text: error instanceof Error ? error.message : String(error) });
    } finally {
      setArchiveBusy(null);
    }
  }, [resetAnalysis, sessionId, t]);

  const commitRename = useCallback(async (id) => {
    const title = renameValue.trim();
    if (!title) return;
    setArchiveBusy('rename:' + id);
    try {
      const res = await fetch(RENAME_ROUTE, {
        method: 'POST', credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id, title }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.ok !== true) throw new Error(data.message || t('statusError'));
      setArchives(prev => prev.map(item => (item.id === id ? { ...item, title: data.title, updatedAt: data.updatedAt } : item)));
      if (id === sessionId) setCurrentTitle(data.title);
      setRenamingId(null);
      setRenameValue('');
      setStatus({ tone: 'success', text: t('archiveRenamed') });
    } catch (error) {
      setStatus({ tone: 'error', text: error instanceof Error ? error.message : String(error) });
    } finally {
      setArchiveBusy(null);
    }
  }, [renameValue, sessionId, t]);

  /**
   * 导出档案。图表 PNG 由前端把宿主给的 SVG 栅格化得到（宿主没有画布）：
   * 逐张按「档案 + 图 id + 当前版本」拉一份写死颜色的 SVG，转成 2 倍像素的真 PNG 一起提交。
   * 某张图取不到不影响整体导出，只是包里少一张。
   */
  const runExport = useCallback(async (id, options, { withImages = false } = {}) => {
    if (!id) return;
    setExportBusy(true);
    setExportError(null);
    try {
      const chartImages = [];
      if (withImages) {
        const theme = readTheme(document.body);
        for (const chart of charts) {
          const versions = chartVersions[chart.id] || [chart];
          const want = viewVersion[chart.id] || chart.version || versions.length;
          const shown = versions.find(v => v.version === want) || versions[versions.length - 1] || chart;
          const version = shown.version || chart.version || 1;
          const dataUrl = await chartPngDataUrl({ sessionId: id, chartId: chart.id, version, theme }, 2);
          if (!dataUrl) continue;
          chartImages.push({ id: chart.id, title: chart.title || chart.type || chart.id, dataUrl });
        }
      }
      const res = await fetch(EXPORT_ROUTE, {
        method: 'POST', credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          id,
          options: { ...options, chartImages: withImages && chartImages.length > 0 },
          chartImages,
        }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.message || t('exportFailed'));
      }
      const blob = await res.blob();
      const disposition = res.headers.get('content-disposition') || '';
      const utf8 = /filename\*=UTF-8''([^;]+)/i.exec(disposition);
      const plain = /filename="([^"]+)"/i.exec(disposition);
      let name = 'data-analysis-export.zip';
      try {
        if (utf8) name = decodeURIComponent(utf8[1]);
        else if (plain) name = plain[1];
      } catch { /* 保持默认名 */ }
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = name;
      link.rel = 'noopener';
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 15000);
      const notes = res.headers.get('x-export-notes');
      const images = Number(res.headers.get('x-export-images') || 0);
      setExportOpen(false);
      setStatus({
        tone: 'success',
        text: t('exportReady') + ' · ' + name + (images ? '（含 ' + images + ' 张图）' : '')
          + (notes ? ' · ' + decodeURIComponent(notes) : ''),
      });
    } catch (error) {
      setExportError(error instanceof Error ? error.message : String(error));
    } finally {
      setExportBusy(false);
    }
  }, [charts, chartVersions, viewVersion, t]);

  // Restore the last opened study so a page refresh no longer loses the analysis.
  useEffect(() => {
    let last = null;
    try { last = localStorage.getItem(LAST_SESSION_KEY); } catch { last = null; }
    if (last) void openArchive(last, { silent: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const chartForView = (chart) => {
    const versions = chartVersions[chart.id] || [chart];
    const want = viewVersion[chart.id] || chart.version || versions.length;
    return versions.find(v => v.version === want) || versions[versions.length - 1] || chart;
  };

  // 步骤 id → 序号：结论的「依据」和正文里的代号都靠它翻译成人能读的引用
  const stepIndexById = useMemo(() => {
    const map = new Map();
    steps.forEach((step, i) => { if (step && step.id) map.set(String(step.id).toLowerCase(), i); });
    return map;
  }, [steps]);
  const chartById = useMemo(() => {
    const map = new Map();
    charts.forEach(chart => { if (chart && chart.id) map.set(String(chart.id), chart); });
    return map;
  }, [charts]);
  // 模型偶尔仍会在正文里写「基于 P1」：能对上步骤就换成 ①，对不上就原样留着
  const humanizeStepRefs = useCallback((text) => String(text == null ? '' : text).replace(/\b[pP](\d{1,2})\b/g, (whole, num) => {
    const idx = stepIndexById.get('p' + num);
    return idx === undefined ? whole : stepNumeral(idx);
  }), [stepIndexById]);
  const refLabel = useCallback((id) => {
    const key = String(id == null ? '' : id);
    const idx = stepIndexById.get(key.toLowerCase());
    if (idx !== undefined) {
      const step = steps[idx] || {};
      return stepNumeral(idx) + ' ' + (step.title || '');
    }
    const chart = chartById.get(key);
    if (chart) return t('chartRef') + '：' + (chart.title || chart.type || key);
    return key;
  }, [stepIndexById, chartById, steps, t]);

  return h('div', {
    className: 'da-root',
    'data-dragging': dragActive ? '1' : undefined,
    onDragEnter,
    onDragOver,
    onDragLeave,
    onDrop,
  },
    dragActive ? h('div', { className: 'da-drop', 'data-drop-zone': '1' },
      h('div', { className: 'da-drop-inner' },
        h('div', { className: 'da-drop-title' }, busy ? t('dropBusy') : t('dropHint')),
        h('div', { className: 'da-drop-sub' }, t('dropSub')),
      ),
    ) : null,
    h('div', { className: 'da-toolbar' },
      h('div', { className: 'da-group' },
        h('input', { ref: fileRef, className: 'da-hidden', type: 'file', accept: '.csv,.tsv,.txt,.xlsx,.xls,.xlsm', onChange: (e) => void onPickFile(e) }),
        h('button', { type: 'button', className: 'da-btn', onClick: () => fileRef.current && fileRef.current.click(), disabled: busy }, t('chooseFile')),
        h('span', { className: 'da-file' }, fileName || t('noFile')),
        fileNote ? h('span', { className: 'da-file', 'data-file-note': '1' }, fileNote) : null,
      ),
      h('div', { className: 'da-group' },
        h('button', {
          type: 'button', className: 'da-btn', disabled: busy,
          onClick: () => { setArchiveOpen(true); void refreshArchives(); },
        }, t('archive')),
        currentTitle ? h('span', { className: 'da-file' }, currentTitle) : null,
      ),
      h('div', { className: 'da-group' },
        h('button', {
          type: 'button', className: 'da-btn', disabled: busy || !sessionId || exportBusy,
          title: t('exportIntro'),
          onClick: () => { setExportError(null); setExportOpen(true); },
        }, exportBusy ? t('exportBusy') : t('export')),
      ),
      h('div', { className: 'da-group' },
        h('select', {
          className: 'da-select', value: selection, disabled: modelsStatus !== 'ready' || busy,
          onChange: (e) => setSelection(e.target.value),
        },
          h('option', { value: '' }, modelsStatus === 'loading' ? t('loadingModels') : t('chooseModel')),
          models.map(m => h('option', { key: m.key, value: m.key }, m.label)),
        ),
        h('button', { type: 'button', className: 'da-btn', onClick: () => void loadModels(), disabled: busy }, t('refreshModels')),
      ),
      h(ThinkingControls, { t, model: selected, effort, onChange: setEffort, busy }),
      preview && preview.kind !== 'excel' ? h('div', { className: 'da-group' },
        h('label', { className: 'da-file' }, t('encoding')),
        h('select', {
          className: 'da-select', value: encoding || '', disabled: busy,
          onChange: (e) => setEncoding(e.target.value),
        }, encodings.map(enc => h('option', { key: enc, value: enc }, enc))),
        h('label', { className: 'da-file' }, t('delimiter')),
        h('select', {
          className: 'da-select', value: delimiterChoice, disabled: busy,
          onChange: (e) => { setDelimiterChoice(e.target.value); void runPreview({ delimiter: e.target.value }); },
        },
          h('option', { value: '' }, t('delimiterAuto')),
          h('option', { value: ',' }, t('delimiterComma') + ' ,'),
          h('option', { value: '\t' }, t('delimiterTab')),
          h('option', { value: ';' }, t('delimiterSemi') + ' ;'),
          h('option', { value: '|' }, t('delimiterPipe') + ' |'),
        ),
        h('button', { type: 'button', className: 'da-btn', disabled: busy || !fileBase64, onClick: () => void runPreview({ encoding, delimiter: delimiterChoice }) }, t('repreview')),
      ) : null,
      sheetNames.length ? h('div', { className: 'da-group' },
        h('label', { className: 'da-file' }, t('sheet')),
        h('select', {
          className: 'da-select', value: sheetName, disabled: busy,
          onChange: (e) => { setSheetName(e.target.value); void runPreview({ sheetName: e.target.value }); },
        }, sheetNames.map(s => h('option', { key: s, value: s }, s))),
      ) : null,
      h('button', {
        type: 'button',
        className: 'da-btn da-btn-primary',
        disabled: busy ? true : !canAnalyze,
        'data-analyze-btn': '1',
        'data-mode': busy ? 'busy' : (stopped ? 'resume' : 'idle'),
        onClick: () => void runAnalyze(),
      }, busy ? t('analyzing') : (stopped ? t('resumeAnalyze') : (fileBase64 ? t('confirmAnalyze') : t('archiveReanalyze')))),
      busy ? h('button', {
        type: 'button',
        className: 'da-btn da-btn-danger',
        'data-stop-btn': '1',
        onClick: () => void stopAnalyze(),
      }, t('stopAnalyze')) : null,
      h('span', { className: 'da-status', 'data-tone': status.tone }, status.text),
      modelsError ? h('span', { className: 'da-status', 'data-tone': 'error' }, modelsError) : null,
    ),
    h('div', { className: 'da-toolbar' },
      h('input', {
        className: 'da-input', style: { flex: 1, minWidth: 240 },
        placeholder: t('questionPlaceholder'), value: question, disabled: busy,
        onChange: (e) => setQuestion(e.target.value),
      }),
      h('span', { className: 'da-file' }, !fileBase64 && sessionId ? t('reanalyzeHint') : t('questionHint')),
    ),
    h('div', { className: 'da-main' },
      h('div', { className: 'da-left' },
        h('div', { className: 'da-section' },
          h('div', { className: 'da-h' }, t('previewTitle')),
          h('div', { className: 'da-b' },
            !preview ? h('div', { className: 'da-empty' }, t('empty'), h('div', null, t('pickTypes'))) :
            h(React.Fragment, null,
              h('div', { className: 'da-meta' },
                h('span', null, '类型 ', h('b', null, preview.kind)),
                preview.encoding ? h('span', null, '编码 ', h('b', null, preview.encoding)) : null,
                preview.delimiter ? h('span', null, '分隔符 ', h('b', null, preview.delimiter)) : null,
                preview.activeSheet ? h('span', null, '工作表 ', h('b', null, preview.activeSheet)) : null,
                h('span', null, h('b', null, preview.rowCount), ' ', t('rows')),
                h('span', null, h('b', null, preview.colCount), ' ', t('cols')),
              ),
              (preview.warnings || []).map((w, i) => h('div', { key: i, className: 'da-warn' }, w)),
              h('div', { className: 'da-table-wrap' },
                h('table', { className: 'da-table' },
                  h('thead', null, h('tr', null, (preview.columns || []).map(c => h('th', { key: c }, c)))),
                  h('tbody', null, (preview.previewRows || []).map((row, ri) =>
                    h('tr', { key: ri }, (preview.columns || []).map(c => h('td', { key: c }, String(row[c] ?? '')))),
                  )),
                ),
              ),
              h(ColumnTypes, {
                columns: preview.columns || [],
                detected: detectedTypes,
                overrides: typeOverrides,
                disabled: busy,
                t,
                onChange: (name, value) => setTypeOverrides(prev => {
                  const next = { ...prev };
                  if (value) next[name] = value;
                  else delete next[name];
                  return next;
                }),
              }),
            ),
          ),
        ),
        fallbackNotice ? h('div', { className: 'da-fallback', role: 'alert' }, fallbackNotice) : null,
        h('div', { className: 'da-section' },
          h('div', { className: 'da-h' }, t('stepsTitle')),
          h('div', { className: 'da-b' },
            !steps.length ? h('div', { className: 'da-empty' }, '分析后将展示步骤、方法与结果') :
            steps.map((step, stepIdx) => {
              const stepKey = 'step-' + (step.id || step.title || '');
              const methodKey = stepKey + '-method';
              const rationaleKey = stepKey + '-rationale';
              const resultKey = stepKey + '-result';
              const evidenceKey = stepKey + '-evidence';
              return h('div', { key: step.id || step.title, className: 'da-step', 'data-step-id': step.id || undefined, 'data-step-no': stepIdx + 1 },
                h('div', { className: 'da-step-title' },
                  h('span', { className: 'da-step-no', title: t('stepNoHint') }, stepNumeral(stepIdx)),
                  h(Markdown, { text: humanizeStepRefs(step.title), className: 'da-md-inline' }),
                  step.executed === false ? h('span', { className: 'da-badge da-badge-warn' }, t('unexecuted')) : null,
                  step.custom ? h('span', { className: 'da-badge da-badge-custom', title: t('customStepHint') }, t('customBadge')) : null,
                ),
                step.method ? h('div', { className: 'da-step-field' },
                  h('div', { className: 'da-step-label' }, t('stepMethod')),
                  h(Markdown, { text: humanizeStepRefs(step.method), key: methodKey }),
                ) : null,
                step.rationale ? h('div', { className: 'da-step-field' },
                  h('div', { className: 'da-step-label' }, t('stepRationale')),
                  h(Markdown, { text: humanizeStepRefs(step.rationale), key: rationaleKey }),
                ) : null,
                step.resultSummary ? h('div', { className: 'da-step-field' },
                  h('div', { className: 'da-step-label' }, t('stepResult')),
                  h(Markdown, { text: humanizeStepRefs(step.resultSummary), key: resultKey }),
                ) : null,
                step.evidenceLines && step.evidenceLines.length
                  ? h('div', { className: 'da-trace' },
                    h('div', { className: 'da-trace-head' }, t('evidenceTitle')),
                    h(Markdown, { text: step.evidenceLines.map(line => '- ' + line).join('\n'), key: evidenceKey }),
                  )
                  : null,
                step.customRuns && step.customRuns.length
                  ? step.customRuns.map(run => h(CustomRunCard, { key: 'custom-' + run.index, run, t }))
                  : null,
              );
            }),
          ),
        ),
        h('div', { className: 'da-section' },
          h('div', { className: 'da-h' }, t('conclusionsTitle')),
          h('div', { className: 'da-b' },
            !conclusions.length ? h('div', { className: 'da-empty' }, '结论将显示在这里') :
            conclusions.map((c, i) => {
              const refIds = Array.isArray(c.basedOn) ? c.basedOn : (c.basedOn ? [String(c.basedOn)] : []);
              // 结论若引用了含自定义计算的步骤，在这里也标一下：读者不必回去翻步骤
              const usesCustom = refIds.some((id) => {
                const hit = steps.find(s => s.id === id);
                return Boolean(hit && hit.custom);
              });
              return h('div', { key: c.id || i, className: 'da-conclusion' },
                h(Markdown, { text: humanizeStepRefs(c.text), key: 'conclusion-' + (c.id || i) }),
                usesCustom ? h('span', { className: 'da-badge da-badge-custom', style: { marginLeft: '0', marginTop: '4px' } }, t('customBadge')) : null,
                c.basedOn && c.basedOn.length ? h('div', { className: 'da-refs' },
                  h('span', { className: 'da-refs-label' }, t('basedOnLabel') + '：'),
                  refIds.map((refId, k) => h('span', { key: k, className: 'da-ref-chip', 'data-ref': String(refId) }, refLabel(refId))),
                ) : null,
              );
            }),
          ),
        ),
      ),
      h('div', { className: 'da-right' },
        h('div', { className: 'da-section' },
          h('div', { className: 'da-h' }, t('chartsTitle')),
          h('div', { className: 'da-b' },
            !charts.length ? h('div', { className: 'da-empty' }, '图表将显示在这里') :
            charts.map(chart => {
              const shown = chartForView(chart);
              const versions = chartVersions[chart.id] || [chart];
              return h(ChartCard, {
                key: chart.id,
                chart,
                shown,
                versions,
                version: viewVersion[chart.id] || shown.version || versions.length,
                onPickVersion: (v) => setViewVersion(prev => ({ ...prev, [chart.id]: Number(v) })),
                sessionId,
                t,
              });
            }),
          ),
        ),
        h('div', { className: 'da-section' },
          h('div', { className: 'da-h' }, t('chatTitle')),
          h('div', { className: 'da-b' },
            h('div', { className: 'da-chat-log' },
              chat.map(m => h('div', { key: m.id, className: 'da-bubble', 'data-role': m.role },
                h(Markdown, { text: m.content, key: 'bubble-' + m.id }),
                m.queries && m.queries.length ? h('div', { className: 'da-trace' },
                  m.queries.map((item, i) => h('div', { key: i }, '· ' + describeQuery(item))),
                ) : null,
              )),
            ),
            h('div', { className: 'da-compose' },
              h('textarea', {
                className: 'da-textarea', value: chatInput, disabled: chatBusy || !sessionId,
                placeholder: t('chatPlaceholder'),
                onChange: (e) => setChatInput(e.target.value),
              }),
              h('div', { className: 'da-group' },
                h('button', {
                  type: 'button', className: 'da-btn da-btn-primary',
                  disabled: chatBusy || !sessionId || !selected || !chatInput.trim(),
                  onClick: () => void sendChat(),
                }, chatBusy ? t('chatting') : t('sendChat')),
                h('button', {
                  type: 'button', className: 'da-btn', disabled: chatBusy || !chat.length,
                  onClick: () => setChat([]),
                }, t('clearChat')),
              ),
            ),
          ),
        ),
      ),
    ),
    exportOpen ? h(ExportDialog, {
      t,
      options: exportOptions,
      onChange: (key, value) => setExportOptions(prev => ({ ...prev, [key]: value })),
      busy: exportBusy,
      error: exportError,
      canRun: Boolean(sessionId),
      onRun: () => void runExport(sessionId, exportOptions, { withImages: exportOptions.chartImages === true }),
      onClose: () => setExportOpen(false),
    }) : null,
    archiveOpen ? h('div', {
      className: 'da-modal', role: 'dialog', 'aria-modal': 'true',
      onClick: () => { setArchiveOpen(false); setConfirmDeleteId(null); setRenamingId(null); },
    },
      h('div', { className: 'da-modal-card', onClick: (e) => e.stopPropagation() },
        h('div', { className: 'da-modal-head' },
          h('strong', null, t('archiveTitle')),
          h('div', { className: 'da-group' },
            h('button', {
              type: 'button', className: 'da-btn', disabled: archiveBusy === 'list',
              onClick: () => void refreshArchives(),
            }, t('archiveRefresh')),
            h('button', {
              type: 'button', className: 'da-btn',
              onClick: () => { setArchiveOpen(false); setConfirmDeleteId(null); setRenamingId(null); },
            }, t('archiveClose')),
          ),
        ),
        h('div', { className: 'da-modal-body' },
          archiveError ? h('div', { className: 'da-status', 'data-tone': 'error' }, archiveError) : null,
          !archives.length
            ? h('div', { className: 'da-empty' }, archiveBusy === 'list' ? t('archiveLoading') : t('archiveEmpty'))
            : archives.map(item => h('div', { key: item.id, className: 'da-archive-row' },
              renamingId === item.id
                ? h('div', { className: 'da-archive-rename' },
                  h('input', {
                    className: 'da-input', value: renameValue, autoFocus: true,
                    onChange: (e) => setRenameValue(e.target.value),
                    onKeyDown: (e) => { if (e.key === 'Enter') void commitRename(item.id); },
                  }),
                  h('button', {
                    type: 'button', className: 'da-btn da-btn-primary',
                    disabled: archiveBusy === 'rename:' + item.id,
                    onClick: () => void commitRename(item.id),
                  }, t('archiveSave')),
                  h('button', {
                    type: 'button', className: 'da-btn',
                    onClick: () => { setRenamingId(null); setRenameValue(''); },
                  }, t('archiveCancel')),
                )
                : h(React.Fragment, null,
                  h('div', { className: 'da-archive-main' },
                    h('div', { className: 'da-archive-title' },
                      item.title || item.fileName,
                      item.id === sessionId ? h('span', { className: 'da-badge' }, t('archiveCurrent')) : null,
                    ),
                    h('div', { className: 'da-archive-meta' },
                      [
                        item.fileName || '',
                        (item.rowCount !== null && item.rowCount !== undefined) ? (item.rowCount + ' 行 × ' + item.colCount + ' 列') : '',
                        item.chartCount ? (item.chartCount + ' 图') : '',
                        formatTime(item.updatedAt || item.createdAt),
                        item.hasSource ? '' : t('archiveNoSource'),
                      ].filter(Boolean).join(' · '),
                    ),
                    item.question ? h('div', { className: 'da-file' }, t('archiveQuestion') + '：' + item.question) : null,
                  ),
                  h('div', { className: 'da-archive-actions' },
                    confirmDeleteId === item.id
                      ? h(React.Fragment, null,
                        h('span', { className: 'da-warn' }, t('archiveConfirmHint')),
                        h('button', {
                          type: 'button', className: 'da-btn da-btn-danger',
                          disabled: archiveBusy === 'delete:' + item.id,
                          onClick: () => void deleteArchive(item.id),
                        }, t('archiveConfirmDelete')),
                        h('button', {
                          type: 'button', className: 'da-btn',
                          onClick: () => setConfirmDeleteId(null),
                        }, t('archiveCancel')),
                      )
                      : h(React.Fragment, null,
                        h('button', {
                          type: 'button', className: 'da-btn',
                          disabled: archiveBusy === 'open:' + item.id,
                          onClick: () => void openArchive(item.id),
                        }, t('archiveOpen')),
                        h('button', {
                          type: 'button', className: 'da-btn',
                          disabled: exportBusy,
                          title: t('exportNote'),
                          onClick: () => void runExport(item.id, { raw: true, columns: true, report: true, queries: true, scripts: true, diagnostics: true, chartImages: false }),
                        }, t('export')),
                        h('button', {
                          type: 'button', className: 'da-btn',
                          onClick: () => { setRenamingId(item.id); setRenameValue(item.title || item.fileName || ''); },
                        }, t('archiveRename')),
                        h('button', {
                          type: 'button', className: 'da-btn',
                          onClick: () => setConfirmDeleteId(item.id),
                        }, t('archiveDelete')),
                      ),
                  ),
                ),
            )),
        ),
      ),
    ) : null,
  );
}

export const inject = ['slots', 'locale', 'layout', 'remote', 'remote:models']

export function apply(ctx) {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'data-analysis: dictionaries');
  const bind = ctx.locale.bind(NS);
  ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: PANEL_ID,
    locale: NS,
    inject: () => ({ remote: ctx.remote }),
  }, function MainPanel(props) {
    const tFn = (key, vars) => {
      try {
        const raw = typeof bind === 'function' ? bind(key) : tr(zh, key);
        if (!vars) return raw;
        let s = String(raw);
        for (const [k, v] of Object.entries(vars)) s = s.replace('{' + k + '}', String(v));
        return s;
      } catch {
        return tr(zh, key, vars);
      }
    };
    return h(DataAnalysisPage, { remote: props.remote || ctx.remote, t: tFn });
  })), 'data-analysis: main panel');
  ctx.effect(() => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist',
    id: PANEL_ID,
    order: 26,
    label: () => (typeof bind === 'function' ? bind('panel') : zh.panel),
    locale: NS,
  }, PanelIcon)), 'data-analysis: sidebar entry');
}

