# 计分与复习规则

两句话版本：**词没练完，读书不计分；答错的词要答对两次才算会。**

代码在 [`src/scoring.js`](../src/scoring.js)，纯函数，不碰 DOM，也不需要框架。单测：`node tools/test_scoring.mjs`。

## 1. 前置门（gate）

生词表是**门槛**，不是加分项：

| 状态 | 正文页得分 |
|---|---|
| 生词表没练完 | 记 0 分，并在页记录上标 `blocked: true` |
| 生词表全部答过（答错也算答过） | 按正确率给分 |

为什么不用「练了才加倍」而是直接封顶：孩子会先翻书收分、再回头练词，前置门一开就形同虚设。
封成 0 分并留下 `blocked` 标记，界面还能说清「这页本来值 15 分，先把词练完」。

```js
import { emptyState, setGateWords, recordWordListAnswer, gateOpen } from './scoring.js';

const s = emptyState();
setGateWords(s, 10);                       // 本书生词 10 个
recordWordListAnswer(s, { correct: true }); // 每答一个调一次
gateOpen(s);                                // false → 10 个没答完
```

## 2. 正文计分

一页满分 `RULES.pagePoints`（15），按答对比例折算，四舍五入到整数。

- 同一页反复进**不重复计分**，只保留最好的一次；更差的重读既不加分也不扣分。
- 分数只从 `pages` 聚合出来，`state.score` 永远可由明细重算，不存两套真相。

```js
awardPage(s, 3, { correct: 4, total: 5 });   // → { points: 12, blocked: false, score: 27 }
bookScore(s);                                 // { earned, possible, pages, blocked }
```

## 3. 错词复习队列

| 事件 | 效果 |
|---|---|
| `missWord(s, 'kite')` | 层数置为 `RULES.layers`（默认 2），**不会**因为又错而变简单 |
| `hitWord(s, 'kite')` | 层数 −1，到 0 出库 |
| `dueWords(s)` | 按层数降序、再按最近出错时间，给出还要复习的词 |
| `pickRound(s, pool, n)` | 出题：待复习词优先，再补词库，同一轮不重复 |

出题顺序就是「玩着玩着把词记住」的实现：错过的词下一局一定先出现，答对两次才退出。

## 4. 状态结构

```json
{
  "gate":  { "total": 10, "attempted": 10, "correct": 8, "done": true },
  "words": { "kite": { "seen": 3, "wrong": 1, "right": 2, "layers": 0, "last": 1734000000000 } },
  "pages": { "3": { "correct": 4, "total": 5, "points": 12, "blocked": false, "at": 1734000000000 } },
  "score": 27
}
```

`loadState(storage, key)` / `saveState(storage, key, state)` 只是包一层 `localStorage`（读坏数据回退到空状态），
换 SQLite 或服务端只需替换这两个函数。

## 5. 边界

- 生词表 `total = 0`（本书没词表）时门永远不开 —— 这是有意的：没有词表就没有前置条件，调用方应跳过计分或自己给 `done: true`。
- 层数上限就是 `RULES.layers`；如果以后要做「间隔重复」，把 `layers` 换成到期时间即可，其余接口不变。
