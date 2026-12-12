# 内容包规范 v1

一个包 = 一本（或一套）能离线读的书。客户端只认这个格式，不认具体出版社。

## 1. 文件结构

```
demo-pack.razp                 # 其实就是 zip，改个后缀
├── www/                       # 可选：网页层覆盖（热更用，见 §5）
│   ├── index.html
│   └── …
├── book.json                  # 必填：书目 + 句子表
├── api/
│   ├── pdf/demo-01.pdf        # 正文（PDF 路线）
│   ├── epub/demo-01.epub      # 正文（EPUB 路线，二选一）
│   └── audio/demo.wav         # 整本音频
└── covers/demo-01.webp        # 可选：封面
```

约定：

- 所有路径都是**包内绝对路径**（以 `/` 开头），客户端解包后挂到站点根。
- 正文二选一：`api/pdf/<book_id>.pdf` 或 `api/epub/<book_id>.epub`。
- 音频可以是 `wav / m4a / mp3`；推荐 `m4a (AAC 64–96 kbps)`。

## 2. book.json

```json
{
  "version": 1,
  "book": {
    "book_id": "demo-01",
    "title": "Mia and the Red Kite",
    "level": "DEMO",
    "page_count": 3,
    "pdf": "/api/pdf/demo-01.pdf",
    "pages": [
      { "n": 1, "sentences": ["Mia found a red kite in the grass.", "…"], "lines": ["见 §2.1"] }
    ],
    "audio": {
      "whole_book": { "url": "/api/audio/demo.wav", "duration": 39.8 },
      "sentences": [
        { "page": 1, "start": 0.0,   "end": 3.054, "text": "Mia found a red kite in the grass." },
        { "page": 1, "start": 3.404, "end": 6.638, "text": "The kite had a long, bright tail." }
      ]
    }
  }
}
```

字段说明：

| 字段 | 必填 | 说明 |
|---|---|---|
| `book.page_count` | 是 | 页数，与 `pages[]` 长度一致 |
| `book.pdf` | PDF 路线必填 | 正文路径，如 `/api/pdf/demo-01.pdf`；缺省按 `/api/pdf/<book_id>.pdf` 猜 |
| `book.pages[].sentences` | 是 | 每页的句子文本，顺序即朗读顺序 |
| `book.pages[].lines` | 否 | 该页的行表（见 §2.1），有它才能点页面上任意位置命中句子 |
| `audio.whole_book.url` | 是 | 整本音频（**不是**每句一个文件，见 §3） |
| `audio.whole_book.duration` | 否 | 秒；缺省由客户端从媒体元数据取 |
| `audio.sentences[].page` | 是 | 1 起 |
| `audio.sentences[].start/end` | 是 | 秒，三位小数；`end` 是截断点 |
| `audio.sentences[].text` | 否 | 便于做「按文本找句子」，也方便人工校对 |

**硬约束**：`sentences[]` 的顺序必须与 `pages[].sentences` 的拼接顺序一致；同一页内 `start` 递增。
`end - start` 建议 ≥ 0.8s，句子间留 0.2–0.4s 静音，客户端会在 `end - 0.28s` 处收尾。

### 2.1 行表：让「点哪儿」变成「播哪句」

PDF 里只有字形，没有句子。要让手指落在第三行也能准确播出第三句，包必须自带一份**行表**：
每页若干行，每行记一个外接框和它包含的词框，坐标**归一化到 0..1**（相对页面宽高），
这样同一份数据在手机、平板和桌面浏览器上都能直接乘上画布尺寸使用。

```json
{
  "n": 1,
  "sentences": ["Mia found a red kite in the grass.", "The kite had a long, bright tail."],
  "lines": [
    { "t": "Page 1", "b": [0.12, 0.097, 0.18, 0.118], "w": [] },
    { "t": "Mia found a red kite in the grass.",
      "b": [0.11765, 0.19433, 0.77093, 0.21275],
      "w": [["Mia", 0.11765, 0.14706], ["found", 0.15147, 0.19608], ["a", 0.20049, 0.20686]] }
  ]
}
```

| 字段 | 说明 |
|---|---|
| `t` | 这一行在 PDF 里的文字（可用来对句、兜底显示） |
| `b` | 行外接框 `[x0, y0, x1, y1]`，0..1，页面左上为原点 |
| `w` | 词级框 `[词, x0, x1]`；纵向沿用的 `b`，够做单词点读与高亮 |

客户端拿 `linesGeometry()` 把这页的行表与句子表对齐（同一页内按顺序把行并成句，再算句子外接框），
点击时先 `sentenceAtPoint()` 精确命中，偏了就用 `sentenceNear(rows, point, 0.03)` 兜到最近一句，
再 `engine.play(sentence.start, sentence.end)`。行表由 `tools/make_demo_pack.py` 用 PyMuPDF
`get_text("words")` 按 `(block, line)` 聚合生成，不需要人工标注。**缺行表时**客户端退化为「按句子顺序列表点读」，仍能读，但点页面上不命中。

## 3. 为什么是「整本一个音频文件」

反面做法是每句一个 mp3。三个问题：

1. 一次翻开一页要发 4–8 个请求，弱网/WebView 桥下每个 100 ms 起，起播就慢；
2. 句子边界和真实语音对齐只能靠「文件时长」，改一个字就得重切全部文件；
3. 点读跳句时浏览器要重新建流，播放器状态全丢。

整本一个文件 + 句子表，客户端可以把整个文件取回本地（blob），之后所有 seek 都是本地操作。
代价是首次进书要多花一次下载；在 3 MB / 100 ms 级局域网里约 1–2 秒，且发生在「翻到有声音的页之前」。

**m4a 的坑**：`moov` atom 可能在文件尾。客户端要么先取尾部 64 KB 解析，要么直接整本取回；只按顺序下载头部会拿到 0 时长。

## 4. 索引（多包）

一个级别的包列表放在 `index.json`：

```json
{
  "version": 95,
  "packs": [
    {
      "pack_id": "demo",
      "level": "DEMO",
      "name": "Demo pack (original text)",
      "version": "1",
      "bytes": 2476032,
      "url": "/demo-pack.razp",
      "sha256": "f3968e78…b269cc46"
    }
  ]
}
```

- `index.version` 单调递增；客户端只在**更大**时才拉新索引。
- `packs[].version` 是包自身版本（字符串，允许 `1.2`）。
- `sha256` 必填：下载完先校验再解包，避免半包上线。
- 同一 `pack_id` 的旧包保留一份，作为回滚点。

## 5. 热更（www 覆盖层）

`www/` 里的文件在客户端覆盖到站点根，**只覆盖、不删除**。这样：

- 改一行前端代码不用重发整包；
- 包体积小（本例 17 个文件、~120 KB）；
- 出问题回滚 = 换回上一版 `www` zip。

规则：

1. 覆盖层自己也带 `version` 标记（如 `www/web-version.json`），客户端据此判断是否需要更新；
2. 覆盖层里**不放内容**（书、音频、封面），只放宽高、样式、脚本；
3. 更新只在冷启动或显式「检查更新」时应用，避免运行中脚本被替换。

## 6. 进度与统计

不属于包，属于客户端本地存储，但约定 key 便于跨设备同步：

| key | 值 |
|---|---|
| `progress:<book_id>` | `{ "page": 7, "at": 1734000000 }` |
| `score:<book_id>` | 每页得分、是否读完 |
| `pending:<book_id>` | 未同步的进度快照（离线队列） |

只存页码与分数，不存任何正文/音频，便于安全同步。

## 7. 生成你自己的包

参考 `tools/make_demo_pack.py`：

1. 准备正文（PDF 或 EPUB）与整本音频；
2. 逐句切分音频，记录每句 `start/end`（本仓库用「逐句合成后拼接」，所以边界精确到样本）；
3. 写 `book.json`；
4. `zip` 打包，命名 `<name>.razp`；
5. 在 `index.json` 里登记，附 `bytes` 与 `sha256`。

如果你手上是已经录好的整本音频，切句可以用强制对齐（MFA / wav2vec2），把词级时间戳聚合成句边界；本仓库不附带这套工具链，因为它的输入输出与具体出版社的音源强相关。
