/* Demo reader: render the pack's PDF, map pack line boxes onto the page, and let a
 * tap anywhere in a sentence play exactly that sentence.
 *
 * Everything visual comes from the pack: the PDF page is drawn on a canvas, the
 * sentence boxes are normalized 0..1 from book.json's line table, so the same
 * numbers work on a phone, a tablet and a desktop browser. */

import * as pdfjs from '/vendor/pdfjs/pdf.mjs';
import { createAudioEngine } from '/reader-audio.js';
import { linesGeometry, sentenceAtPoint, sentenceNear, wordAtSpot } from '/sentence-geometry.js';

pdfjs.GlobalWorkerOptions.workerSrc = '/vendor/pdfjs/pdf.worker.mjs';

const clip = document.getElementById('clip');
const stage = document.getElementById('stage');       // canvas + overlay
const canvas = document.getElementById('page-canvas');
const overlay = document.getElementById('overlay');
const statusBox = document.getElementById('status');
const pageno = document.getElementById('pageno');

let book = null, pdf = null, pageIndex = 0, rows = [], spots = [], current = '';

const params = new URLSearchParams(location.search);
const streaming = params.has('stream');

const engine = createAudioEngine(clip, {
  prefetch: !streaming,
  onEnd: () => { highlight('', true); paintStatus('stopped at sentence end'); },
  onState: () => paintStatus(''),
  onWaiting: () => paintStatus('audio buffering…'),
});

const pageSentences = index => (book?.audio?.sentences || []).filter(row => row.page === index + 1);

function paintStatus(extra) {
  const now = engine.info();
  statusBox.textContent = [
    `blob ${now.blobBytes ? Math.round(now.blobBytes / 1024) + ' KB' : '—'}`,
    `page ${pageIndex + 1}/${book ? book.pages.length : 1}`,
    `t ${now.time.toFixed(2)}s`,
    now.end ? `end ${now.end.toFixed(2)}s` : 'end —',
    extra || '',
  ].filter(Boolean).join(' · ');
}

/* keepCurrent: drop the outline but remember the sentence we just read, so the
 * status bar and the debug hook still know where the reader stopped. */
function highlight(text, keepCurrent) {
  if (!keepCurrent) current = text;
  overlay.querySelectorAll('.hl').forEach(node => {
    node.classList.toggle('on', node.dataset.text === text);
  });
}

const escapeAttr = s => String(s).replace(/[&<>"']/g, ch => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

/* Sentence boxes double as hit areas; only the one being read shows an outline. */
function paintBoxes() {
  overlay.innerHTML = rows.map(row => row.boxes.map(box => {
    const style = `left:${box[0] * 100}%;top:${box[1] * 100}%;`
      + `width:${(box[2] - box[0]) * 100}%;height:${(box[3] - box[1]) * 100}%`;
    return `<i class="hl" style="${style}" data-text="${escapeAttr(row.sentence.text)}"></i>`;
  }).join('')).join('');
  highlight(current);
}

async function renderPage() {
  const page = await pdf.getPage(pageIndex + 1);
  const stageWidth = stage.clientWidth || 640;
  const base = page.getViewport({ scale: 1 });
  const ratio = Math.min(2, window.devicePixelRatio || 1);
  const viewport = page.getViewport({ scale: stageWidth / base.width * ratio });
  const cssHeight = stageWidth * base.height / base.width;

  canvas.width = Math.round(viewport.width);
  canvas.height = Math.round(viewport.height);
  canvas.style.width = '100%';
  canvas.style.height = cssHeight + 'px';
  stage.style.height = cssHeight + 'px';

  await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;

  const lines = {};
  for (const entry of book.pages) lines[String(entry.n)] = entry.lines || [];
  const geometry = linesGeometry(lines, pageIndex + 1, pageSentences(pageIndex), book.audio.sentences);
  rows = geometry ? geometry.rows : [];
  spots = geometry ? geometry.spots : [];
  paintBoxes();
  pageno.textContent = `${pageIndex + 1} / ${book.pages.length}`;
  paintStatus('');
}

function pointFromEvent(event) {
  const rect = overlay.getBoundingClientRect();
  return { x: (event.clientX - rect.left) / rect.width, y: (event.clientY - rect.top) / rect.height };
}

function hitAt(point) {
  const sentence = sentenceAtPoint(rows, point) || sentenceNear(rows, point, 0.03);
  if (!sentence) return null;
  highlight(sentence.text);
  engine.play(sentence.start, sentence.end);
  return sentence;
}

overlay.addEventListener('click', event => hitAt(pointFromEvent(event)));

async function boot() {
  const data = await fetch('/book.json', { cache: 'no-store' }).then(r => r.json());
  book = data.book;
  document.getElementById('title').textContent = book.title;
  document.getElementById('meta').textContent =
    `${book.pages.length} pages · ${book.audio.sentences.length} sentences`;
  pdf = await pdfjs.getDocument(book.pdf || ('/api/pdf/' + book.book_id + '.pdf')).promise;
  await renderPage();
  engine.attach(book.audio.whole_book.url);   // paint first, fetch narration after
}

document.getElementById('play-page').onclick = () => {
  const list = pageSentences(pageIndex);
  if (!list.length) return;
  highlight(list[0].text);
  engine.play(list[0].start, list[list.length - 1].end);
};

document.getElementById('stop').onclick = () => { engine.stop(); highlight(''); };
document.getElementById('prev').onclick = () => { if (pageIndex > 0) { engine.stop(); pageIndex--; renderPage(); } };
document.getElementById('next').onclick = () => {
  if (pageIndex < book.pages.length - 1) { engine.stop(); pageIndex++; renderPage(); }
};

setInterval(() => paintStatus(''), 500);

boot().catch(error => { statusBox.textContent = 'failed to load pack: ' + error.message; });

// Debug hooks for tools/smoke_demo.py
window.__demo = {
  engine,
  info: () => engine.info(),
  play: (start, end) => engine.play(start, end),
  stop: () => engine.stop(),
  rows: () => rows.map(row => ({
    text: row.sentence.text, start: row.sentence.start, end: row.sentence.end,
    boxes: row.boxes, coverage: row.coverage,
  })),
  current: () => current,
  page: () => pageIndex,
  clickAt: (x, y) => {
    const hit = hitAt({ x, y });
    return hit ? { text: hit.text, start: hit.start, end: hit.end } : null;
  },
  wordAt: (x, y) => wordAtSpot(spots, { x, y }),
};
