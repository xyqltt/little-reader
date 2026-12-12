# 第三方组件

| 组件 | 版本/位置 | 许可 | 用途 | 改动 |
|---|---|---|---|---|
| pdf.js | `app/vendor/pdfjs/pdf.mjs`、`pdf.worker.mjs` | Apache-2.0 | PDF 渲染与文本层 | 原样拷贝，未修改 |

## 未包含

- 任何商业读物、配套音频、封面、词库音源。
- 任何 `*.razp` 内容包（`.gitignore` 已排除）。
- 任何来自第三方 APK 的资源（图标、字体、字符串表）。

## 生成内容

`dist/demo.razp` 与 `dist/site/` 由 `tools/make_demo_pack.py` 现场生成：
- 文本：作者原创，CC0。
- 语音：Windows SAPI 语音合成，不含真人录音。