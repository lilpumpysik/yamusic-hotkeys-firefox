// YaMusic Hotkeys — MV3 background controller (MIT License)
const YANDEX_HOSTS = [
  'https://music.yandex.ru/*',
  'https://music.yandex.com/*',
  'https://music.yandex.by/*',
  'https://music.yandex.kz/*',
  'https://music.yandex.uz/*'
];
const MUSIC_HOME = 'https://music.yandex.ru/';
const NATIVE_HOST_NAME = 'yamusic_hotkeys_helper';
const WATCHDOG_ALARM = 'ymh-native-watchdog';
const ACTIONS = ['toggle', 'next', 'prev', 'like', 'mute', 'volume_up', 'volume_down'];
const ACTION_SET = new Set(ACTIONS);

const DEFAULT_SETTINGS = {
  globalEnabled: false,
  lockUnlike: true,
  bindings: {
    toggle: 'Ctrl+Alt+P',
    next: 'Ctrl+Alt+Right',
    prev: 'Ctrl+Alt+Left',
    like: 'Ctrl+Alt+L',
    mute: '',
    volume_up: '',
    volume_down: ''
  }
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let nativePort = null;
let nativePaused = false;
let intentionalClose = false;
let reconnectTimer = null;
let reconnectTries = 0;
let recorderCount = 0;
let waiters = [];
let lastFire = { action: '', at: 0 };

const nativeStatus = {
  hasPermission: false,
  connected: false,
  hostVersion: null,
  error: null,
  results: {}
};

function snapshotNativeStatus() {
  return {
    hasPermission: nativeStatus.hasPermission,
    connected: nativeStatus.connected,
    hostVersion: nativeStatus.hostVersion,
    error: nativeStatus.error,
    results: { ...nativeStatus.results }
  };
}

function normalizeSettings(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const b = src.bindings && typeof src.bindings === 'object' ? src.bindings : {};
  const bindings = {};
  for (const act of ACTIONS) {
    bindings[act] = Object.prototype.hasOwnProperty.call(b, act)
      ? typeof b[act] === 'string'
        ? b[act].trim()
        : ''
      : DEFAULT_SETTINGS.bindings[act];
  }
  return {
    globalEnabled: typeof src.globalEnabled === 'boolean' ? src.globalEnabled : DEFAULT_SETTINGS.globalEnabled,
    lockUnlike: typeof src.lockUnlike === 'boolean' ? src.lockUnlike : DEFAULT_SETTINGS.lockUnlike,
    bindings
  };
}

async function getSettings() {
  const { ymhSettings } = await chrome.storage.local.get('ymhSettings');
  return normalizeSettings(ymhSettings);
}

async function checkNativePermission() {
  try {
    const granted = await chrome.permissions.contains({ permissions: ['nativeMessaging'] });
    nativeStatus.hasPermission = !!granted;
    return !!granted;
  } catch (_) {
    nativeStatus.hasPermission = false;
    return false;
  }
}

function wakeWaiters() {
  const list = waiters;
  waiters = [];
  for (const fn of list) {
    try {
      fn();
    } catch (_) {}
  }
}

function waitNativeUpdate(ms = 1200) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(t);
      const i = waiters.indexOf(finish);
      if (i !== -1) waiters.splice(i, 1);
      resolve();
    };
    const t = setTimeout(finish, ms);
    waiters.push(finish);
  });
}

// ---------------------------------------------------------------------------
// Tab management & Yandex Music communication
// ---------------------------------------------------------------------------

async function findMusicTab() {
  const tabs = await chrome.tabs.query({ url: YANDEX_HOSTS });
  if (!tabs.length) return null;
  const { lastTabId } = await chrome.storage.local.get('lastTabId');
  const rank = (t) => (t.audible ? 1e15 : 0) + (t.id === lastTabId ? 1e14 : 0) + (t.lastAccessed || 0);
  tabs.sort((a, b) => rank(b) - rank(a));
  return tabs[0];
}

function waitTabReady(tabId, ms = 12000) {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      chrome.tabs.onUpdated.removeListener(onUpd);
      clearTimeout(timer);
      resolve();
    };
    const onUpd = (id, info) => {
      if (id === tabId && info.status === 'complete') finish();
    };
    chrome.tabs.onUpdated.addListener(onUpd);
    const timer = setTimeout(finish, ms);
    chrome.tabs.get(tabId).then((t) => t && t.status === 'complete' && finish()).catch(finish);
  });
}

function sendTab(tabId, msg, ms = 3000) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout')), ms);
    chrome.tabs
      .sendMessage(tabId, msg)
      .then((res) => {
        clearTimeout(t);
        resolve(res);
      })
      .catch((err) => {
        clearTimeout(t);
        reject(err);
      });
  });
}

async function ensureInjected(tab) {
  if (tab.discarded) {
    await chrome.tabs.reload(tab.id).catch(() => {});
    await waitTabReady(tab.id);
    await sleep(400);
  } else if (tab.status === 'loading') {
    await waitTabReady(tab.id);
  }
  try {
    await sendTab(tab.id, { type: 'YMH_PING' }, 700);
    return true;
  } catch (_) {}
  try {
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, world: 'MAIN', files: ['bridge.js'] });
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] });
    await sleep(150);
    await sendTab(tab.id, { type: 'YMH_PING' }, 900);
    return true;
  } catch (_) {
    return false;
  }
}

async function remember(tabId, state) {
  const data = { lastTabId: tabId };
  if (state) data.lastState = state;
  await chrome.storage.local.set(data);
}

async function handleGetState() {
  const tab = await findMusicTab();
  if (!tab) return { status: 'DISCONNECTED' };
  if (!(await ensureInjected(tab))) return { status: 'ERROR', code: 'NO_CONTENT' };
  try {
    const res = await sendTab(tab.id, { type: 'YMH_GET_STATE' });
    if (!res || !res.ok) return { status: 'ERROR', code: 'NO_CONTENT' };
    if (!res.state || !res.state.hasPlayer) return { status: 'ERROR', code: 'NO_PLAYER' };
    await remember(tab.id, res.state);
    return { status: 'CONNECTED', state: res.state };
  } catch (_) {
    return { status: 'ERROR', code: 'NO_CONTENT' };
  }
}

async function handleCmd(cmd, payload) {
  const tab = await findMusicTab();
  if (!tab) return { status: 'DISCONNECTED' };
  if (!(await ensureInjected(tab))) return { status: 'ERROR', code: 'NO_CONTENT' };
  try {
    const res = await sendTab(tab.id, { type: 'YMH_CMD', cmd, payload }, 5000);
    if (!res) return { status: 'ERROR', code: 'NO_CONTENT' };
    if (res.state && res.state.hasPlayer) await remember(tab.id, res.state);
    if (!res.state || !res.state.hasPlayer) return { status: 'ERROR', code: 'NO_PLAYER' };
    return { status: 'CONNECTED', ok: !!res.ok, cmdCode: res.code, state: res.state };
  } catch (_) {
    return { status: 'ERROR', code: 'NO_CONTENT' };
  }
}

async function handleOpenTab(background) {
  const existing = await findMusicTab();
  if (existing) {
    if (!background) {
      await chrome.tabs.update(existing.id, { active: true });
      await chrome.windows.update(existing.windowId, { focused: true });
    }
    return { status: 'CONNECTED' };
  }
  const created = await chrome.tabs.create({ url: MUSIC_HOME, active: !background, pinned: !!background });
  if (background) {
    await waitTabReady(created.id);
    await sleep(600);
  }
  return { status: 'DISCONNECTED' };
}

async function triggerShortcut(action) {
  if (!ACTION_SET.has(action)) return;
  const now = Date.now();
  if (lastFire.action === action && now - lastFire.at < 150) return;
  lastFire = { action, at: now };

  let payload;
  if (action === 'like') {
    const cfg = await getSettings();
    if (cfg.lockUnlike) payload = { onlyAdd: true };
  }
  await handleCmd(action, payload).catch(() => {});
}

// ---------------------------------------------------------------------------
// Optional Native Messaging host for global hotkeys over games
// ---------------------------------------------------------------------------

function disconnectNative() {
  clearTimeout(reconnectTimer);
  reconnectTimer = null;
  reconnectTries = 0;
  intentionalClose = true;
  if (nativePort) {
    try {
      nativePort.disconnect();
    } catch (_) {}
    nativePort = null;
  }
  nativePaused = false;
  nativeStatus.connected = false;
  nativeStatus.hostVersion = null;
  nativeStatus.error = null;
  nativeStatus.results = {};
  wakeWaiters();
}

function pushBindings(bindings) {
  if (!nativePort) return false;
  nativePaused = false;
  try {
    nativePort.postMessage({ type: 'set_hotkeys', bindings });
    return true;
  } catch (_) {
    return false;
  }
}

async function connectNative(manual = false, prefetched = null) {
  const hasPerm = await checkNativePermission();
  const cfg = prefetched || (await getSettings());

  if (!cfg.globalEnabled || !hasPerm) {
    disconnectNative();
    return false;
  }
  if (nativePort) {
    pushBindings(cfg.bindings);
    return true;
  }
  if (!manual && nativeStatus.error === 'NOT_INSTALLED') return false;

  clearTimeout(reconnectTimer);
  reconnectTimer = null;
  intentionalClose = false;
  if (manual) {
    reconnectTries = 0;
    nativeStatus.error = null;
  }

  let port;
  try {
    port = chrome.runtime.connectNative(NATIVE_HOST_NAME);
  } catch (_) {
    nativeStatus.connected = false;
    nativeStatus.error = 'NOT_INSTALLED';
    wakeWaiters();
    return false;
  }

  nativePort = port;

  port.onMessage.addListener((msg) => {
    if (port !== nativePort || !msg || typeof msg !== 'object') return;
    if (msg.type === 'ping') {
      try {
        port.postMessage({ type: 'pong' });
      } catch (_) {}
      return;
    }
    if (msg.type === 'hotkeys_status') {
      nativeStatus.connected = true;
      nativeStatus.hostVersion = msg.version || null;
      nativeStatus.error = null;
      nativeStatus.results = msg.results && typeof msg.results === 'object' ? msg.results : {};
      reconnectTries = 0;
      wakeWaiters();
      return;
    }
    if (msg.type === 'hotkey' && typeof msg.action === 'string') {
      triggerShortcut(msg.action);
    }
  });

  port.onDisconnect.addListener((p) => {
    if (port !== nativePort) return;
    nativePort = null;
    nativePaused = false;
    nativeStatus.connected = false;
    nativeStatus.results = {};
    if (intentionalClose) {
      nativeStatus.error = null;
      wakeWaiters();
      return;
    }
    const errObj = (p && p.error) || chrome.runtime.lastError;
    const msg = (errObj && errObj.message) || '';
    if (/no such native application|not found|does not exist|forbidden|not allowed|cannot find/i.test(msg)) {
      nativeStatus.error = 'NOT_INSTALLED';
    } else {
      nativeStatus.error = 'DISCONNECTED';
      if (reconnectTries < 3) {
        const delay = [2000, 5000, 10000][reconnectTries++];
        reconnectTimer = setTimeout(() => {
          reconnectTimer = null;
          connectNative(false).catch(() => {});
        }, delay);
      }
    }
    wakeWaiters();
  });

  pushBindings(cfg.bindings);
  return true;
}

async function getBrowserShortcuts() {
  if (!chrome.commands || typeof chrome.commands.getAll !== 'function') return [];
  try {
    const all = await chrome.commands.getAll();
    return all.filter((c) => ACTION_SET.has(c.name)).map((c) => ({ name: c.name, shortcut: c.shortcut || '' }));
  } catch (_) {
    return [];
  }
}

async function handleGetConfig() {
  await checkNativePermission();
  const cfg = await getSettings();
  if (cfg.globalEnabled && nativeStatus.hasPermission && !nativePort && nativeStatus.error !== 'NOT_INSTALLED') {
    const w = waitNativeUpdate(900);
    await connectNative(false, cfg);
    await w;
  }
  return {
    ok: true,
    config: cfg,
    native: snapshotNativeStatus(),
    browserCommands: await getBrowserShortcuts()
  };
}

async function handleSetConfig(msg) {
  const cur = await getSettings();
  const touchNative = typeof msg.globalEnabled === 'boolean' || (msg.bindings && typeof msg.bindings === 'object');
  const next = normalizeSettings({
    globalEnabled: typeof msg.globalEnabled === 'boolean' ? msg.globalEnabled : cur.globalEnabled,
    lockUnlike: typeof msg.lockUnlike === 'boolean' ? msg.lockUnlike : cur.lockUnlike,
    bindings: msg.bindings && typeof msg.bindings === 'object' ? { ...cur.bindings, ...msg.bindings } : cur.bindings
  });
  await chrome.storage.local.set({ ymhSettings: next });
  await checkNativePermission();

  if (touchNative) {
    if (!next.globalEnabled || !nativeStatus.hasPermission) {
      disconnectNative();
    } else if (nativePort) {
      const w = waitNativeUpdate(1200);
      pushBindings(next.bindings);
      await w;
    } else {
      const w = waitNativeUpdate(1200);
      await connectNative(true, next);
      await w;
    }
  }
  return { ok: true, config: next, native: snapshotNativeStatus() };
}

async function handleResetConfig() {
  const cur = await getSettings();
  const next = normalizeSettings({
    globalEnabled: cur.globalEnabled,
    lockUnlike: DEFAULT_SETTINGS.lockUnlike,
    bindings: DEFAULT_SETTINGS.bindings
  });
  await chrome.storage.local.set({ ymhSettings: next });
  if (next.globalEnabled && (await checkNativePermission())) {
    const w = waitNativeUpdate(1200);
    if (nativePort) pushBindings(next.bindings);
    else await connectNative(true, next);
    await w;
  }
  return { ok: true, config: next, native: snapshotNativeStatus() };
}

async function handleReconnect() {
  const cfg = await getSettings();
  await checkNativePermission();
  if (!nativeStatus.hasPermission) {
    return { ok: true, config: cfg, native: snapshotNativeStatus() };
  }
  if (!cfg.globalEnabled) {
    cfg.globalEnabled = true;
    await chrome.storage.local.set({ ymhSettings: cfg });
  }
  disconnectNative();
  const w = waitNativeUpdate(1500);
  await connectNative(true, cfg);
  await w;
  return { ok: true, config: cfg, native: snapshotNativeStatus() };
}

// ---------------------------------------------------------------------------
// Top-level MV3 listeners
// ---------------------------------------------------------------------------

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg.type !== 'string') return;
  if (msg.type === 'YMH_STATE_PUSH') {
    if (sender.tab && msg.state && msg.state.hasPlayer) remember(sender.tab.id, msg.state).catch(() => {});
    sendResponse({ ok: true });
    return;
  }
  const map = {
    YMH_GET_STATE: () => handleGetState(),
    YMH_CMD: () => handleCmd(msg.cmd, msg.payload),
    YMH_OPEN: () => handleOpenTab(false),
    YMH_OPEN_BG: () => handleOpenTab(true),
    YMH_GET_CONFIG: () => handleGetConfig(),
    YMH_SET_CONFIG: () => handleSetConfig(msg),
    YMH_RESET_CONFIG: () => handleResetConfig(),
    YMH_RECONNECT: () => handleReconnect()
  };
  const fn = map[msg.type];
  if (!fn) return;
  fn()
    .then(sendResponse)
    .catch(() => sendResponse({ status: 'ERROR', code: 'INTERNAL' }));
  return true;
});

if (chrome.commands && chrome.commands.onCommand) {
  chrome.commands.onCommand.addListener((command) => {
    if (recorderCount > 0) return;
    triggerShortcut(command);
  });
}

if (chrome.runtime && chrome.runtime.onConnect) {
  chrome.runtime.onConnect.addListener((port) => {
    if (!port || port.name !== 'ymh-recorder') return;
    recorderCount += 1;
    if (recorderCount === 1 && nativePort) {
      nativePaused = true;
      try {
        nativePort.postMessage({ type: 'pause_hotkeys' });
      } catch (_) {}
    }
    port.onDisconnect.addListener(async () => {
      recorderCount = Math.max(0, recorderCount - 1);
      if (recorderCount === 0 && nativePaused && nativePort) {
        const cfg = await getSettings();
        if (nativePaused && cfg.globalEnabled) pushBindings(cfg.bindings);
      }
    });
  });
}

if (chrome.alarms && chrome.alarms.onAlarm) {
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm && alarm.name === WATCHDOG_ALARM) connectNative(false).catch(() => {});
  });
}

function ensureAlarm() {
  if (chrome.alarms && typeof chrome.alarms.create === 'function') {
    chrome.alarms.create(WATCHDOG_ALARM, { periodInMinutes: 1 });
  }
}

if (chrome.runtime.onStartup) {
  chrome.runtime.onStartup.addListener(() => {
    ensureAlarm();
    connectNative(false).catch(() => {});
  });
}

if (chrome.runtime.onInstalled) {
  chrome.runtime.onInstalled.addListener(() => {
    ensureAlarm();
    connectNative(false).catch(() => {});
  });
}

chrome.tabs.onRemoved.addListener(async (tabId) => {
  const { lastTabId } = await chrome.storage.local.get('lastTabId');
  if (tabId === lastTabId) await chrome.storage.local.remove(['lastTabId', 'lastState']);
});

ensureAlarm();
connectNative(false).catch(() => {});
