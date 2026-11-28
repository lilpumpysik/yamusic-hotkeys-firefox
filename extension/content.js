// YaMusic Hotkeys — lightweight content script (zero MutationObserver, MIT License)
(() => {
  if (window.__ymhContentReady) return;
  window.__ymhContentReady = true;

  const CH_REQ = 'YMH_PAGE_REQ';
  const CH_RES = 'YMH_PAGE_RES';
  const CH_EVT = 'YMH_PAGE_EVT';

  const SEL = {
    root: [
      '[data-test-id="PLAYERBAR_DESKTOP"]',
      '[class*="PlayerBarDesktop"]',
      '[class*="PlayerBar"]',
      '.bar-below'
    ],
    play: [
      '[data-test-id="PLAY_BUTTON"]',
      '[data-test-id="PLAYERBAR_DESKTOP_PLAY_BUTTON"]',
      'button[aria-label="Пауза"]',
      'button[aria-label="Играть"]',
      'button[aria-label="Воспроизвести"]',
      'button[aria-label="Pause"]',
      'button[aria-label="Play"]',
      '.player-controls__btn_play'
    ],
    next: [
      '[data-test-id="NEXT_TRACK_BUTTON"]',
      '[data-test-id="PLAYERBAR_DESKTOP_NEXT_BUTTON"]',
      'button[aria-label="Следующий трек"]',
      'button[aria-label="Next"]',
      '.player-controls__btn_next'
    ],
    prev: [
      '[data-test-id="PREVIOUS_TRACK_BUTTON"]',
      '[data-test-id="PLAYERBAR_DESKTOP_PREVIOUS_BUTTON"]',
      'button[aria-label="Предыдущий трек"]',
      'button[aria-label="Previous"]',
      '.player-controls__btn_prev'
    ],
    like: [
      '[data-test-id="LIKE_BUTTON"]',
      '[data-test-id="PLAYERBAR_DESKTOP_LIKE_BUTTON"]',
      'button[aria-label="Нравится"]',
      'button[aria-label="Мне нравится"]',
      'button[aria-label="Убрать лайк"]',
      'button[aria-label="Убрать из избранного"]',
      'button[aria-label="Like"]',
      'button[aria-label="Unlike"]',
      '.player-controls__like .d-like'
    ],
    title: [
      '[data-test-id="TRACK_TITLE"]',
      '[class*="PlayerBar"] [class*="Meta_title"]',
      '.player-controls__track .track__title'
    ],
    artist: [
      '[data-test-id="SEPARATED_ARTIST_TITLE"]',
      '[class*="PlayerBar"] [class*="Meta_artistCaption"]',
      '.player-controls__track .d-artists a'
    ],
    cover: [
      '[data-test-id="PLAYERBAR_DESKTOP_COVER_CONTAINER"] img',
      '[class*="PlayerBar"] img[src*="avatars.yandex.net"]',
      '.player-controls__track .entity-cover__image'
    ]
  };

  const RE_LIKED = /убрать|удалить|снять|больше не нравится|не нравится|в избранном|в коллекции|unlike|remove|liked/i;
  const RE_PAUSE = /пауза|приостановить|pause/i;
  const RE_PLAY = /играть|воспроизвести|слушать|play/i;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();

  const reqPrefix = Math.random().toString(36).slice(2, 8);
  const pending = new Map();
  let reqSeq = 0;

  function callBridge(op, data, timeout = 600) {
    return new Promise((resolve) => {
      const id = reqPrefix + ++reqSeq;
      const timer = setTimeout(() => {
        pending.delete(id);
        resolve(null);
      }, timeout);
      pending.set(id, (res) => {
        clearTimeout(timer);
        resolve(res);
      });
      window.postMessage({ channel: CH_REQ, id, op, data: data || {} }, '*');
    });
  }

  let pushTimer = null;
  let lastSig = '';
  let dead = false;

  function schedulePush() {
    if (dead || pushTimer) return;
    pushTimer = setTimeout(async () => {
      pushTimer = null;
      if (dead) return;
      try {
        const state = await readState();
        const sig = `${state.track.title}|${state.track.artist}|${state.playing}|${state.liked}`;
        if (sig === lastSig) return;
        lastSig = sig;
        await chrome.runtime.sendMessage({ type: 'YMH_STATE_PUSH', state });
      } catch (_) {
        dead = true;
      }
    }, 600);
  }

  window.addEventListener('message', (ev) => {
    if (ev.source !== window || !ev.data) return;
    if (ev.data.channel === CH_RES) {
      const cb = pending.get(ev.data.id);
      if (cb) {
        pending.delete(ev.data.id);
        cb(ev.data.result);
      }
    } else if (ev.data.channel === CH_EVT) {
      schedulePush();
    }
  });

  function firstMatch(list, root) {
    const scope = root || document;
    for (const s of list) {
      const el = scope.querySelector(s);
      if (el) return el;
    }
    return null;
  }

  function findPlayerRoot() {
    return firstMatch(SEL.root, document);
  }

  function findBtn(key) {
    const root = findPlayerRoot();
    const el = root ? firstMatch(SEL[key], root) : firstMatch(SEL[key].filter((s) => s.includes('data-test-id')), document);
    if (!el) return null;
    const btn = el.matches('button,[role="button"]') ? el : el.closest('button,[role="button"]') || el;
    return btn && btn.tagName !== 'A' ? btn : null;
  }

  function readDomPlaying(btn) {
    if (!btn) return null;
    const use = btn.querySelector('use');
    const txt =
      (btn.getAttribute('aria-label') || '') +
      ' ' +
      (btn.getAttribute('title') || '') +
      ' ' +
      (use ? use.getAttribute('href') || use.getAttribute('xlink:href') || '' : '');
    if (RE_PAUSE.test(txt)) return true;
    if (RE_PLAY.test(txt)) return false;
    return null;
  }

  function readDomLiked(btn) {
    if (!btn) return null;
    const pressed = btn.getAttribute('aria-pressed') ?? btn.getAttribute('aria-checked');
    if (pressed === 'true') return true;
    if (pressed === 'false') return false;

    const use = btn.querySelector('use');
    const href = use ? use.getAttribute('href') || use.getAttribute('xlink:href') || '' : '';
    if (/(^|[#/_-])(liked|heart[_-]?fill|filled|like[_-]?active)/i.test(href)) return true;

    const label = (btn.getAttribute('aria-label') || '') + ' ' + (btn.getAttribute('title') || '');
    if (RE_LIKED.test(label)) return true;

    const cls = String(btn.className && btn.className.baseVal !== undefined ? btn.className.baseVal : btn.className || '');
    if (/(^|[\s_-])(active|liked|checked|pressed)([\s_-]|$)|d-like_on/i.test(cls)) return true;
    if (btn.querySelector('.d-icon_liked,[class*="liked" i],[class*="filled" i]')) return true;
    return null;
  }

  function readDomTrack() {
    const root = findPlayerRoot() || document;
    const titleEl = firstMatch(SEL.title, root) || firstMatch(SEL.title, document);
    let artistNodes = [];
    for (const s of SEL.artist) {
      const found = root.querySelectorAll(s);
      if (found.length) {
        artistNodes = [...found];
        break;
      }
    }
    const coverEl = firstMatch(SEL.cover, root) || firstMatch(SEL.cover, document);
    let cover = coverEl ? coverEl.currentSrc || coverEl.src || '' : '';
    if (cover.startsWith('//')) cover = 'https:' + cover;
    return {
      title: titleEl ? clean(titleEl.textContent) : '',
      artist: [...new Set(artistNodes.map((n) => clean(n.textContent)).filter(Boolean))].join(', '),
      cover
    };
  }

  async function readState() {
    const res = await callBridge('snapshot');
    const snap = (res && res.ok && res.snap) || {};
    const audio = snap.audio || null;
    const session = snap.session || { state: 'none', actions: [], meta: null };
    const ext = snap.ext || null;

    const playBtn = findBtn('play');
    const nextBtn = findBtn('next');
    const prevBtn = findBtn('prev');
    const likeBtn = findBtn('like');
    const domTrack = readDomTrack();

    const title = (ext && ext.track && ext.track.title) || (session.meta && session.meta.title) || domTrack.title || '';
    const artist = (ext && ext.track && ext.track.artist) || (session.meta && session.meta.artist) || domTrack.artist || '';
    const rawCover = (ext && ext.track && ext.track.cover) || (session.meta && session.meta.cover) || domTrack.cover || '';
    const cover = rawCover ? rawCover.replace(/\/(\d+)x\1(?=($|\?))/, '/400x400') : '';

    let playing = null;
    if (audio) playing = !audio.paused;
    else if (session.state === 'playing') playing = true;
    else if (session.state === 'paused') playing = false;
    else if (ext && typeof ext.playing === 'boolean') playing = ext.playing;
    else playing = readDomPlaying(playBtn);

    let liked = ext && ext.track ? ext.track.liked : null;
    if (liked === null || liked === undefined) liked = readDomLiked(likeBtn);

    const position = audio ? audio.currentTime : ext && ext.progress ? ext.progress.position : 0;
    const duration = audio && audio.duration ? audio.duration : ext && ext.progress ? ext.progress.duration : 0;
    const volume = audio ? audio.volume : ext && typeof ext.volume === 'number' ? ext.volume : null;
    const hasExt = !!(ext && ext.available);
    const acts = session.actions || [];

    return {
      hasPlayer: !!(title || playBtn || audio || hasExt || acts.length),
      track: { title, artist, cover, coverFallback: rawCover },
      playing,
      liked: liked === undefined ? null : liked,
      position: position || 0,
      duration: duration || 0,
      volume,
      muted: audio ? audio.muted : false,
      caps: {
        play: hasExt || acts.includes('play') || acts.includes('pause') || !!playBtn || !!audio,
        next: hasExt || acts.includes('nexttrack') || !!nextBtn,
        prev: hasExt || acts.includes('previoustrack') || !!prevBtn,
        like: hasExt || !!likeBtn,
        seek: !!(audio && duration > 0),
        volume: !!audio || (hasExt && volume !== null),
        mute: !!audio
      }
    };
  }

  async function tryChain(extMethod, msAction, btnKey) {
    let r = await callBridge('ext', { method: extMethod });
    if (r && r.ok) return { ok: true };
    if (msAction) {
      r = await callBridge('media', { action: msAction });
      if (r && r.ok) return { ok: true };
    }
    const btn = findBtn(btnKey);
    if (btn) {
      btn.click();
      return { ok: true };
    }
    return { ok: false, code: 'NO_CONTROL' };
  }

  async function runAction(cmd, payload) {
    switch (cmd) {
      case 'toggle': {
        const st = await readState();
        const want = st.playing === true ? 'pause' : 'play';
        const r = await tryChain('togglePause', st.playing !== null ? want : null, 'play');
        if (r.ok) return r;
        const a = await callBridge('audio', { action: want });
        return a && a.ok ? { ok: true } : { ok: false, code: 'NO_CONTROL' };
      }
      case 'next':
        return tryChain('next', 'nexttrack', 'next');
      case 'prev':
        return tryChain('prev', 'previoustrack', 'prev');
      case 'like': {
        if (payload && payload.onlyAdd) {
          const st = await readState();
          if (st.liked === true) return { ok: true, code: 'ALREADY_LIKED' };
        }
        return tryChain('toggleLike', null, 'like');
      }
      case 'mute': {
        const r = await callBridge('audio', { action: 'mute' });
        return r && r.ok ? { ok: true } : { ok: false, code: 'NO_AUDIO' };
      }
      case 'volume': {
        const v = Math.min(1, Math.max(0, Number(payload && payload.value) || 0));
        let r = await callBridge('audio', { action: 'volume', value: v });
        if (r && r.ok) return { ok: true };
        r = await callBridge('ext', { method: 'setVolume', args: [v] });
        return r && r.ok ? { ok: true } : { ok: false, code: 'NO_AUDIO' };
      }
      case 'volume_up':
      case 'volume_down': {
        const delta = cmd === 'volume_up' ? 0.1 : -0.1;
        const st = await readState();
        const base = typeof st.volume === 'number' ? st.volume : 1;
        const v = Math.min(1, Math.max(0, Math.round((base + delta) * 100) / 100));
        let r = await callBridge('audio', { action: 'volume', value: v });
        if (r && r.ok) return { ok: true };
        r = await callBridge('ext', { method: 'setVolume', args: [v] });
        return r && r.ok ? { ok: true } : { ok: false, code: 'NO_AUDIO' };
      }
      case 'seek': {
        const st = await readState();
        if (!st.duration) return { ok: false, code: 'NO_DURATION' };
        const frac = Math.min(1, Math.max(0, Number(payload && payload.fraction) || 0));
        const r = await callBridge('audio', { action: 'seek', value: frac * st.duration });
        return r && r.ok ? { ok: true } : { ok: false, code: 'NO_AUDIO' };
      }
      default:
        return { ok: false, code: 'UNKNOWN' };
    }
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || typeof msg.type !== 'string') return;
    if (msg.type === 'YMH_PING') {
      sendResponse({ ok: true });
      return;
    }
    if (msg.type === 'YMH_GET_STATE') {
      readState()
        .then((state) => sendResponse({ ok: true, state }))
        .catch(() => sendResponse({ ok: false }));
      return true;
    }
    if (msg.type === 'YMH_CMD') {
      runAction(msg.cmd, msg.payload)
        .then(async (res) => {
          await sleep(160);
          const state = await readState();
          sendResponse({ ok: !!res.ok, code: res.code, state });
        })
        .catch(() => sendResponse({ ok: false, code: 'EXCEPTION' }));
      return true;
    }
  });

  schedulePush();
})();
