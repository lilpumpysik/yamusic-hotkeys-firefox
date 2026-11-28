// YaMusic Hotkeys — popup controller (MIT License)
(() => {
  const $ = (id) => document.getElementById(id);

  const el = {
    tabPlayer: $('tab-player'), tabKeys: $('tab-keys'),
    panePlayer: $('pane-player'), paneKeys: $('pane-keys'),
    stLoading: $('st-loading'), stEmpty: $('st-empty'), stPlayer: $('st-player'),
    loadingMsg: $('loading-msg'), emptyTitle: $('empty-title'), emptyDesc: $('empty-desc'),
    btnBg: $('btn-bg'), btnOpen: $('btn-open'),
    artGlow: $('art-glow'), artImg: $('art-img'),
    title: $('track-title'), artist: $('track-artist'),
    seekBox: $('seek-box'), seek: $('seek'), tCur: $('t-cur'), tDur: $('t-dur'),
    btnPrev: $('btn-prev'), btnPlay: $('btn-play'), btnNext: $('btn-next'),
    svgPlay: $('svg-play'), svgPause: $('svg-pause'),
    btnLike: $('btn-like'), btnMute: $('btn-mute'), vol: $('vol'),
    svgVolOn: $('svg-vol-on'), svgVolOff: $('svg-vol-off'), btnTab: $('btn-tab'),
    dotHost: $('dot-host'), hostTitle: $('host-title'), hostSub: $('host-sub'),
    chkGlobal: $('chk-global'), hostActions: $('host-actions'), btnCheckHost: $('btn-check-host'),
    chkLockUnlike: $('chk-lock-unlike'), bindList: $('bind-list'),
    btnReset: $('btn-reset'), btnFfKeys: $('btn-ff-keys'),
    toast: $('toast')
  };

  const ACTIONS = [
    { id: 'toggle', name: 'Пауза / Плей' },
    { id: 'next', name: 'Следующий трек' },
    { id: 'prev', name: 'Предыдущий трек' },
    { id: 'like', name: 'Нравится (лайк)' },
    { id: 'mute', name: 'Без звука' },
    { id: 'volume_up', name: 'Громкость +10%' },
    { id: 'volume_down', name: 'Громкость −10%' }
  ];

  const ERR_LABEL = {
    IN_USE: 'Занято другой программой',
    DUPLICATE: 'Повторяется с другой командой',
    UNKNOWN_KEY: 'Клавиша не поддерживается',
    INVALID_COMBO: 'Некорректное сочетание',
    REGISTER_FAILED: 'Не удалось назначить'
  };

  const CODE_MAP = {
    ArrowLeft: 'Left', ArrowRight: 'Right', ArrowUp: 'Up', ArrowDown: 'Down',
    Space: 'Space', Enter: 'Enter', Tab: 'Tab', Insert: 'Insert',
    Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown',
    Pause: 'Pause', ScrollLock: 'ScrollLock', PrintScreen: 'PrintScreen',
    Comma: 'Comma', Period: 'Period', Slash: 'Slash', Semicolon: 'Semicolon',
    Quote: 'Quote', BracketLeft: 'BracketLeft', BracketRight: 'BracketRight',
    Backslash: 'Backslash', Minus: 'Minus', Equal: 'Equal', Backquote: 'Backquote',
    NumpadMultiply: 'NumpadMultiply', NumpadAdd: 'NumpadAdd', NumpadSubtract: 'NumpadSubtract',
    NumpadDecimal: 'NumpadDecimal', NumpadDivide: 'NumpadDivide',
    MediaPlayPause: 'MediaPlayPause', MediaTrackNext: 'MediaNextTrack',
    MediaTrackPrevious: 'MediaPrevTrack', MediaStop: 'MediaStop',
    AudioVolumeMute: 'VolumeMute', AudioVolumeDown: 'VolumeDown', AudioVolumeUp: 'VolumeUp'
  };

  const STANDALONE = new Set([
    'Pause', 'ScrollLock', 'PrintScreen', 'Insert',
    'MediaPlayPause', 'MediaNextTrack', 'MediaPrevTrack', 'MediaStop',
    'VolumeMute', 'VolumeDown', 'VolumeUp',
    'NumpadMultiply', 'NumpadAdd', 'NumpadSubtract', 'NumpadDecimal', 'NumpadDivide'
  ]);
  for (let i = 1; i <= 24; i++) STANDALONE.add('F' + i);
  for (let i = 0; i <= 9; i++) STANDALONE.add('Numpad' + i);

  const PRETTY = {
    Left: '←', Right: '→', Up: '↑', Down: '↓',
    MediaPlayPause: 'Media Play', MediaNextTrack: 'Media Next', MediaPrevTrack: 'Media Prev',
    MediaStop: 'Media Stop', VolumeMute: 'Vol Mute', VolumeUp: 'Vol +', VolumeDown: 'Vol −',
    NumpadAdd: 'Num +', NumpadSubtract: 'Num −', NumpadMultiply: 'Num *', NumpadDivide: 'Num /', NumpadDecimal: 'Num .',
    Comma: ',', Period: '.', Slash: '/', Semicolon: ';', Quote: "'",
    BracketLeft: '[', BracketRight: ']', Backslash: '\\', Minus: '-', Equal: '=', Backquote: '`'
  };

  let curState = null;
  let cfgData = null;
  let activeTab = 'player';
  let recAction = null;
  let recPort = null;
  let pollId = null;
  let toastId = null;
  let volTimer = null;
  let busy = false;
  let seekDrag = false;
  let volDrag = false;

  const send = (msg) =>
    new Promise((resolve) => {
      chrome.runtime.sendMessage(msg, (res) => {
        if (chrome.runtime.lastError) resolve({ status: 'ERROR' });
        else resolve(res || { status: 'ERROR' });
      });
    });

  function showToast(text) {
    el.toast.textContent = text;
    el.toast.hidden = false;
    clearTimeout(toastId);
    toastId = setTimeout(() => (el.toast.hidden = true), 3400);
  }

  function fmtTime(sec) {
    const s = Math.max(0, Math.floor(sec || 0));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  }

  function fmtCombo(combo) {
    if (!combo) return 'Не задано';
    return combo
      .split('+')
      .map((p) => {
        const t = p.trim();
        if (/^Numpad\d$/.test(t)) return 'Num ' + t.slice(6);
        return PRETTY[t] || t;
      })
      .join(' + ');
  }

  function setRecording(action) {
    recAction = action;
    if (action && !recPort) {
      try {
        recPort = chrome.runtime.connect({ name: 'ymh-recorder' });
      } catch (_) {}
    } else if (!action && recPort) {
      try {
        recPort.disconnect();
      } catch (_) {}
      recPort = null;
    }
  }

  function switchTab(tab) {
    activeTab = tab;
    setRecording(null);
    const isPlayer = tab === 'player';
    el.panePlayer.hidden = !isPlayer;
    el.paneKeys.hidden = isPlayer;
    el.tabPlayer.classList.toggle('active', isPlayer);
    el.tabKeys.classList.toggle('active', !isPlayer);
    el.tabPlayer.setAttribute('aria-selected', String(isPlayer));
    el.tabKeys.setAttribute('aria-selected', String(!isPlayer));
    if (!isPlayer) {
      if (cfgData) renderKeys();
      loadConfig();
    }
  }

  function showPlayerSection(which) {
    el.stLoading.hidden = which !== 'loading';
    el.stEmpty.hidden = which !== 'empty';
    el.stPlayer.hidden = which !== 'player';
  }

  function renderPlayer(state) {
    curState = state;
    el.title.textContent = state.track.title || 'Ничего не играет';
    el.title.title = state.track.title || '';
    el.artist.textContent = state.track.artist || '';

    const cover = state.track.cover;
    if (cover) {
      if (el.artImg.dataset.src !== cover) {
        el.artImg.dataset.src = cover;
        el.artImg.onerror = () => {
          if (state.track.coverFallback && el.artImg.src !== state.track.coverFallback) {
            el.artImg.src = state.track.coverFallback;
          } else {
            el.artImg.hidden = true;
            el.artGlow.style.backgroundImage = '';
          }
        };
        el.artImg.onload = () => {
          el.artImg.hidden = false;
          el.artGlow.style.backgroundImage = `url("${el.artImg.src}")`;
        };
        el.artImg.src = cover;
      }
    } else {
      el.artImg.dataset.src = '';
      el.artImg.removeAttribute('src');
      el.artImg.hidden = true;
      el.artGlow.style.backgroundImage = '';
    }

    const playing = state.playing === true;
    el.svgPlay.style.display = playing ? 'none' : 'block';
    el.svgPause.style.display = playing ? 'block' : 'none';

    const c = state.caps || {};
    el.btnPlay.disabled = !c.play;
    el.btnPrev.disabled = !c.prev;
    el.btnNext.disabled = !c.next;
    el.btnLike.hidden = !c.like;
    el.btnMute.hidden = !c.mute;
    el.vol.hidden = !c.volume;
    el.seekBox.style.visibility = c.seek ? 'visible' : 'hidden';

    el.btnLike.setAttribute('aria-pressed', state.liked === true ? 'true' : 'false');

    if (!seekDrag) {
      const frac = state.duration > 0 ? Math.min(1, state.position / state.duration) : 0;
      el.seek.value = String(Math.round(frac * 1000));
      el.tCur.textContent = fmtTime(state.position);
    }
    el.tDur.textContent = state.duration > 0 ? fmtTime(state.duration) : '0:00';

    if (!volDrag && typeof state.volume === 'number') {
      el.vol.value = String(Math.round((state.muted ? 0 : state.volume) * 100));
    }
    el.svgVolOn.style.display = state.muted ? 'none' : 'block';
    el.svgVolOff.style.display = state.muted ? 'block' : 'none';
  }

  function applyStateResponse(res) {
    if (res.status === 'CONNECTED' && res.state) {
      showPlayerSection('player');
      renderPlayer(res.state);
    } else if (res.status === 'DISCONNECTED') {
      el.emptyTitle.textContent = 'Яндекс Музыка не открыта';
      el.emptyDesc.textContent = 'Откройте вкладку с плеером или запустите её закреплённой в фоне.';
      showPlayerSection('empty');
    } else {
      el.emptyTitle.textContent = 'Плеер не найден';
      el.emptyDesc.textContent =
        res.code === 'NO_PLAYER'
          ? 'Запустите любой трек на вкладке Яндекс Музыки.'
          : 'Обновите вкладку Яндекс Музыки (F5) и попробуйте снова.';
      showPlayerSection('empty');
    }
  }

  async function poll() {
    if (document.hidden) return schedulePoll(2000);
    if (!busy && activeTab === 'player') {
      const res = await send({ type: 'YMH_GET_STATE' });
      if (!busy) applyStateResponse(res);
      schedulePoll(res.status === 'CONNECTED' ? 1000 : 2500);
    } else {
      schedulePoll(1000);
    }
  }

  function schedulePoll(ms) {
    clearTimeout(pollId);
    pollId = setTimeout(poll, ms);
  }

  async function runCmd(cmd, payload) {
    busy = true;
    try {
      const res = await send({ type: 'YMH_CMD', cmd, payload });
      applyStateResponse(res);
    } finally {
      busy = false;
    }
  }

  // -------------------------------------------------------------------------
  // Hotkeys view
  // -------------------------------------------------------------------------

  function updateTooltips() {
    if (!cfgData) return;
    const cfg = cfgData.config || {};
    const nat = cfgData.native || {};
    const bmap = {};
    for (const c of cfgData.browserCommands || []) {
      if (c.shortcut) bmap[c.name] = c.shortcut;
    }
    const keyOf = (id) => (cfg.globalEnabled && nat.connected && cfg.bindings[id]) || bmap[id] || '';
    const tip = (base, id) => {
      const k = keyOf(id);
      return k ? `${base} (${fmtCombo(k)})` : base;
    };
    el.btnPlay.title = tip('Играть / Пауза', 'toggle');
    el.btnNext.title = tip('Следующий трек', 'next');
    el.btnPrev.title = tip('Предыдущий трек', 'prev');
    el.btnLike.title = tip('Нравится', 'like');
    el.btnMute.title = tip('Звук', 'mute');
  }

  function renderKeys() {
    if (!cfgData) return;
    const cfg = cfgData.config || { globalEnabled: false, lockUnlike: true, bindings: {} };
    const nat = cfgData.native || {};
    const results = nat.results || {};

    el.chkGlobal.checked = !!(cfg.globalEnabled && nat.hasPermission);
    el.chkLockUnlike.checked = !!cfg.lockUnlike;

    if (!cfg.globalEnabled || !nat.hasPermission) {
      el.dotHost.dataset.st = 'off';
      el.hostTitle.textContent = 'Глобально (в играх): выкл.';
      el.hostSub.textContent = 'Включите для работы поверх игр (нужен лёгкий helper ~1 МБ RAM).';
      el.hostActions.hidden = true;
    } else if (nat.connected) {
      el.dotHost.dataset.st = 'ok';
      el.hostTitle.textContent = 'Глобально: подключено';
      el.hostSub.textContent = 'Работают поверх игр и при свёрнутом Firefox.';
      el.hostActions.hidden = true;
    } else {
      el.dotHost.dataset.st = 'warn';
      el.hostTitle.textContent = 'Глобально: нужен helper';
      el.hostSub.textContent =
        'Firefox не ловит клавиши вне браузера. Скачайте лёгкий Rust-helper (~1 МБ RAM), запустите 1 раз (файл потом можно удалить) и нажмите «Проверить».';
      el.hostActions.hidden = false;
    }

    el.bindList.textContent = '';
    for (const act of ACTIONS) {
      const combo = (cfg.bindings && cfg.bindings[act.id]) || '';
      const r = cfg.globalEnabled && nat.connected ? results[act.id] : null;
      const err = r && r.ok === false ? r.error : null;
      const isRec = recAction === act.id;

      const row = document.createElement('div');
      row.className = 'bind-row';

      const meta = document.createElement('div');
      meta.className = 'bind-meta';
      const name = document.createElement('span');
      name.className = 'bind-name';
      name.textContent = act.name;
      meta.appendChild(name);
      if (err) {
        const e = document.createElement('span');
        e.className = 'bind-err';
        e.textContent = ERR_LABEL[err] || 'Ошибка';
        meta.appendChild(e);
      }

      const right = document.createElement('div');
      right.className = 'bind-right';

      const kbtn = document.createElement('button');
      kbtn.type = 'button';
      kbtn.className = 'key-btn';
      if (isRec) {
        kbtn.classList.add('rec');
        kbtn.textContent = 'Нажмите клавиши…';
      } else {
        if (!combo) kbtn.classList.add('empty');
        if (err) kbtn.classList.add('err');
        kbtn.textContent = fmtCombo(combo);
      }
      kbtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        setRecording(recAction === act.id ? null : act.id);
        renderKeys();
      });
      right.appendChild(kbtn);

      if (combo && !isRec) {
        const clr = document.createElement('button');
        clr.type = 'button';
        clr.className = 'clr-btn';
        clr.textContent = '×';
        clr.title = 'Очистить';
        clr.addEventListener('click', (ev) => {
          ev.stopPropagation();
          saveBinding(act.id, '');
        });
        right.appendChild(clr);
      }

      row.appendChild(meta);
      row.appendChild(right);
      el.bindList.appendChild(row);
    }

    updateTooltips();
  }

  async function loadConfig() {
    const res = await send({ type: 'YMH_GET_CONFIG' });
    if (res && res.ok) {
      cfgData = res;
      if (activeTab === 'keys') renderKeys();
      else updateTooltips();
    }
  }

  async function saveBinding(action, combo) {
    recAction = null;
    const res = await send({ type: 'YMH_SET_CONFIG', bindings: { [action]: combo } });
    setRecording(null);
    if (res && res.ok) {
      cfgData = { ...(cfgData || {}), config: res.config, native: res.native };
      renderKeys();
    }
  }

  function parseEventCombo(ev) {
    const code = ev.code || '';
    if (/^(Control|Alt|Shift|Meta)(Left|Right)$/.test(code) || ['Control', 'Alt', 'Shift', 'Meta'].includes(ev.key)) {
      return { pending: true };
    }
    const hasMod = ev.ctrlKey || ev.altKey || ev.shiftKey || ev.metaKey;
    if (!hasMod && (code === 'Escape' || ev.key === 'Escape')) return { cancel: true };
    if (!hasMod && (code === 'Backspace' || code === 'Delete')) return { clear: true };

    let key = null;
    if (/^Key[A-Z]$/.test(code)) key = code.slice(3);
    else if (/^Digit[0-9]$/.test(code)) key = code.slice(5);
    else if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) key = code;
    else if (/^Numpad[0-9]$/.test(code)) key = code;
    else if (CODE_MAP[code]) key = CODE_MAP[code];
    else if (ev.key && CODE_MAP[ev.key]) key = CODE_MAP[ev.key];

    if (!key) return { unsupported: true };
    if (!hasMod && !STANDALONE.has(key)) return { needMod: true };

    const parts = [];
    if (ev.ctrlKey) parts.push('Ctrl');
    if (ev.altKey) parts.push('Alt');
    if (ev.shiftKey) parts.push('Shift');
    if (ev.metaKey) parts.push('Win');
    parts.push(key);
    return { combo: parts.join('+') };
  }

  // -------------------------------------------------------------------------
  // Event wiring
  // -------------------------------------------------------------------------

  el.tabPlayer.addEventListener('click', () => switchTab('player'));
  el.tabKeys.addEventListener('click', () => switchTab('keys'));

  el.btnPlay.addEventListener('click', () => runCmd('toggle'));
  el.btnPrev.addEventListener('click', () => runCmd('prev'));
  el.btnNext.addEventListener('click', () => runCmd('next'));
  el.btnLike.addEventListener('click', () => runCmd('like'));
  el.btnMute.addEventListener('click', () => runCmd('mute'));

  el.seek.addEventListener('pointerdown', () => (seekDrag = true));
  el.seek.addEventListener('input', () => {
    if (curState) el.tCur.textContent = fmtTime((Number(el.seek.value) / 1000) * curState.duration);
  });
  el.seek.addEventListener('change', async () => {
    await runCmd('seek', { fraction: Number(el.seek.value) / 1000 });
    seekDrag = false;
  });

  el.vol.addEventListener('pointerdown', () => (volDrag = true));
  el.vol.addEventListener('input', () => {
    const v = Number(el.vol.value) / 100;
    clearTimeout(volTimer);
    volTimer = setTimeout(() => send({ type: 'YMH_CMD', cmd: 'volume', payload: { value: v } }), 80);
  });
  el.vol.addEventListener('change', () => setTimeout(() => (volDrag = false), 250));

  el.btnOpen.addEventListener('click', async () => {
    await send({ type: 'YMH_OPEN' });
    window.close();
  });
  el.btnTab.addEventListener('click', async () => {
    await send({ type: 'YMH_OPEN' });
    window.close();
  });
  el.btnBg.addEventListener('click', async () => {
    el.loadingMsg.textContent = 'Запускаем Яндекс Музыку в фоне…';
    showPlayerSection('loading');
    await send({ type: 'YMH_OPEN_BG' });
    poll();
  });

  el.chkGlobal.addEventListener('change', async () => {
    setRecording(null);
    const want = el.chkGlobal.checked;
    if (want) {
      try {
        const permApi = typeof browser !== 'undefined' && browser.permissions ? browser.permissions : chrome.permissions;
        const granted = await permApi.request({ permissions: ['nativeMessaging'] });
        if (!granted) {
          el.chkGlobal.checked = false;
          showToast('Разрешение не выдано — глобальные клавиши выключены.');
          return;
        }
      } catch (_) {
        el.chkGlobal.checked = false;
        showToast('Не удалось запросить разрешение nativeMessaging.');
        return;
      }
    }
    const res = await send({ type: 'YMH_SET_CONFIG', globalEnabled: want });
    if (res && res.ok) {
      cfgData = { ...(cfgData || {}), config: res.config, native: res.native };
      renderKeys();
    }
  });

  el.chkLockUnlike.addEventListener('change', async () => {
    setRecording(null);
    const res = await send({ type: 'YMH_SET_CONFIG', lockUnlike: el.chkLockUnlike.checked });
    if (res && res.ok) {
      cfgData = { ...(cfgData || {}), config: res.config, native: res.native };
      renderKeys();
    }
  });

  el.btnCheckHost.addEventListener('click', async () => {
    el.hostTitle.textContent = 'Глобально: подключение…';
    const res = await send({ type: 'YMH_RECONNECT' });
    if (res && res.ok) {
      cfgData = { ...(cfgData || {}), config: res.config, native: res.native };
      renderKeys();
      showToast(res.native && res.native.connected ? 'Helper подключён!' : 'Helper не найден. Запустите yamusic-hotkeys-helper.exe');
    }
  });

  el.btnReset.addEventListener('click', async () => {
    setRecording(null);
    const res = await send({ type: 'YMH_RESET_CONFIG' });
    if (res && res.ok) {
      cfgData = { ...(cfgData || {}), config: res.config, native: res.native };
      renderKeys();
      showToast('Настройки сброшены по умолчанию.');
    }
  });

  el.btnFfKeys.addEventListener('click', async () => {
    try {
      const api = typeof browser !== 'undefined' && browser.commands ? browser.commands : chrome.commands;
      if (api && typeof api.openShortcutSettings === 'function') {
        await api.openShortcutSettings();
        window.close();
        return;
      }
    } catch (_) {}
    showToast('about:addons → шестерёнка → Управление сочетаниями клавиш.');
  });

  document.addEventListener('click', () => {
    if (recAction) {
      setRecording(null);
      renderKeys();
    }
  });

  document.addEventListener(
    'keydown',
    (ev) => {
      if (activeTab !== 'keys' || !recAction) return;
      ev.preventDefault();
      ev.stopPropagation();
      const parsed = parseEventCombo(ev);
      if (parsed.pending) return;
      if (parsed.cancel) {
        setRecording(null);
        renderKeys();
        return;
      }
      if (parsed.clear) {
        saveBinding(recAction, '');
        return;
      }
      if (parsed.needMod) {
        showToast('Добавьте Ctrl, Alt, Shift или Win — либо нажмите F1–F24 / Numpad / медиаклавишу.');
        return;
      }
      if (parsed.unsupported) {
        showToast('Эта клавиша не поддерживается.');
        return;
      }
      saveBinding(recAction, parsed.combo);
    },
    true
  );

  (async function start() {
    try {
      const { lastState } = await chrome.storage.local.get('lastState');
      if (lastState && lastState.hasPlayer) {
        showPlayerSection('player');
        renderPlayer(lastState);
      } else {
        showPlayerSection('loading');
      }
    } catch (_) {}
    loadConfig();
    poll();
  })();
})();
