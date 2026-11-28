// YaMusic Hotkeys — page-world media bridge (MIT License)
(() => {
  if (window.__ymhBridgeReady) return;
  window.__ymhBridgeReady = true;

  const CH_REQ = 'YMH_PAGE_REQ';
  const CH_RES = 'YMH_PAGE_RES';
  const CH_EVT = 'YMH_PAGE_EVT';

  const ALLOWED_EXT = new Set(['togglePause', 'next', 'prev', 'toggleLike', 'setVolume', 'toggleMute']);
  const ALLOWED_MS = new Set(['play', 'pause', 'nexttrack', 'previoustrack']);
  const TRACKED_EVENTS = ['play', 'pause', 'ended', 'loadedmetadata', 'volumechange', 'durationchange'];

  const mediaElements = new Set();
  const playedAt = new WeakMap();
  const msHandlers = Object.create(null);
  let evtDebounce = 0;

  function notifyContent() {
    clearTimeout(evtDebounce);
    evtDebounce = setTimeout(() => {
      window.postMessage({ channel: CH_EVT }, '*');
    }, 150);
  }

  function watchMedia(el) {
    if (!(el instanceof HTMLMediaElement) || mediaElements.has(el)) return;
    mediaElements.add(el);
    for (const evt of TRACKED_EVENTS) {
      el.addEventListener(
        evt,
        () => {
          if (evt === 'play') playedAt.set(el, Date.now());
          notifyContent();
        },
        { passive: true }
      );
    }
  }

  // Capture dynamically created <audio> elements (including detached ones)
  try {
    const rawPlay = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function (...args) {
      try {
        watchMedia(this);
        playedAt.set(this, Date.now());
      } catch (_) {}
      return rawPlay.apply(this, args);
    };
  } catch (_) {}

  // Capture MediaSession action handlers registered by the Yandex Music SPA
  try {
    const proto = window.MediaSession && window.MediaSession.prototype;
    if (proto && typeof proto.setActionHandler === 'function') {
      const rawSet = proto.setActionHandler;
      proto.setActionHandler = function (action, handler) {
        try {
          if (typeof handler === 'function') msHandlers[action] = handler;
          else delete msHandlers[action];
        } catch (_) {}
        return rawSet.apply(this, arguments);
      };
    }
  } catch (_) {}

  function activeAudio() {
    document.querySelectorAll('audio').forEach(watchMedia);
    const active = [];
    for (const el of [...mediaElements]) {
      if (!el.isConnected && !el.currentSrc && !el.src) {
        mediaElements.delete(el);
        continue;
      }
      if ((el.currentSrc || el.src || el.duration > 0) && !(el instanceof HTMLVideoElement && el.muted)) {
        active.push(el);
      }
    }
    if (!active.length) return null;
    active.sort((a, b) => {
      if (a.paused !== b.paused) return a.paused ? 1 : -1;
      const aAudio = a instanceof HTMLAudioElement ? 1 : 0;
      const bAudio = b instanceof HTMLAudioElement ? 1 : 0;
      if (aAudio !== bAudio) return bAudio - aAudio;
      return (playedAt.get(b) || 0) - (playedAt.get(a) || 0);
    });
    return active[0];
  }

  function readExternalApi() {
    const api = window.externalAPI;
    if (!api || typeof api !== 'object') return null;
    const out = { available: true };
    try {
      const track = typeof api.getCurrentTrack === 'function' ? api.getCurrentTrack() : null;
      if (track && typeof track === 'object') {
        let cover = typeof track.cover === 'string' ? track.cover : '';
        if (cover.includes('%%')) cover = 'https://' + cover.replace('%%', '400x400');
        out.track = {
          title: String(track.title || ''),
          artist: Array.isArray(track.artists) ? track.artists.map((a) => a && a.title).filter(Boolean).join(', ') : '',
          cover,
          liked: typeof track.liked === 'boolean' ? track.liked : null
        };
      }
      if (typeof api.getProgress === 'function') {
        const p = api.getProgress();
        if (p && typeof p === 'object') {
          out.progress = { position: Number(p.position) || 0, duration: Number(p.duration) || 0 };
        }
      }
      if (typeof api.isPlaying === 'function') {
        const playing = api.isPlaying();
        if (typeof playing === 'boolean') out.playing = playing;
      }
      if (typeof api.getVolume === 'function') {
        const vol = api.getVolume();
        if (typeof vol === 'number') out.volume = vol;
      }
    } catch (_) {}
    return out;
  }

  function readMediaSession() {
    try {
      const ms = navigator.mediaSession;
      const meta = ms && ms.metadata;
      const state = (ms && ms.playbackState) || 'none';
      const actions = Object.keys(msHandlers);
      if (!meta || (!meta.title && !meta.artist)) return { state, actions, meta: null };
      let cover = '';
      let maxW = 0;
      for (const art of meta.artwork || []) {
        const w = parseInt(String(art.sizes || '').split('x')[0], 10) || 1;
        if (art.src && w >= maxW) {
          maxW = w;
          cover = art.src;
        }
      }
      return {
        state,
        actions,
        meta: { title: meta.title || '', artist: meta.artist || '', cover }
      };
    } catch (_) {
      return { state: 'none', actions: [], meta: null };
    }
  }

  function buildSnapshot() {
    const el = activeAudio();
    return {
      audio: el
        ? {
            paused: el.paused,
            currentTime: el.currentTime || 0,
            duration: Number.isFinite(el.duration) ? el.duration : 0,
            volume: el.volume,
            muted: el.muted
          }
        : null,
      session: readMediaSession(),
      ext: readExternalApi()
    };
  }

  function handleRequest(op, data) {
    if (op === 'snapshot') return { ok: true, snap: buildSnapshot() };

    if (op === 'ext') {
      const method = data && data.method;
      if (!ALLOWED_EXT.has(method)) return { ok: false };
      const api = window.externalAPI;
      if (!api || typeof api[method] !== 'function') return { ok: false };
      try {
        api[method](...(Array.isArray(data.args) ? data.args : []));
        return { ok: true };
      } catch (_) {
        return { ok: false };
      }
    }

    if (op === 'media') {
      const action = data && data.action;
      if (!ALLOWED_MS.has(action)) return { ok: false };
      const fn = msHandlers[action];
      if (typeof fn !== 'function') return { ok: false };
      try {
        fn({ action });
        return { ok: true };
      } catch (_) {
        return { ok: false };
      }
    }

    if (op === 'audio') {
      const el = activeAudio();
      if (!el) return { ok: false, code: 'NO_AUDIO' };
      switch (data && data.action) {
        case 'play':
          el.play().catch(() => {});
          return { ok: true };
        case 'pause':
          el.pause();
          return { ok: true };
        case 'seek': {
          const dur = Number.isFinite(el.duration) ? el.duration : 0;
          if (!dur) return { ok: false, code: 'NO_DURATION' };
          el.currentTime = Math.min(Math.max(0, Number(data.value) || 0), dur);
          return { ok: true };
        }
        case 'volume': {
          const v = Math.min(1, Math.max(0, Number(data.value) || 0));
          el.volume = v;
          if (v > 0) el.muted = false;
          return { ok: true };
        }
        case 'mute':
          el.muted = !el.muted;
          return { ok: true };
        default:
          return { ok: false };
      }
    }

    return { ok: false };
  }

  window.addEventListener('message', (ev) => {
    if (ev.source !== window || !ev.data || ev.data.channel !== CH_REQ) return;
    const { id, op, data } = ev.data;
    let result;
    try {
      result = handleRequest(op, data || {});
    } catch (_) {
      result = { ok: false };
    }
    window.postMessage({ channel: CH_RES, id, result }, '*');
  });
})();
