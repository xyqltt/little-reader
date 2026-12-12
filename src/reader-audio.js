/* reader-audio.js — play one sentence of a long narration file, exactly.
 *
 * The problem this solves: a whole-book narration is a single 5–10 minute media
 * file (often a 3 MB m4a). Tapping a sentence should start within ~100 ms and
 * stop at that sentence's end. A plain <audio src> over HTTP gives you neither:
 * the browser issues several Range requests per tap (slow bridge in a WebView
 * makes it 4–5 s), and seeking on a non-cached stream can leave the browser
 * playing from where the decoder happened to be.
 *
 * Strategy:
 *   1. Prefetch the whole file into a Blob once, then swap `src` to the blob
 *      URL. Every later seek is local: 0 network requests, instant.
 *   2. Guard the end with `timeupdate` only after a `seeked` event confirmed the
 *      seek landed. If the stream cannot seek, we prefer playing the whole file
 *      over cutting it half a second in.
 *   3. Cancel in-flight "wait for prefetch then play" with a sequence counter, so
 *      rapid taps do not queue up stale playback.
 *
 * Requires: an <audio> element. No framework, no build step.
 */

const DEFAULTS = {
  maxBytes: 24 * 1024 * 1024, // above this, stay on the streaming path
  tail: 0.28,                 // stop this early (seconds) — natural sentence tail
  prefetch: true,
  near: 0.02,                 // currentTime already this close → no seek needed
  seekTo: 0.12,               // seek slightly before start so the first phoneme is not clipped
};

export function createAudioEngine(clip, options = {}) {
  const opts = { ...DEFAULTS, ...options };
  const state = {
    source: '',      // http(s) source declared by the pack
    blobUrl: '',     // local blob URL once prefetched
    task: null,      // in-flight prefetch
    failed: false,   // prefetch gave up, streaming path in use
    bytes: 0,
    end: 0,          // current playback end (0 = none)
    ready: false,    // a seek landed; end guard may now fire
    seq: 0,          // play request sequence, bumped by stop()
  };
  let warmKey = '';

  const emit = () => { if (opts.onState) opts.onState(info()); };

  function source() { return state.blobUrl || state.source; }

  function info() {
    return {
      src: (clip.src || '').slice(0, 40),
      blobBytes: state.bytes,
      failed: state.failed,
      readyState: clip.readyState,
      paused: clip.paused,
      time: Math.round(clip.currentTime * 1000) / 1000,
      end: state.end,
    };
  }

  /* A seek that actually landed is the only proof we can trust the end guard:
   * on an unseekable stream `currentTime` jumps around and we would cut audio
   * mid-word. */
  clip.addEventListener('seeked', () => { state.ready = true; emit(); });

  clip.addEventListener('timeupdate', () => {
    if (!state.end || !state.ready) return;
    if (clip.currentTime >= state.end - opts.tail) {
      clip.pause();
      state.end = 0;
      state.ready = false;
      emit();
      if (opts.onEnd) opts.onEnd();
    }
  });

  clip.addEventListener('playing', emit);
  clip.addEventListener('pause', emit);

  /** Fetch the whole narration into a Blob. Safe to call repeatedly. */
  function prefetch(force = false) {
    if (!opts.prefetch || !state.source) return Promise.resolve('');
    if (state.blobUrl && !force) return Promise.resolve(state.blobUrl);
    if (state.task && !force) return state.task;
    state.task = (async () => {
      try {
        const response = await fetch(state.source, { cache: 'force-cache' });
        if (!response.ok) throw new Error('HTTP ' + response.status);
        const length = Number(response.headers.get('content-length') || 0);
        if (length > opts.maxBytes) throw new Error('too big');
        const blob = await response.blob();
        if (blob.size > opts.maxBytes) throw new Error('too big');
        state.bytes = blob.size;
        state.blobUrl = URL.createObjectURL(blob);
        adopt();
        return state.blobUrl;
      } catch (error) {
        state.failed = true;
        emit();
        return '';
      } finally {
        state.task = null;
      }
    })();
    return state.task;
  }

  /** Point the element at the best available source without disturbing playback. */
  function adopt() {
    const next = source();
    if (!next || clip.src.endsWith(next)) return;
    if (!clip.paused) return; // never yank the src out from under a playing clip
    clip.src = next;
    clip.load();
    warmKey = '';
  }

  function attach(url) {
    if (state.source === url) { adopt(); return prefetch(); }
    state.source = url || '';
    state.blobUrl = '';
    state.bytes = 0;
    state.failed = false;
    state.task = null;
    warmKey = '';
    clip.removeAttribute('src');
    if (!state.source) return Promise.resolve('');
    /* When prefetching, do NOT point the element at the HTTP source first: the
     * <audio> would start its own full download next to the blob fetch and both
     * would race over the same slow bridge. Adopt the streaming URL only if the
     * prefetch fails. */
    if (!opts.prefetch) { adopt(); return Promise.resolve(''); }
    return prefetch().then(blob => { if (!blob) adopt(); return blob; });
  }

  /** Prime the decoder at `at` seconds so the next tap has no startup cost. */
  function warm(at = 0) {
    if (!state.source) return;
    if (state.task && !state.blobUrl) return; // wait for the blob; streaming would double-fetch
    const key = source() + '@' + Math.round(at * 10);
    if (warmKey === key) return;
    warmKey = key;
    adopt();
    if (!clip.src) return;
    if (clip.readyState === 0) clip.load();
    if (!state.failed || state.blobUrl) {
      const target = Math.max(0, at - 0.2);
      if (Number.isFinite(target) && Math.abs(clip.currentTime - target) > 0.5) {
        try { clip.currentTime = target; } catch { /* not seekable yet */ }
      }
    }
  }

  /**
   * Play [start, end). If the blob is still downloading, wait for it once and
   * replay — a second tap cancels the first wait.
   */
  function play(start, end) {
    const seq = ++state.seq;
    state.end = Number(end) || 0;

    const go = () => {
      if (seq !== state.seq) return;          // superseded by a newer tap or stop()
      if (!clip.src) adopt();
      const target = Math.max(0, (Number(start) || 0));
      if (Math.abs(clip.currentTime - target) <= opts.near) {
        state.ready = true;
        clip.play().catch(() => { /* autoplay policy */ });
        emit();
        return;
      }
      /* Seeking before the metadata arrives silently does nothing, and the end
       * guard would then trust a position we never reached — hence `ready`
       * is only set by the `seeked` listener above. */
      const seek = () => {
        try { clip.currentTime = Math.max(0, target - opts.seekTo); } catch { /* ignore */ }
      };
      if (clip.readyState >= 1) seek();
      else clip.addEventListener('loadedmetadata', seek, { once: true });
      clip.play().catch(() => { /* autoplay policy */ });
      emit();
    };

    if (!state.blobUrl && state.task && !state.failed) {
      if (opts.onWaiting) opts.onWaiting();
      state.task.then(() => go());
      return;
    }
    go();
  }

  function stop() {
    state.seq++;
    state.end = 0;
    state.ready = false;
    try { clip.pause(); } catch { /* ignore */ }
    emit();
  }

  /** Drop back to the plain streaming path (debug / very large books). */
  function useStreaming() {
    if (state.blobUrl) { URL.revokeObjectURL(state.blobUrl); state.blobUrl = ''; }
    state.failed = true;
    adopt();
  }

  return { attach, prefetch, warm, play, stop, useStreaming, source, info };
}
