# 内置 SheetJS（xlsx 0.20.3）

这里放的是 SheetJS 社区版 0.20.3 的 ESM 单文件构建，**不通过 npm 依赖安装**，而是随插件一起分发。

## 为什么内置

SheetJS 从 0.19 起不再发布到 npm 官方源，新版本只能从 `https://cdn.sheetjs.com` 下载 tarball。如果写进 `dependencies`，包管理器会把它当成 URL（exotic）依赖：

- npm：能装，但 `package-lock.json` 里是 URL，装到别处要能访问该 CDN；
- pnpm：默认 `blockExoticSubdeps=true` 时直接拒绝，报 `ERR_PNPM_EXOTIC_SUBDEP`，插件装不上。

这是真会撞到的安装报错。插件只需要读 xlsx/xls/xlsm，用不到 SheetJS 的写文件能力，为它引入一条无法在任何包管理器下稳定安装的依赖不合算，所以改成内置：

- 不新增任何依赖协议（`dependencies` 现在全是 registry 包）；
- 版本固定，解析行为不会随上游升级漂移；
- 缺点是仓库多约 0.5 MB，且升级要手动替换文件。

## 来源与校验

| 项 | 值 |
|---|---|
| 版本 | 0.20.3（社区版） |
| 文件 | `xlsx.mjs`（ESM 单文件构建，无任何 bare import，Node 直接可用） |
| 来源 | `https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz` 内的 `xlsx.mjs` |
| 上游原文件 SHA-256 | `1A0FB062EE9781B13F6687371B202AAEFC53B6CE55B530C027E01F9C087B77DB`（984 KB） |
| 本目录文件 SHA-256 | `AF88C251D1C1D35497B3A3CF894D6BED6BF7AC25253A1E9F4EC2E66F79BD70DB`（491 KB，压缩后；重新生成会变，用 `Get-FileHash xlsx.mjs -Algorithm SHA256` 取当前值） |
| 许可证 | Apache-2.0，见同目录 `LICENSE` |

## 为什么是压缩过的

上游单文件是**未压缩**构建，984 KB；插件只用它读表（xlsx / xls / xlsm），其余代码（写文件、ODS/Number/HTML 导出、codepage 表格等）大部分走不到但仍在文件里。用 esbuild 做一次 bundle + minify 后是 **491 KB**，行为不变：

```powershell
# 在仓库根目录执行
npx esbuild vendor/xlsx-0.20.3/xlsx.mjs --bundle --format=esm --minify --outfile="$env:TEMP/xlsx.min.mjs"
Copy-Item "$env:TEMP/xlsx.min.mjs" vendor/xlsx-0.20.3/xlsx.mjs -Force
```

这只是压缩，**没有删功能、没有改逻辑**，所以仍然是一个自包含的 ESM 文件（无 bare import），升级时先取上游原文、再跑上面两步即可。

## 升级方式

1. 下载新版并解包：`https://cdn.sheetjs.com/xlsx-<版本>/xlsx-<版本>.tgz`
2. 用新包里的 `xlsx.mjs` 覆盖本目录，按上面「为什么是压缩过的」再压缩一次
3. 更新本文件的版本号与两个 SHA-256（`Get-FileHash xlsx.mjs -Algorithm SHA256`）
4. 重跑 `node verify-xlsx.mjs`（5 项：版本、日期输出为 ISO、空值、多工作表、CSV 不回归）与 Excel 相关回归；再手工解析一次 `samples/sample.xlsx`、一个现造的 6000 行 xlsx、一个 biff8 `.xls`，确认日期、空值、多工作表、旧二进制格式都还对

不要为了「省事」把它换回 `dependencies` 里的 URL 依赖，也不要换成 npm 上的 `xlsx@0.18.5`——那个版本有未修复的原型污染与 ReDoS 问题，当初升级到 0.20.3 就是为了这些。