/**
 * 把 src/client.js 打成 dsh 客户端可加载的 client.js。
 *
 * 产物形状与官方插件一致：
 *   window.__ModuleLoader__.load({ id, factory(require) { ... return module.exports } })
 * react 与 @deepseek-ai/* 必须 external —— 由宿主 loader 解析，打进产物会造成重复实例。
 * 第三方库（如需）则要打进来（安装流程 npm ci --omit=dev 不会装 devDependencies）。
 * 图表已经改为宿主侧生成 SVG（svg.js），客户端不再携带任何绘图库。
 *
 * 用法：node build.mjs          压缩构建
 *       node build.mjs --dev    不压缩，便于排查
 */
import { build } from 'esbuild'
import { readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = dirname(fileURLToPath(import.meta.url))
const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
const dev = process.argv.includes('--dev')

const result = await build({
  entryPoints: [join(root, 'src/client.js')],
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'browser',
  target: ['chrome110'],
  minify: !dev,
  sourcemap: false,
  legalComments: 'none',
  external: ['react', 'react-dom', '@deepseek-ai/*'],
  define: { 'process.env.NODE_ENV': dev ? '"development"' : '"production"' },
  logLevel: 'warning',
})

const code = result.outputFiles[0].text
const wrapped = `/* 由 build.mjs 从 src/client.js 生成，请勿直接编辑本文件。 */
window.__ModuleLoader__.load({
  id: ${JSON.stringify(pkg.name)},
  factory(require) {
    var module = { exports: {} };
    var exports = module.exports;
${code}
    return module.exports;
  },
});
`

await writeFile(join(root, 'client.js'), wrapped, 'utf8')
const kb = (Buffer.byteLength(wrapped) / 1024).toFixed(0)
console.log('client.js 已生成：' + kb + ' KB' + (dev ? '（未压缩）' : ''))
