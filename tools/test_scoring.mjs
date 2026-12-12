/* Unit test for src/scoring.js — no browser, no dependencies:
 *     node tools/test_scoring.mjs
 */
import assert from 'node:assert/strict';
import {
  emptyState, setGateWords, recordWordListAnswer, gateOpen,
  awardPage, bookScore, missWord, hitWord, dueWords, pickRound, RULES,
} from '../src/scoring.js';

let n = 0;
const t = (name, fn) => { fn(); n++; console.log('ok  ' + name); };

t('word list closes the gate until every word is answered', () => {
  const s = emptyState();
  setGateWords(s, 3);
  assert.equal(gateOpen(s), false);
  recordWordListAnswer(s, { correct: true });
  recordWordListAnswer(s, { correct: false });
  assert.equal(gateOpen(s), false, '2/3 answered is not done');
  recordWordListAnswer(s, { correct: true });
  assert.equal(gateOpen(s), true);
  assert.equal(s.gate.correct, 2);
});

t('a blocked page records points 0 and says why', () => {
  const s = emptyState();
  setGateWords(s, 2);
  const row = awardPage(s, 1, { correct: 5, total: 5 });
  assert.equal(row.points, 0);
  assert.equal(row.blocked, true);
  assert.equal(bookScore(s).earned, 0);
});

t('page pays only after the gate opens, partial credit scales', () => {
  const s = emptyState();
  setGateWords(s, 1);
  recordWordListAnswer(s, { correct: true });
  assert.equal(awardPage(s, 1, { correct: 5, total: 5 }).points, RULES.pagePoints);
  assert.equal(awardPage(s, 2, { correct: 2, total: 5 }).points, Math.round(RULES.pagePoints * 0.4));
  assert.equal(bookScore(s).earned, RULES.pagePoints + Math.round(RULES.pagePoints * 0.4));
});

t('re-entering a page keeps the best score, never double counts', () => {
  const s = emptyState();
  setGateWords(s, 1); recordWordListAnswer(s, { correct: true });
  awardPage(s, 1, { correct: 4, total: 5 });
  const first = s.score;
  awardPage(s, 1, { correct: 2, total: 5 });
  assert.equal(s.score, first, 'worse retry must not lower or add points');
  awardPage(s, 1, { correct: 5, total: 5 });
  assert.equal(s.score, RULES.pagePoints, 'better retry raises to full');
});

t('a missed word needs two hits to leave the queue', () => {
  const s = emptyState();
  missWord(s, 'kite');
  assert.deepEqual(dueWords(s).map(r => [r.word, r.layers]), [['kite', 2]]);
  hitWord(s, 'kite');
  assert.equal(dueWords(s)[0].layers, 1);
  assert.equal(dueWords(s).length, 1, 'one hit is not enough');
  hitWord(s, 'kite');
  assert.equal(dueWords(s).length, 0, 'two hits release it');
});

t('missing again never makes a word easier', () => {
  const s = emptyState();
  missWord(s, 'string'); hitWord(s, 'string');
  assert.equal(dueWords(s)[0].layers, 1);
  missWord(s, 'string');
  assert.equal(dueWords(s)[0].layers, 2, 'back to full layers');
});

t('the round puts due words first, never repeats, then fills from the pool', () => {
  const s = emptyState();
  missWord(s, 'tail'); missWord(s, 'grass');
  const round = pickRound(s, ['kite', 'tail', 'hill', 'grass'], 4);
  assert.deepEqual(round.slice(0, 2).sort(), ['grass', 'tail']);
  assert.equal(new Set(round).size, 4);
  assert.ok(round.includes('kite') && round.includes('hill'));
});

t('deepest layers come first in the queue', () => {
  const s = emptyState();
  missWord(s, 'a'); hitWord(s, 'a');
  missWord(s, 'b');
  assert.deepEqual(dueWords(s).map(r => [r.word, r.layers]), [['b', 2], ['a', 1]]);
});

console.log(`\n${n} checks passed`);
