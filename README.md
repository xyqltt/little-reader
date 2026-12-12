# little-reader

**一个能装自己内容的离线分级阅读器。** 整本音频、句子级点读、进度只存本机。
仓库里只有代码和公开领域（public domain）示例内容，不含任何受版权保护的读物。

## 能干什么

- **整本音频 + 句子级播放**：点一句就播这一句，用 `end` 精确截断，不会读到下一句去。
- **点页面上任意位置**：包自带归一化行表，手指落在哪句就播哪句（`sentenceAtPoint` 精确命中，偏 3% 内兜到最近一句），单词也能单独取到。
- **点读不卡**：进书时把整本音频一次性取回成本地 blob，之后每次点读都是 0 次音频请求（本地实测：1.7 MB 音频，起播 0.2–0.4 s，含解码启动）。
- **离线包**：一本书 = 一个包（PDF/EPUB + 音频 + 句子表），装在本地，不联网也能读。
- **包热更**：只覆盖网页层，`version` 递增，校验 `sha256`，旧包可回滚。
- **进度与计分本地化**：只记页码、分数和错词，可离线攒着，联网再同步。
- **生词没练完不计分**：词表是前置门，答错的词要答对两次才出复习队列。
- **跑在 WebView 里**：手机、平板、桌面浏览器都能跑，安卓壳只需一个 WebView + 静态文件服务。

## 快速开始

依赖：Python 3.10+（`pip install pymupdf requests websocket-client`）、Node 18+（只跑单测）、
Chromium 内核浏览器（Edge / Chrome，headless 回归用）。示例语音用 Windows SAPI 合成，**生成示例包这一步只在 Windows 上能跑**；
阅读器本身是纯前端，任何平台都能跑。

```bash
# 1. 生成示例包（需要 Windows SAPI 英文语音；只在 Windows 上跑）
python tools/make_demo_pack.py

# 2. 解出来起个静态服务
python tools/serve.py           # http://127.0.0.1:8799

# 3. 打开页面，点 PDF 上任意一句话

# 4. 回归检查（headless Edge：命中、截断、请求次数、翻页、流式兜底）
python tools/smoke_demo.py

# 5. 计分内核单测
node tools/test_scoring.mjs
```

生成的 `dist/demo.razp` 就是一个完整的内容包，`dist/site/` 是解包后的站点，可直接用任何静态服务器托管。

## 自带内容包（BYO pack）

本仓库**不提供、不指向、不引导**任何商业读物。示例内容由 `tools/make_demo_pack.py` 用公有领域文本 + 本机语音合成现场生成。

包格式见 [docs/pack-spec.md](docs/pack-spec.md)。一句话版本：

```
book.razp
├── www/                  # 可选的网页层覆盖（热更用）
├── book.json             # 书目 + 句子表 + 行表（点击命中用）
├── api/pdf/*.pdf         # 正文（或 api/epub/*.epub）
└── api/audio/*.wav|m4a   # 整本音频
```

## 目录

| 路径 | 作用 |
|---|---|
| `src/reader-audio.js` | 音频内核：预热、整本本地化、范围播放、终点截断 |
| `src/sentence-geometry.js` | 几何内核：行表→句子框、按点命中、词命中 |
| `src/scoring.js` | 计分内核：生词前置门、按页折算、错词两层复习队列 |
| `app/` | 示例阅读页：pdf.js 渲染真实页面 + 句子框覆盖层 + 点读高亮 |
| `tools/make_demo_pack.py` | 生成示例包（PDF + 语音 + 句子表 + zip） |
| `tools/serve.py` | 起静态服务（带 Range），模拟装好包之后的运行环境 |
| `tools/smoke_demo.py` | 回归：真鼠标点每句、验截断与请求数、翻页、流式兜底 |
| `tools/test_scoring.mjs` | 计分内核单测（node tools/test_scoring.mjs） |
| `docs/pack-spec.md` | 包规范 |
| `docs/scoring.md` | 计分与复习规则 |

## 许可

代码 MIT，见 [LICENSE](LICENSE)；第三方组件见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。
示例文本为作者原创并放弃权利（CC0），示例语音由本机语音合成生成。
