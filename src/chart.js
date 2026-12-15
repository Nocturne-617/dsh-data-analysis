/**
 * 图表显示：静态 SVG。
 *
 * 图和 matplotlib 一样是一次性画好的死图——没有 hover、没有缩放、没有图例筛选。
 * SVG 由宿主用 svg.js 生成（纯字符串，不依赖 DOM），前端只负责把它插进页面、
 * 以及在导出时把 CSS 变量换成实际颜色再栅格化成 PNG。
 *
 * 这样做的取舍写在 DETAIL.md 里：想知道某个点的具体数值，直接开一句临时对话问模型，
 * 比在几万个点上找悬停点更省事；换来的是几万点也能一次画完、客户端不用带图表库。
 */

import React from 'react'

// 与宿主 index.js 的 CHART_PATH 对应（相对同源接口根，宿主注入的页面按 /api 起算）
const CHART_ROUTE = 'api/data-analysis/session/chart'

/** 宿主 svg.js 支持的默认画布，宽高比固定，前端按容器宽度等比缩放 */
const DEFAULT_WIDTH = 880
const DEFAULT_HEIGHTS = { heatmap: 460 }

export function hasChartData(chart) {
  if (!chart) return false
  if (Array.isArray(chart.groups) && chart.groups.length) return true
  if (Array.isArray(chart.multi) && chart.multi.length) return true
  return Array.isArray(chart.series) && chart.series.length > 0
}

export function chartHeight(chart, width) {
  const h = DEFAULT_HEIGHTS[(chart && chart.type) || ''] || 380
  const w = width || DEFAULT_WIDTH
  return Math.round((h / DEFAULT_WIDTH) * w)
}

/** 取色主题：宿主只认 light / dark，具体色值放在宿主，避免两边各维护一份 */
export function readTheme(el) {
  const node = el && el.nodeType === 1 ? el : (typeof document !== 'undefined' ? document.body : null)
  if (!node || typeof window === 'undefined' || !window.getComputedStyle) return 'light'
  try {
    const cs = window.getComputedStyle(node)
    const fg = parseColor(cs.color)
    if (!fg) return 'light'
    // 文字是浅色的界面就是深色主题（容器背景多半是透明的，判文字更可靠）
    const lum = 0.299 * fg[0] + 0.587 * fg[1] + 0.114 * fg[2]
    return lum > 150 ? 'dark' : 'light'
  } catch {
    return 'light'
  }
}

function parseColor(value) {
  const text = String(value || '').trim()
  const m = /^rgba?\(([^)]+)\)$/i.exec(text)
  if (!m) return null
  const parts = m[1].split(/[,/\s]+/).filter(Boolean).map(Number)
  if (parts.length < 3 || parts.some(n => !Number.isFinite(n))) return null
  if (parts.length >= 4 && parts[3] === 0) return null
  return parts.slice(0, 3)
}

export function chartSvgUrl({ sessionId, chartId, version, width, theme }) {
  const params = new URLSearchParams()
  params.set('id', String(sessionId || ''))
  params.set('chart', String(chartId || ''))
  if (version !== undefined && version !== null && version !== '') params.set('v', String(version))
  params.set('w', String(Math.round(width || DEFAULT_WIDTH)))
  // theme 为空 → 宿主保留 CSS 变量，页面内深浅色自动跟随，不用重画
  if (theme) params.set('theme', theme)
  return CHART_ROUTE + '?' + params.toString()
}

/** 取一张图的 SVG 文本；theme 传了就是「写死颜色」的版本（导出用） */
export async function fetchChartSvg(opts) {
  const url = chartSvgUrl(opts || {})
  const res = await fetch(url, { credentials: 'include' })
  if (!res.ok) {
    const detail = await res.json().catch(() => null)
    throw new Error((detail && (detail.message || detail.error)) || ('图表加载失败（HTTP ' + res.status + '）'))
  }
  const text = await res.text()
  if (!/^\s*<svg[\s>]/i.test(text)) throw new Error('图表数据格式异常')
  return text
}

function download(href, filename) {
  const a = document.createElement('a')
  a.href = href
  a.download = filename
  a.rel = 'noopener'
  document.body.appendChild(a)
  a.click()
  a.remove()
}

function svgBlobUrl(markup) {
  const blob = new Blob([markup], { type: 'image/svg+xml;charset=utf-8' })
  return URL.createObjectURL(blob)
}

function rasterize(markup, pixelRatio) {
  return new Promise((resolve, reject) => {
    const url = svgBlobUrl(markup)
    const img = new Image()
    img.onload = () => {
      try {
        const ratio = pixelRatio || 1
        const width = Math.max(1, Math.round((img.naturalWidth || img.width || DEFAULT_WIDTH) * ratio))
        const height = Math.max(1, Math.round((img.naturalHeight || img.height || 380) * ratio))
        const canvas = document.createElement('canvas')
        canvas.width = width
        canvas.height = height
        const c2d = canvas.getContext('2d')
        if (!c2d) throw new Error('无法创建画布')
        c2d.drawImage(img, 0, 0, width, height)
        resolve(canvas.toDataURL('image/png'))
      } catch (error) {
        reject(error)
      } finally {
        URL.revokeObjectURL(url)
      }
    }
    img.onerror = () => {
      URL.revokeObjectURL(url)
      reject(new Error('图表栅格化失败'))
    }
    img.src = url
  })
}

/** 判断一段 data URL 是不是真 PNG（base64 头三个字节 89 50 4E） */
function isPngDataUrl(url) {
  return typeof url === 'string'
    && url.startsWith('data:image/png;base64,')
    && url.slice('data:image/png;base64,'.length).startsWith('iVBORw0K')
}

/** 给导出包用：只取真 PNG 的 dataURL，失败返回 null（不触发下载） */
export async function chartPngDataUrl(opts, pixelRatio = 2) {
  try {
    const markup = await fetchChartSvg({ ...opts, theme: (opts && opts.theme) || 'light' })
    const png = await rasterize(markup, pixelRatio)
    return isPngDataUrl(png) ? png : null
  } catch {
    return null
  }
}

export async function exportPng(opts, name) {
  const dataUrl = await chartPngDataUrl(opts, 2)
  if (!dataUrl) return false
  download(dataUrl, (name || 'chart') + '.png')
  return true
}

/** 导出 SVG 也写死颜色：拿到的文件在别的软件里打开才不会一片空白 */
export async function exportSvg(opts, name) {
  try {
    const markup = await fetchChartSvg({ ...opts, theme: (opts && opts.theme) || 'light' })
    const url = svgBlobUrl(markup)
    download(url, (name || 'chart') + '.svg')
    setTimeout(() => URL.revokeObjectURL(url), 5000)
    return true
  } catch {
    return false
  }
}

/**
 * 图表现身：拉一次 SVG 插进 DOM。尺寸变化时隔一段再拉，
 * 因为轴标签抽稀、留白都跟宽度有关，纯 CSS 缩放会让文字过小。
 */
export function ChartView({ sessionId, chartId, version, chart, width: fixedWidth, onState }) {
  const boxRef = React.useRef(null)
  const [markup, setMarkup] = React.useState('')
  const [error, setError] = React.useState(null)
  const [width, setWidth] = React.useState(fixedWidth || DEFAULT_WIDTH)

  React.useEffect(() => {
    const el = boxRef.current
    if (!el || typeof ResizeObserver === 'undefined') return undefined
    let timer = 0
    const observer = new ResizeObserver(() => {
      const next = Math.round((el.clientWidth || DEFAULT_WIDTH) / 40) * 40
      if (next < 320) return
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => setWidth(prev => (Math.abs(prev - next) >= 40 ? next : prev)), 160)
    })
    observer.observe(el)
    return () => {
      observer.disconnect()
      if (timer) clearTimeout(timer)
    }
  }, [])

  React.useEffect(() => {
    if (!sessionId || !chartId) return undefined
    let alive = true
    setError(null)
    fetchChartSvg({ sessionId, chartId, version, width })
      .then((svg) => { if (alive) { setMarkup(svg); if (onState) onState({ ready: true }) } })
      .catch((err) => {
        if (!alive) return
        setError(err instanceof Error ? err.message : String(err))
        if (onState) onState({ ready: false })
      })
    return () => { alive = false }
  }, [sessionId, chartId, version, width, onState])

  return React.createElement('div', {
    ref: boxRef,
    className: 'da-svg-box',
    style: { minHeight: '120px' },
  },
    error
      ? React.createElement('div', { className: 'da-status', 'data-tone': 'error' }, error)
      : React.createElement('div', {
        // SVG 是本插件宿主自己生成的纯字符串，不含脚本与事件属性，直接插入即可
        dangerouslySetInnerHTML: { __html: markup || '' },
        'aria-busy': markup ? 'false' : 'true',
      }),
  )
}

export { CHART_ROUTE, DEFAULT_WIDTH }