window.__ModuleLoader__.load({
  id: '@local/dsh-data-analysis',
  factory(require) {
    const React = require('react');
    const { useCallback, useEffect, useMemo, useRef, useState } = React;
    const h = React.createElement;

    const PANEL_ID = 'data-analysis';
    const NS = 'dataAnalysis';
    const PREVIEW_ROUTE = 'api/data-analysis/preview';
    const ANALYZE_ROUTE = 'api/data-analysis/analyze';
    const CHAT_ROUTE = 'api/data-analysis/chat';

    const zh = {
      panel: '数据分析',
      chooseFile: '选择数据文件',
      chooseModel: '选择模型',
      refreshModels: '刷新模型',
      encoding: '文本编码',
      delimiter: '分隔符',
      sheet: '工作表',
      repreview: '重新预览',
      confirmAnalyze: '确认并开始分析',
      analyzing: '正在分析…',
      loadingModels: '正在加载模型列表…',
      noModels: '当前没有可用模型。请先在设置中配置模型服务商。',
      modelLoadError: '加载模型列表失败',
      noFile: '未选择文件',
      noModel: '未选择模型',
      statusNeed: '请选择数据文件与模型，并确认预览无误',
      statusPreview: '请确认编码与预览，然后开始分析',
      statusReady: '可以开始分析',
      statusDone: '分析完成',
      statusError: '出错',
      previewTitle: '数据预览',
      metaTitle: '文件信息',
      stepsTitle: '研究过程（可追溯）',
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
    };

    const en = { ...zh, panel: 'Data analysis' };

    function tr(dict, key, vars) {
      let s = dict[key] ?? zh[key] ?? key;
      if (vars) for (const [k, v] of Object.entries(vars)) s = s.replace('{' + k + '}', String(v));
      return s;
    }

    function PanelIcon({ size }) {
      const s = size || 20;
      return h('svg', { width: s, height: s, viewBox: '0 0 36 36', 'aria-hidden': true, style: { display: 'block' } },
        h('rect', { x: 5, y: 6, width: 26, height: 24, rx: 3, fill: '#1F6B5C' }),
        h('path', { d: 'M10 24V16.5M15.5 24V12M21 24V15M26.5 24V10.5', stroke: '#E8F6F2', strokeWidth: 2.2, strokeLinecap: 'round' }),
      );
    }

    function useStyles() {
      useEffect(() => {
        const id = 'dsh-data-analysis-style';
        if (document.getElementById(id)) return undefined;
        const style = document.createElement('style');
        style.id = id;
        style.textContent = [
          '.da-root{display:flex;flex-direction:column;height:100%;min-height:0;background:var(--dsw-alias-bg-base)}',
          '.da-toolbar{display:flex;flex-wrap:wrap;gap:8px;align-items:center;padding:12px 16px;border-bottom:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1)}',
          '.da-group{display:flex;flex-wrap:wrap;gap:8px;align-items:center}',
          '.da-btn,.da-select,.da-input,.da-textarea{font:inherit;font-size:13px;border-radius:8px;border:1px solid var(--dsw-alias-border-l3);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);padding:6px 12px}',
          '.da-btn{cursor:pointer}',
          '.da-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}',
          '.da-btn:disabled,.da-select:disabled,.da-input:disabled,.da-textarea:disabled{opacity:.45;cursor:not-allowed}',
          '.da-btn-primary{background:var(--dsw-alias-brand-primary,var(--dsw-alias-state-business-primary));color:#fff;border-color:transparent}',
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
          '.da-step-title{font-size:13px;font-weight:600;margin-bottom:4px}',
          '.da-step-meta{font-size:12px;color:var(--dsw-alias-label-secondary);white-space:pre-wrap;word-break:break-word}',
          '.da-chart{border:1px solid var(--dsw-alias-border-l3);border-radius:8px;padding:10px;margin-bottom:12px;background:#fff}',
          '.da-chart-head{display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:space-between;margin-bottom:8px}',
          '.da-chart svg{max-width:100%;height:auto;display:block}',
          '.da-conclusion{border-left:3px solid #1F6B5C;padding:8px 10px;margin-bottom:8px;background:var(--dsw-alias-bg-layer-1);font-size:13px;line-height:1.55;white-space:pre-wrap}',
          '.da-chat-log{display:flex;flex-direction:column;gap:8px;max-height:280px;overflow:auto}',
          '.da-bubble{padding:8px 10px;border-radius:8px;font-size:13px;line-height:1.55;white-space:pre-wrap;word-break:break-word}',
          '.da-bubble[data-role=user]{background:var(--dsw-alias-bg-layer-2)}',
          '.da-bubble[data-role=assistant]{background:var(--dsw-alias-interactive-bg-active,var(--dsw-alias-bg-layer-2))}',
          '.da-compose{display:flex;flex-direction:column;gap:6px;padding-top:8px}',
          '.da-textarea{width:100%;min-height:64px;resize:vertical;box-sizing:border-box}',
          '.da-input{box-sizing:border-box}',
          '.da-hidden{position:absolute;width:1px;height:1px;opacity:0;pointer-events:none}',
          '.da-file{font-size:12px;color:var(--dsw-alias-label-secondary)}',
          '.da-warn{color:var(--dsw-alias-state-warn-primary);font-size:12px}',
          '.da-fallback{margin:12px 14px 0;padding:10px 12px;border:1px solid var(--dsw-alias-state-warn-primary,#c47a2c);border-left-width:4px;border-radius:8px;background:rgba(196,122,44,.10);color:var(--dsw-alias-label-primary);font-size:13px;line-height:1.55}',
          '.da-empty{padding:24px;text-align:center;color:var(--dsw-alias-label-tertiary);font-size:13px}',
          '@media (max-width:1100px){.da-main{grid-template-columns:1fr}}',
        ].join('');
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
        if (c.plotted && c.n && c.plotted < c.n) parts.push('绘制 ' + c.plotted + ' 点');
      } else if (c.nGroups !== undefined) {
        parts.push('分组数 ' + fmtNum(c.nGroups));
      }
      if (chart.series && chart.series.length && chart.type !== 'scatter' && chart.type !== 'hist') {
        parts.push(chart.series.map(pt => String(pt.x) + ': ' + fmtNum(pt.y)).slice(0, 12).join('；'));
      }
      return parts.join('，');
    }

    function bytesToBase64(bytes) {
      let binary = '';
      const chunk = 0x8000;
      for (let i = 0; i < bytes.length; i += chunk) binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
      return btoa(binary);
    }

    function DataAnalysisPage({ remote, t }) {
      useStyles();
      const fileRef = useRef(null);
      const [models, setModels] = useState([]);
      const [modelsStatus, setModelsStatus] = useState('loading');
      const [modelsError, setModelsError] = useState(null);
      const [selection, setSelection] = useState('');
      const [fileName, setFileName] = useState('');
      const [fileBase64, setFileBase64] = useState(null);
      const [encoding, setEncoding] = useState('');
      const [encodings, setEncodings] = useState(['UTF-8', 'GBK', 'GB18030', 'GB2312', 'Big5', 'ISO-8859-1']);
      const [sheetName, setSheetName] = useState('');
      const [sheetNames, setSheetNames] = useState([]);
      const [preview, setPreview] = useState(null);
      const [question, setQuestion] = useState('');
      const [busy, setBusy] = useState(false);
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

      const selected = useMemo(() => models.find(m => m.key === selection) || null, [models, selection]);
      const canAnalyze = Boolean(fileBase64 && selected && preview && !busy);

      const loadModels = useCallback(async () => {
        setModelsStatus('loading');
        setModelsError(null);
        try {
          if (!remote.models || typeof remote.models.catalog !== 'function') {
            throw new Error('当前 dsh 不支持 remote.models.catalog()，本插件仅支持新版 dsh（≥0.2.3-alpha.3 / 本机 0.3.0-alpha.1）');
          }
          const result = await remote.models.catalog();
          if (!result.ok) throw new Error((result.error && result.error.message) || t('modelLoadError'));
          const catalog = result.value;
          const options = [];
          for (const group of catalog.groups || []) {
            for (const model of group.models || []) {
              options.push({
                key: group.id + '::' + model.id,
                provider: group.id,
                model: model.id,
                label: (group.name || group.id) + ' / ' + (model.name || model.id),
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
            }),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok || data.ok !== true) throw new Error(data.message || t('statusError'));
          setPreview(data);
          if (data.encoding) setEncoding(data.encoding);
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
      }, [fileBase64, fileName, encoding, sheetName, t]);

      const onPickFile = useCallback(async (ev) => {
        const file = ev.target.files && ev.target.files[0];
        ev.target.value = '';
        if (!file) return;
        const buf = await file.arrayBuffer();
        const bytes = new Uint8Array(buf);
        setFileName(file.name);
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
        setStatus({ tone: 'muted', text: t('statusPreview') });
      }, [t]);

      useEffect(() => {
        if (fileBase64 && fileName) void runPreview({ encoding: encoding || undefined });
        // only auto-preview when file changes
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [fileBase64, fileName]);

      const runAnalyze = useCallback(async () => {
        if (!canAnalyze) return;
        setBusy(true);
        setStatus({ tone: 'muted', text: t('analyzing') });
        try {
          const res = await fetch(ANALYZE_ROUTE, {
            method: 'POST', credentials: 'include',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              fileBase64,
              fileName,
              encoding: encoding || undefined,
              sheetName: sheetName || undefined,
              provider: selected.provider,
              model: selected.model,
              question,
              sessionId: sessionId || undefined,
            }),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok || data.ok !== true) throw new Error(data.message || t('statusError'));
          setSessionId(data.sessionId);
          setSteps(data.steps || []);
          setCharts(data.charts || []);
          setChartVersions(data.chartVersions || {});
          setConclusions(data.conclusions || []);
          setProfile(data.profile || null);
          setFallbackNotice(data.usedFallback ? (data.fallbackNotice || '注意：本次结果没有经过模型分析，由插件根据计算结果自动生成。') : null);
          setViewVersion({});
          if (data.reply) setChat([{ id: 'sys-reply', role: 'assistant', content: data.reply, createdAt: new Date().toISOString() }]);
          setStatus(data.usedFallback ? { tone: 'warn', text: '已生成结果，但未经模型分析（插件自动生成）' } : { tone: 'success', text: t('statusDone') });
        } catch (error) {
          setStatus({ tone: 'error', text: error instanceof Error ? error.message : String(error) });
        } finally {
          setBusy(false);
        }
      }, [canAnalyze, fileBase64, fileName, encoding, sheetName, selected, question, sessionId, t]);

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
              question: q,
              history: chat.map(m => ({ role: m.role, content: m.content })),
            }),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok || data.ok !== true) throw new Error(data.message || t('statusError'));
          if (data.message) setChat(prev => [...prev, data.message]);
          if (data.charts) setCharts(data.charts);
          if (data.chartVersions) setChartVersions(data.chartVersions);
        } catch (error) {
          setChat(prev => [...prev, { id: 'e-' + Date.now(), role: 'assistant', content: error instanceof Error ? error.message : String(error), createdAt: new Date().toISOString() }]);
        } finally {
          setChatBusy(false);
        }
      }, [sessionId, selected, chatInput, chatBusy, chat, t]);

      const chartForView = (chart) => {
        const versions = chartVersions[chart.id] || [chart];
        const want = viewVersion[chart.id] || chart.version || versions.length;
        return versions.find(v => v.version === want) || versions[versions.length - 1] || chart;
      };

      return h('div', { className: 'da-root' },
        h('div', { className: 'da-toolbar' },
          h('div', { className: 'da-group' },
            h('input', { ref: fileRef, className: 'da-hidden', type: 'file', accept: '.csv,.tsv,.txt,.xlsx,.xls,.xlsm', onChange: (e) => void onPickFile(e) }),
            h('button', { type: 'button', className: 'da-btn', onClick: () => fileRef.current && fileRef.current.click(), disabled: busy }, t('chooseFile')),
            h('span', { className: 'da-file' }, fileName || t('noFile')),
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
          preview && preview.kind !== 'excel' ? h('div', { className: 'da-group' },
            h('label', { className: 'da-file' }, t('encoding')),
            h('select', {
              className: 'da-select', value: encoding || '', disabled: busy,
              onChange: (e) => setEncoding(e.target.value),
            }, encodings.map(enc => h('option', { key: enc, value: enc }, enc))),
            h('button', { type: 'button', className: 'da-btn', disabled: busy || !fileBase64, onClick: () => void runPreview({ encoding }) }, t('repreview')),
          ) : null,
          sheetNames.length ? h('div', { className: 'da-group' },
            h('label', { className: 'da-file' }, t('sheet')),
            h('select', {
              className: 'da-select', value: sheetName, disabled: busy,
              onChange: (e) => { setSheetName(e.target.value); void runPreview({ sheetName: e.target.value }); },
            }, sheetNames.map(s => h('option', { key: s, value: s }, s))),
          ) : null,
          h('button', { type: 'button', className: 'da-btn da-btn-primary', disabled: !canAnalyze, onClick: () => void runAnalyze() }, busy ? t('analyzing') : t('confirmAnalyze')),
          h('span', { className: 'da-status', 'data-tone': status.tone }, status.text),
          modelsError ? h('span', { className: 'da-status', 'data-tone': 'error' }, modelsError) : null,
        ),
        h('div', { className: 'da-toolbar' },
          h('input', {
            className: 'da-input', style: { flex: 1, minWidth: 240 },
            placeholder: t('questionPlaceholder'), value: question, disabled: busy,
            onChange: (e) => setQuestion(e.target.value),
          }),
          h('span', { className: 'da-file' }, t('questionHint')),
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
                ),
              ),
            ),
            fallbackNotice ? h('div', { className: 'da-fallback', role: 'alert' }, fallbackNotice) : null,
            h('div', { className: 'da-section' },
              h('div', { className: 'da-h' }, t('stepsTitle')),
              h('div', { className: 'da-b' },
                !steps.length ? h('div', { className: 'da-empty' }, '分析后将展示步骤、方法与结果') :
                steps.map(step => h('div', { key: step.id, className: 'da-step' },
                  h('div', { className: 'da-step-title' }, step.title),
                  h('div', { className: 'da-step-meta' },
                    step.method ? ('方法：' + step.method + '\n') : '',
                    step.rationale ? ('理由：' + step.rationale + '\n') : '',
                    step.resultSummary ? ('结果：' + step.resultSummary) : '',
                  ),
                )),
              ),
            ),
            h('div', { className: 'da-section' },
              h('div', { className: 'da-h' }, t('conclusionsTitle')),
              h('div', { className: 'da-b' },
                !conclusions.length ? h('div', { className: 'da-empty' }, '结论将显示在这里') :
                conclusions.map((c, i) => h('div', { key: c.id || i, className: 'da-conclusion' },
                  c.text,
                  c.basedOn && c.basedOn.length ? h('div', { className: 'da-file' }, '依据：' + (Array.isArray(c.basedOn) ? c.basedOn.join(', ') : String(c.basedOn))) : null,
                )),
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
                  return h('div', { key: chart.id, className: 'da-chart' },
                    h('div', { className: 'da-chart-head' },
                      h('div', null,
                        h('strong', null, shown.title || chart.title),
                        h('div', { className: 'da-file' }, (shown.type || '') + ' · v' + (shown.version || 1)),
                      ),
                      versions.length > 1 ? h('select', {
                        className: 'da-select',
                        value: String(viewVersion[chart.id] || shown.version || versions.length),
                        onChange: (e) => setViewVersion(v => ({ ...v, [chart.id]: Number(e.target.value) })),
                      }, versions.map(v => h('option', { key: v.version, value: v.version }, t('version') + ' ' + v.version))) : null,
                    ),
                    shown.error ? h('div', { className: 'da-status', 'data-tone': 'error' }, shown.error) :
                    shown.svg ? h('div', { dangerouslySetInnerHTML: { __html: shown.svg } }) : null,
                    shown.note ? h('div', { className: 'da-file' }, shown.note) : null,
                    shown.computed ? h('div', { className: 'da-file' }, describeComputed(shown)) : null,
                  );
                }),
              ),
            ),
            h('div', { className: 'da-section' },
              h('div', { className: 'da-h' }, t('chatTitle')),
              h('div', { className: 'da-b' },
                h('div', { className: 'da-chat-log' },
                  chat.map(m => h('div', { key: m.id, className: 'da-bubble', 'data-role': m.role }, m.content)),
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
      );
    }

    return {
      inject: ['slots', 'locale', 'layout', 'remote', 'remote.models'],
      apply(ctx) {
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
      },
    };
  },
});

