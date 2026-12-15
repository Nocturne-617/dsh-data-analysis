/**
 * 极简 Markdown 渲染器（无第三方依赖）。
 *
 * 为什么自己写而不是装 marked / markdown-it：
 *   1. 模型输出要进 DOM，但内容是「别人写的文本」。用 innerHTML 就得再配一套 sanitizer，
 *      而构造 React 元素天然不会被注入脚本；这里只认白名单语法，链接也限定 http(s)/mailto。
 *   2. 需要的语法面很窄：标题、列表、粗斜体、行内代码、代码块、引用、分隔线、表格。
 * 表格是重点——宿主的「数据剖析」就是用 markdown 表格给出的，靠 pre-wrap 显示会变成一坨 `|`。
 */
import React from 'react'

const SAFE_HREF = /^(https?:\/\/|mailto:)/i

function renderInline(text, keyBase) {
  const tokens = String(text).split(/(`[^`]+`|\*\*[^*]+\*\*|(?<!\*)\*[^*\n]+\*(?!\*)|\[[^\]]*\]\([^)\s]+\))/g)
  const out = []
  tokens.forEach((token, i) => {
    if (!token) return
    const key = keyBase + '-i' + i
    if (/^`[^`]+`$/.test(token)) {
      out.push(React.createElement('code', { key, className: 'da-md-code' }, token.slice(1, -1)))
      return
    }
    if (/^\*\*[^*]+\*\*$/.test(token)) {
      out.push(React.createElement('strong', { key }, token.slice(2, -2)))
      return
    }
    if (/^\*[^*\n]+\*$/.test(token)) {
      out.push(React.createElement('em', { key }, token.slice(1, -1)))
      return
    }
    const link = /^\[([^\]]*)\]\(([^)\s]+)\)$/.exec(token)
    if (link) {
      if (SAFE_HREF.test(link[2])) {
        out.push(React.createElement('a', { key, href: link[2], target: '_blank', rel: 'noreferrer noopener' }, link[1] || link[2]))
      } else {
        out.push(link[1] || link[2])
      }
      return
    }
    out.push(token)
  })
  return out
}

function splitRow(line) {
  let text = String(line).trim()
  if (text.startsWith('|')) text = text.slice(1)
  if (text.endsWith('|')) text = text.slice(0, -1)
  // 支持 `\|` 转义，避免单元格里出现竖线时被切碎
  return text.split(/(?<!\\)\|/).map(cell => cell.replace(/\\\|/g, '|').trim())
}

function isSeparator(line) {
  return /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(String(line))
}

function alignments(line) {
  return splitRow(line).map(cell => {
    const left = cell.startsWith(':')
    const right = cell.endsWith(':')
    if (left && right) return 'center'
    if (right) return 'right'
    if (left) return 'left'
    return null
  })
}

function startsBlock(line) {
  const text = String(line)
  return /^```/.test(text)
    || /^#{1,6}\s+/.test(text)
    || /^\s*>/.test(text)
    || /^\s*([-*_])\1{2,}\s*$/.test(text)
    || /^(\s*)([-*+]|\d+[.)])\s+/.test(text)
}

function parseBlocks(src) {
  const lines = String(src || '').replace(/\r\n?/g, '\n').split('\n')
  const blocks = []
  let i = 0
  let key = 0
  const nextKey = () => 'b' + (key += 1)

  while (i < lines.length) {
    const line = lines[i]

    if (!line.trim()) { i += 1; continue }

    // 代码块
    const fence = /^```\s*([A-Za-z0-9+#._-]*)\s*$/.exec(line)
    if (fence) {
      const body = []
      i += 1
      while (i < lines.length && !/^```\s*$/.test(lines[i])) { body.push(lines[i]); i += 1 }
      i += 1
      blocks.push(React.createElement('pre', { key: nextKey(), className: 'da-md-pre' },
        React.createElement('code', { className: fence[1] ? 'language-' + fence[1] : undefined }, body.join('\n'))))
      continue
    }

    // 表格：当前行含竖线，且下一行是分隔行
    if (line.includes('|') && i + 1 < lines.length && isSeparator(lines[i + 1])) {
      const header = splitRow(line)
      const aligns = alignments(lines[i + 1])
      const rows = []
      i += 2
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
        rows.push(splitRow(lines[i]))
        i += 1
      }
      const tableKey = nextKey()
      blocks.push(React.createElement('div', { key: tableKey, className: 'da-md-tablewrap' },
        React.createElement('table', { className: 'da-md-table' },
          React.createElement('thead', null,
            React.createElement('tr', null, header.map((cell, c) => React.createElement('th', {
              key: 'h' + c,
              style: aligns[c] ? { textAlign: aligns[c] } : undefined,
            }, renderInline(cell, tableKey + '-h' + c))))),
          React.createElement('tbody', null, rows.map((row, r) => React.createElement('tr', { key: 'r' + r },
            header.map((_, c) => React.createElement('td', {
              key: 'c' + c,
              style: aligns[c] ? { textAlign: aligns[c] } : undefined,
            }, renderInline(row[c] || '', tableKey + '-r' + r + 'c' + c)))))))))
      continue
    }

    // 标题
    const heading = /^(#{1,6})\s+(.*)$/.exec(line)
    if (heading) {
      const level = Math.min(6, heading[1].length)
      const tag = 'h' + level
      const hk = nextKey()
      blocks.push(React.createElement(tag, { key: hk, className: 'da-md-h' }, renderInline(heading[2], hk)))
      i += 1
      continue
    }

    // 分隔线
    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
      blocks.push(React.createElement('hr', { key: nextKey(), className: 'da-md-hr' }))
      i += 1
      continue
    }

    // 引用
    if (/^\s*>/.test(line)) {
      const body = []
      while (i < lines.length && /^\s*>/.test(lines[i])) {
        body.push(lines[i].replace(/^\s*>\s?/, ''))
        i += 1
      }
      const qk = nextKey()
      blocks.push(React.createElement('blockquote', { key: qk, className: 'da-md-quote' }, parseBlocks(body.join('\n'))))
      continue
    }

    // 列表（缩进 >= 2 视为下一层）
    const item = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line)
    if (item) {
      const ordered = /\d/.test(item[2])
      const entries = []
      while (i < lines.length) {
        const m = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(lines[i])
        if (m) {
          entries.push({ indent: m[1].replace(/\t/g, '  ').length, text: m[3] })
          i += 1
          continue
        }
        // 缩进的续行接到上一条，不当成新段落
        if (entries.length && /^\s{2,}\S/.test(lines[i]) && !startsBlock(lines[i])) {
          entries[entries.length - 1].text += ' ' + lines[i].trim()
          i += 1
          continue
        }
        break
      }
      const listKey = nextKey()
      const renderEntries = (list, keyPrefix) => {
        const base = Math.min(...list.map(e => e.indent))
        const nodes = []
        for (let idx = 0; idx < list.length; idx += 1) {
          if (list[idx].indent > base) {
            const nested = []
            while (idx < list.length && list[idx].indent > base) { nested.push(list[idx]); idx += 1 }
            idx -= 1
            const nestedNode = renderEntries(nested, keyPrefix + '-s' + idx)
            if (nodes.length) {
              const lastIndex = nodes.length - 1
              const last = nodes[lastIndex]
              nodes[lastIndex] = React.cloneElement(last, { key: last.key },
                [...React.Children.toArray(last.props.children), nestedNode])
            } else {
              nodes.push(nestedNode)
            }
            continue
          }
          const entryKey = keyPrefix + '-' + idx
          nodes.push(React.createElement('li', { key: entryKey }, renderInline(list[idx].text, entryKey)))
        }
        return React.createElement(ordered ? 'ol' : 'ul', { key: keyPrefix, className: 'da-md-list' }, nodes)
      }
      blocks.push(renderEntries(entries, listKey))
      continue
    }

    // 段落：吃到空行为止
    const paragraph = []
    while (i < lines.length && lines[i].trim() && !startsBlock(lines[i])) {
      // 段落里遇到表格起始也要断开
      if (lines[i].includes('|') && i + 1 < lines.length && isSeparator(lines[i + 1])) break
      paragraph.push(lines[i].trim())
      i += 1
    }
    const pk = nextKey()
    blocks.push(React.createElement('p', { key: pk, className: 'da-md-p' }, renderInline(paragraph.join(' '), pk)))
  }

  return blocks
}

/** 把一段 markdown 文本渲染成 React 元素。空文本返回 null，方便 `cond ? el : null` 的写法。 */
export function Markdown({ text, className }) {
  const value = String(text || '')
  if (!value.trim()) return null
  return React.createElement('div', { className: 'da-md' + (className ? ' ' + className : '') }, parseBlocks(value))
}