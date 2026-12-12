/* sentence-geometry.js — where is each sentence on the page?
 *
 * A pack gives us (a) the sentence list with audio start/end and (b) the page's
 * line table in normalized 0..1 coordinates. This module turns those two into
 * clickable boxes: sentence → rows → boxes, plus "which sentence is under this
 * point" and "which word is under this point".
 *
 * Two entry points:
 *   linesGeometry(lines, pageNumber, sentences, allSentences)
 *        lines = pack line table: { "<page>": [{ b:[x0,y0,x1,y1], t:"text", w?:[[word,x0,x1]] }] }
 *        Deterministic, no DOM measurement, identical on every platform.
 *   pageGeometry(root, pageNumber, sentences)
 *        Measure spans from a rendered pdf.js text layer instead (when the pack
 *        ships no line table but the viewer builds a layer).
 *
 * Coordinates are always normalized to the page box: x/y in 0..1, origin top-left.
 */

/* Word tokenisation must match whatever produced the sentence text, otherwise a
 * sentence's word count never lines up with the page and every highlight is off
 * by a word. Hyphens and apostrophes stay inside the token: "Stella's",
 * "year-round". */
const WORD = /[a-z0-9]+(?:[-\u2019'][a-z0-9]+)*/gi;
const WANT = /[a-z0-9]+(?:[-\u2019'][a-z0-9]+)*/gi;
const key = w => w.toLowerCase().replace(/\u2019/g, "'");

/* Highlight boxes hug the ink, not the em box: a text-layer box starts at
 * baseline − font-size, so painting it directly covers the line above. */
const PAD_X = 0.0016;
const PAD_Y = 0.0016;

const inkCtx = typeof document !== 'undefined' ? document.createElement('canvas').getContext('2d') : null;

function inkBox(span, box) {
  const cs = getComputedStyle(span);
  const fs = parseFloat(cs.fontSize) || 0;
  if (!fs || !inkCtx) return { top: box.top, height: box.height };
  try {
    inkCtx.font = `${cs.fontStyle} ${cs.fontWeight} ${fs}px ${cs.fontFamily}`;
    const metrics = inkCtx.measureText('Hxg');
    const ascent = metrics.actualBoundingBoxAscent;
    const descent = metrics.actualBoundingBoxDescent;
    if (ascent > 0 && descent >= 0) {
      return { top: box.top + (fs - ascent), height: Math.min(box.height, ascent + descent) };
    }
  } catch { /* fall through to the em box */ }
  return { top: box.top + fs * 0.50, height: fs * 0.96 };
}

/* Flatten a page's spans into a stream of words with normalized boxes. Sorting is
 * by line, then by x: pdf.js emits content items in stream order, which is not
 * reading order (a caption can come before the body). */
function collectSpans(root, selector) {
  const rect = root?.getBoundingClientRect();
  if (!rect?.width || !rect.height) return null;
  const spans = [...root.querySelectorAll(selector)].filter(span => {
    const box = span.getBoundingClientRect();
    if (!span.textContent.trim() || box.width <= 1 || box.height <= 1) return false;
    // Stretched text overflows the page edge by a few pixels; test the centre.
    const cx = box.left + box.width / 2, cy = box.top + box.height / 2;
    return cx >= rect.left - rect.width * 0.06 && cx <= rect.right + rect.width * 0.06
      && cy >= rect.top - rect.height * 0.06 && cy <= rect.bottom + rect.height * 0.06;
  });
  const stream = [], spots = [];
  const ordered = spans
    .map(span => ({ span, box: span.getBoundingClientRect() }))
    .sort((a, b) => (Math.round(a.box.top / 6) - Math.round(b.box.top / 6)) || (a.box.left - b.box.left));
  for (const { span, box } of ordered) {
    const text = span.textContent, length = text.length || 1;
    const ink = inkBox(span, box);
    for (const match of text.matchAll(WORD)) {
      const from = match.index / length, to = (match.index + match[0].length) / length;
      stream.push(key(match[0]));
      spots.push({
        word: key(match[0]), raw: match[0],
        x1: (box.left + box.width * from - rect.left) / rect.width,
        y1: (ink.top - rect.top) / rect.height,
        x2: (box.left + box.width * to - rect.left) / rect.width,
        y2: (ink.top + ink.height - rect.top) / rect.height,
        line: Math.round(box.top + box.height / 2),
      });
    }
  }
  return { rect, stream, spots };
}

function collect(doc, pageNumber) {
  const page = doc.querySelector(`.page[data-page-number="${pageNumber}"]`) || doc.querySelector('.page');
  // Confine the scan to this page: duplicated words across pages would otherwise
  // anchor a sentence to the wrong page.
  const local = page ? [...page.querySelectorAll('.textLayer span')] : [];
  if (local.length) return collectSpans(page, '.textLayer span');
  return collectSpans(doc, '.textLayer span');
}

/* Sentence → boxes per line. `used` collects the word indices a sentence took
 * over, so the caller can tell which on-page words have no audio. */
function buildRows(collected, sentences, used) {
  const { stream, spots } = collected;
  const rowBox = new Map();
  const rects = collected.lineRects;
  spots.forEach((spot, i) => {
    const row = rowBox.get(spot.line);
    const rect = rects && rects[spot.line];
    if (!row) {
      rowBox.set(spot.line, rect
        ? { x1: rect.x0, y1: rect.y0, x2: rect.x1, y2: rect.y1, first: i, last: i, n: 1 }
        : { x1: spot.x1, y1: spot.y1, x2: spot.x2, y2: spot.y2, first: i, last: i, n: 1 });
    } else {
      row.x1 = Math.min(row.x1, spot.x1); row.y1 = Math.min(row.y1, spot.y1);
      row.x2 = Math.max(row.x2, spot.x2); row.y2 = Math.max(row.y2, spot.y2);
      row.first = Math.min(row.first, i); row.last = Math.max(row.last, i); row.n++;
      if (rect) { row.x1 = rect.x0; row.y1 = rect.y0; row.x2 = rect.x1; row.y2 = rect.y1; }
    }
  });

  const out = [];
  let cursor = 0;
  for (const sentence of sentences) {
    const want = (sentence.text.match(WANT) || []).map(key);
    if (!want.length) continue;
    let hit = locate(want, stream, cursor);
    if (!hit) {
      // Sentences occasionally run against layout order (captions, headings).
      const again = locate(want, stream, 0);
      if (again && again.coverage >= 0.75) hit = again;
    }
    if (!hit) continue;
    const lines = new Map();
    const words = [];
    for (const [wordIndex, spotIndex] of hit.pairs) {
      used?.add(spotIndex);
      const spot = spots[spotIndex];
      const line = lines.get(spot.line);
      const box = [spot.x1, spot.y1, spot.x2, spot.y2];
      const win = wordWindow(sentence, want, wordIndex);
      if (Number.isFinite(win.start) && Number.isFinite(win.end)) {
        words.push({ box, text: spot.raw || spot.word, start: win.start, end: win.end });
      }
      if (line) {
        const b = line.box;
        b[0] = Math.min(b[0], spot.x1); b[1] = Math.min(b[1], spot.y1);
        b[2] = Math.max(b[2], spot.x2); b[3] = Math.max(b[3], spot.y2);
        line.n++;
        line.first = Math.min(line.first, spotIndex);
        line.last = Math.max(line.last, spotIndex);
        line.texts.push(spot.raw || spot.word);
      } else {
        lines.set(spot.line, { box: [...box], n: 1, first: spotIndex, last: spotIndex, texts: [spot.raw || spot.word] });
      }
    }
    const ordered = [...lines.entries()].sort((a, b) => a[1].box[1] - b[1].box[1]);
    const headLine = ordered[0]?.[0], tailLine = ordered[ordered.length - 1]?.[0];
    out.push({
      sentence,
      boxes: ordered.map(([lineNo, { box, first, texts }]) => {
        const row = rowBox.get(lineNo);
        let b = box;
        if (row) {
          // Always take the row's vertical extent: per-word y is copied from it.
          b = [box[0], row.y1, box[2], row.y2];
          // The first line starts at the row's left edge, the last ends at its
          // right edge: trailing punctuation otherwise sits outside the box.
          if (lineNo === headLine && first === row.first) b[0] = row.x1;
          if (lineNo === tailLine) b[2] = row.x2;
        }
        const padded = [b[0] - PAD_X, b[1] - PAD_Y, b[2] + PAD_X, b[3] + PAD_Y];
        padded[4] = texts.join(' ');
        return padded;
      }),
      words,
      coverage: hit.coverage,
    });
    cursor = hit.last + 1;
  }
  return out;
}

/* Audio window for one word: use pack-provided per-word times when they exist,
 * otherwise slice the sentence span by word length. */
function wordWindow(sentence, want, index) {
  const list = sentence.words;
  if (list && list.length === want.length && Number.isFinite(list[index]?.start)) {
    return { start: list[index].start, end: list[index].end };
  }
  const s = sentence.start, e = sentence.end;
  if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s) return { start: undefined, end: undefined };
  const lens = [];
  let total = 0;
  for (const w of want) { total += w.length + 1; lens.push(total); }
  const before = index > 0 ? lens[index - 1] : 0;
  const span = total || 1;
  return { start: s + (e - s) * before / span, end: s + (e - s) * lens[index] / span };
}

/** Geometry from a pack-provided line table — same result on every platform. */
export function linesGeometry(pages, pageNumber, sentences, allSentences) {
  const lines = pages && (pages[String(pageNumber)] || pages[pageNumber]);
  if (!lines || !lines.length) return null;
  const stream = [], spots = [], lineRects = [];
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    const [x0, y0, x1, y1] = line.b;
    lineRects[index] = { x0, y0, x1, y1 };
    if (Array.isArray(line.w) && line.w.length) {
      for (const [word, wx0, wx1] of line.w) {
        stream.push(key(word));
        spots.push({ word: key(word), raw: word, x1: wx0, y1: y0, x2: wx1, y2: y1, line: index });
      }
      continue;
    }
    const text = line.t || '';
    const len = text.length || 1;
    for (const match of text.matchAll(WORD)) {
      const from = match.index / len, to = (match.index + match[0].length) / len;
      stream.push(key(match[0]));
      spots.push({
        word: key(match[0]), raw: match[0],
        x1: x0 + (x1 - x0) * from, y1: y0,
        x2: x0 + (x1 - x0) * to, y2: y1, line: index,
      });
    }
  }
  if (!spots.length) return null;
  const collected = { rect: { width: 1000, height: 1000 }, stream, spots, lineRects };
  return { rows: buildRows(collected, sentences, new Set()), spots };
}

/** Geometry measured from a rendered pdf.js text layer. */
export function pageGeometry(doc, pageNumber, sentences) {
  const collected = collect(doc, pageNumber);
  if (!collected) return null;
  return buildRows(collected, sentences, null);
}

/* Sequential alignment with skips: a PDF may draw a word as artwork, so the text
 * stream can be missing tokens. Accept the match when coverage is good enough. */
function locate(want, stream, from) {
  const hits = [], pairs = [];
  let cursor = from;
  for (let w = 0; w < want.length; w++) {
    const word = want[w];
    let hit = -1;
    const limit = Math.min(stream.length, cursor + 200);
    for (let i = cursor; i < limit; i++) if (stream[i] === word) { hit = i; break; }
    if (hit < 0) continue;
    hits.push(hit);
    pairs.push([w, hit]);
    cursor = hit + 1;
  }
  if (!hits.length) return null;
  const coverage = hits.length / want.length;
  if (hits.length < 2 && coverage < 1) return null;
  if (coverage < 0.5) return null;
  return { hits, pairs, last: hits[hits.length - 1], coverage };
}

/** Which sentence is under a normalized point (smallest box wins). */
export function sentenceAtPoint(geometry, point) {
  if (!geometry || !point) return null;
  let pick = null, area = Infinity;
  for (const item of geometry) {
    let inside = false, size = 0;
    for (const box of item.boxes) {
      size += (box[2] - box[0]) * (box[3] - box[1]);
      if (point.x >= box[0] - 0.008 && point.x <= box[2] + 0.008
        && point.y >= box[1] - 0.008 && point.y <= box[3] + 0.008) inside = true;
    }
    if (inside && size < area) { area = size; pick = item.sentence; }
  }
  return pick;
}

/** Nearest sentence within `slack` — fingers are not pixel accurate. */
export function sentenceNear(geometry, point, slack = 0.04) {
  if (!geometry || !point) return null;
  let pick = null, best = Infinity;
  for (const item of geometry) {
    for (const box of item.boxes) {
      const dx = Math.max(box[0] - point.x, 0, point.x - box[2]);
      const dy = Math.max(box[1] - point.y, 0, point.y - box[3]);
      const gap = Math.hypot(dx, dy);
      if (gap < best) { best = gap; pick = item.sentence; }
    }
  }
  return best <= slack ? pick : null;
}

/** Which word is under a normalized point. */
export function wordAtSpot(spots, point) {
  if (!spots || !point) return null;
  let pick = null, area = Infinity;
  for (const spot of spots) {
    const padX = Math.max(0.003, (spot.x2 - spot.x1) * 0.12);
    if (point.x >= spot.x1 - padX && point.x <= spot.x2 + padX
      && point.y >= spot.y1 - 0.004 && point.y <= spot.y2 + 0.004) {
      const size = (spot.x2 - spot.x1) * (spot.y2 - spot.y1);
      if (size < area) { area = size; pick = spot; }
    }
  }
  return pick ? (pick.raw || pick.word) : null;
}
