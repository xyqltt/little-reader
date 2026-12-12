/* Demo page: text pages + sentence-level narration, using reader-audio.js.
 *
 * Everything here reads from /book.json (the pack manifest). The page stays
 * deliberately small: what matters is that a tap plays one sentence and stops. */

import { createAudioEngine } from '/reader-audio.js';

const clip = document.getElementById('clip');
const pageBox = document.getElementById('page');
const statusBox = document.getElementById('status');
const pageno = document.getElementById('pageno');

let book = null;
let pageIndex = 0;
let current = -1;          // highlighted sentence index within the page

const params = new URLSearchParams(location.search);
const streaming = params.has('stream');   // ?stream=1 → plain HTTP path, for comparison

const engine = createAudioEngine(clip, {
  prefetch: !streaming,
  onEnd: () => { highlight(-1); paintStatus('stopped at sentence end'); },
  onState: () => paintStatus(''),
  onWaiting: () => paintStatus('audio buffering…'),
});

const sentencesOfPage = page => (book?.audio?.sentences || []).filter(row => row.page === page + 1);

function paintStatus(extra) {
  const now = engine.info();
  statusBox.textContent = [
    `blob ${now.blobBytes ? Math.round(now.blobBytes / 1024) + ' KB' : '—'}`,
    `ready ${now.readyState}`,
    `t ${now.time.toFixed(2)}s`,
    now.end ? `end ${now.end.toFixed(2)}s` : 'end —',
    extra || '',
  ].filter(Boolean).join(' · ');
}

function highlight(index) {
  current = index;
  pageBox.querySelectorAll('.s').forEach(node => {
    node.classList.toggle('on', Number(node.dataset.i) === index);
  });
}

function renderPage() {
  const page = book.pages[pageIndex];
  const rows = sentencesOfPage(pageIndex);
  pageno.textContent = `${pageIndex + 1} / ${book.pages.length}`;
  pageBox.innerHTML = page.sentences.map((text, i) => {
    const row = rows[i];
    return `<p class="s" data-i="${i}" data-start="${row ? row.start : 0}" data-end="${row ? row.end : 0}">${text}</p>`;
  }).join('');
  pageBox.querySelectorAll('.s').forEach(node => {
    node.onclick = () => {
      const start = Number(node.dataset.start);
      const end = Number(node.dataset.end);
      highlight(Number(node.dataset.i));
      engine.play(start, end);
    };
  });
  highlight(-1);
  paintStatus('');
}

async function boot() {
  const data = await fetch('/book.json', { cache: 'no-store' }).then(r => r.json());
  book = data.book;
  document.getElementById('title').textContent = book.title;
  document.getElementById('meta').textContent = `${book.pages.length} pages · ${book.audio.sentences.length} sentences`;
  // Paint first, fetch narration in the background: the child should see the page
  // immediately, and a tap made before the blob lands waits for it once.
  renderPage();
  engine.attach(book.audio.whole_book.url);
}

document.getElementById('play-page').onclick = () => {
  const rows = sentencesOfPage(pageIndex);
  if (!rows.length) return;
  highlight(0);
  engine.play(rows[0].start, rows[rows.length - 1].end);
};

document.getElementById('stop').onclick = () => { engine.stop(); highlight(-1); };

document.getElementById('prev').onclick = () => {
  if (pageIndex === 0) return;
  engine.stop(); pageIndex--; renderPage();
};

document.getElementById('next').onclick = () => {
  if (pageIndex >= book.pages.length - 1) return;
  engine.stop(); pageIndex++; renderPage();
};

setInterval(() => paintStatus(''), 500);

boot().catch(error => { pageBox.textContent = 'failed to load pack: ' + error.message; });

// Debug hook for automated checks (see tools/smoke_demo.py)
window.__demo = {
  engine,
  info: () => engine.info(),
  play: (start, end) => engine.play(start, end),
  stop: () => engine.stop(),
  sentences: () => sentencesOfPage(pageIndex),
  page: () => pageIndex,
};
