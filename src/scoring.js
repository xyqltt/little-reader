/* Scoring kernel: when does reading count, and what does the reader owe a second look.
 *
 * Two rules, both learned the hard way in production:
 *
 *   1. A score is only worth something if the words behind it were practised first.
 *      The word list is a *gate*, not a bonus: until every word in the list has been
 *      answered, page scores are recorded as 0 and marked `blocked`, so a child who
 *      taps through the book does not collect points for free.
 *
 *   2. A word you got wrong is not done. It enters a review queue with a number of
 *      "layers" (needed correct answers). One right answer peels a layer off; only
 *      reaching zero releases the word. Anything still layered shows up first next
 *      round, so the game is also practice.
 *
 * Everything here is a pure function over a plain state object, so it can be unit
 * tested without a browser and stored anywhere (localStorage, SQLite, a server).
 */

export const RULES = {
  pagePoints: 15,        // 一页全对的分值
  gatePoints: 0,         // 前置门未开时记的分
  layers: 2,             // 首次答错要答对几次才出库
};

export function emptyState() {
  return {
    gate: { total: 0, attempted: 0, correct: 0, done: false },
    words: {},           // id -> { seen, wrong, right, layers, last }
    pages: {},           // n   -> { correct, total, points, blocked, at }
    score: 0,
  };
}

/* ------------------------------------------------------------------ gate --- */

export function setGateWords(state, total) {
  state.gate.total = Math.max(0, Number(total) || 0);
  state.gate.done = state.gate.total > 0 && state.gate.attempted >= state.gate.total;
  return state.gate;
}

/* Record one word-list answer. `correct` counts toward mastery, `attempted`
 * counts toward the gate — a wrong answer still moves the gate forward, it just
 * does not open it early. */
export function recordWordListAnswer(state, { correct }) {
  state.gate.attempted += 1;
  if (correct) state.gate.correct += 1;
  state.gate.done = state.gate.total > 0 && state.gate.attempted >= state.gate.total;
  return state.gate;
}

export const gateOpen = state => Boolean(state.gate.done);

/* --------------------------------------------------------------- scoring --- */

/* A page result only pays when the gate is open. `blocked` is kept on the record
 * so the UI can say "this page would have been worth 15, practise the words first"
 * instead of silently showing a zero. */
export function awardPage(state, page, { correct, total }) {
  total = Math.max(1, Number(total) || 1);
  correct = Math.min(total, Math.max(0, Number(correct) || 0));
  const full = correct === total;
  const open = gateOpen(state);
  const points = open ? Math.round(RULES.pagePoints * (correct / total)) : RULES.gatePoints;

  const previous = state.pages[page];
  const best = previous && previous.points > points ? previous.points : points;
  state.pages[page] = {
    correct, total,
    points: best,               // 同一页反复进不重复计分，只保留最好的一次
    blocked: !open,
    at: Date.now(),
  };
  state.score = Object.values(state.pages).reduce((sum, row) => sum + row.points, 0);
  return { ...state.pages[page], full, open, score: state.score };
}

export function bookScore(state) {
  const pages = Object.values(state.pages);
  const earned = pages.reduce((sum, row) => sum + row.points, 0);
  return {
    earned,
    possible: pages.length * RULES.pagePoints,
    pages: pages.length,
    blocked: pages.filter(row => row.blocked).length,
  };
}

/* ---------------------------------------------------------- review queue --- */

function touch(state, word) {
  const id = String(word);
  state.words[id] = state.words[id] || { seen: 0, wrong: 0, right: 0, layers: 0, last: 0 };
  state.words[id].last = Date.now();
  return state.words[id];
}

/* Wrong answer: the word goes back in with full layers (never fewer than it had,
 * so a word that was already relearning does not get easier by failing again). */
export function missWord(state, word) {
  const row = touch(state, word);
  row.seen += 1;
  row.wrong += 1;
  row.layers = Math.max(row.layers, RULES.layers);
  return row;
}

/* Right answer: peel one layer. Layers reach 0 → out of the queue. */
export function hitWord(state, word) {
  const row = touch(state, word);
  row.seen += 1;
  row.right += 1;
  row.layers = Math.max(0, row.layers - 1);
  return row;
}

export function dueWords(state) {
  return Object.entries(state.words)
    .filter(([, row]) => row.layers > 0)
    .sort((a, b) => b[1].layers - a[1].layers || a[1].last - b[1].last)
    .map(([word, row]) => ({ word, layers: row.layers, wrong: row.wrong, right: row.right }));
}

/* Pick the questions for the next round: due words first (practice), then the
 * supplied pool, never the same word twice in one round. */
export function pickRound(state, pool, count) {
  const picked = [];
  const seen = new Set();
  for (const row of dueWords(state)) {
    if (picked.length >= count) break;
    picked.push(row.word);
    seen.add(String(row.word));
  }
  for (const word of pool || []) {
    if (picked.length >= count) break;
    if (seen.has(String(word))) continue;
    picked.push(word);
    seen.add(String(word));
  }
  return picked;
}

/* --------------------------------------------------------------- storage --- */

export function loadState(storage, key) {
  try {
    const raw = storage.getItem(key);
    if (!raw) return emptyState();
    const parsed = JSON.parse(raw);
    const fresh = emptyState();
    return {
      gate: { ...fresh.gate, ...(parsed.gate || {}) },
      words: parsed.words || {},
      pages: parsed.pages || {},
      score: parsed.score || 0,
    };
  } catch {
    return emptyState();
  }
}

export function saveState(storage, key, state) {
  try { storage.setItem(key, JSON.stringify(state)); return true; } catch { return false; }
}
