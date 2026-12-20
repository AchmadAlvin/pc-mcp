// Baton Browser Bridge - MV3 service worker.
// Connects to the local Baton server over WebSocket, authenticates with the pairing token,
// and executes browser commands with chrome.debugger (CDP) for precise, trusted control.
// The extension only connects to the URL configured by the user (default loopback).

const DEFAULT_SERVER = 'ws://127.0.0.1:8787/extension';
const ALARM_NAME = 'baton-keepalive';

const INTERACTIVE_SELECTOR = [
  'a[href]',
  'button',
  'input',
  'select',
  'textarea',
  '[role="button"]',
  '[role="link"]',
  '[role="checkbox"]',
  '[role="tab"]',
  '[role="menuitem"]',
  '[contenteditable="true"]',
  '[onclick]',
].join(', ');

const state = {
  ws: null,
  wsUrl: null,
  hasToken: false,
  serverUrl: DEFAULT_SERVER,
  authenticated: false,
  server: null,
  connecting: false,
  reconnectTimer: null,
  reconnectDelay: 1500,
  lastError: '',
};

const attachedTabs = new Set();
const eventWaiters = new Set();

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function getInfo() {
  let browser = 'Chrome';
  const ua = navigator.userAgent || '';
  if (/\bEdg\//.test(ua)) browser = 'Microsoft Edge';
  else if (/\bOPR\//.test(ua)) browser = 'Opera';
  else {
    try {
      const brands = (navigator.userAgentData?.brands || []).map((entry) => entry.brand).join(' ');
      if (/\bBrave\b/.test(brands)) browser = 'Brave';
    } catch {
      // navigator.userAgentData is not available everywhere
    }
  }
  return {
    browser,
    extension_version: chrome.runtime.getManifest().version,
    user_agent: ua,
    platform: navigator.platform || '',
  };
}

async function loadSettings() {
  const data = await chrome.storage.local.get(['serverUrl', 'token']);
  return {
    serverUrl: typeof data.serverUrl === 'string' && data.serverUrl ? data.serverUrl : DEFAULT_SERVER,
    token: typeof data.token === 'string' ? data.token : '',
  };
}

function normalizeServerUrl(raw) {
  let value = String(raw ?? '').trim() || DEFAULT_SERVER;
  if (!/^wss?:\/\//i.test(value)) value = `ws://${value}`;
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error('URL server tidak valid. Contoh: ws://127.0.0.1:8787/extension');
  }
  if (url.protocol !== 'ws:' && url.protocol !== 'wss:') {
    throw new Error('URL server harus diawali ws:// atau wss://');
  }
  if (!url.pathname || url.pathname === '/') url.pathname = '/extension';
  return url.href;
}

function setBadge() {
  try {
    chrome.action.setBadgeText({ text: state.authenticated ? 'ON' : '' });
    chrome.action.setBadgeBackgroundColor({ color: state.authenticated ? '#1f8a52' : '#9b3a34' });
  } catch {
    // action badge is optional
  }
}

function safeSend(socket, payload) {
  try {
    if (socket && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(payload));
      return true;
    }
  } catch {
    // ignore send errors; onclose will handle reconnection
  }
  return false;
}

function scheduleReconnect() {
  if (state.reconnectTimer) return;
  if (!state.hasToken) return;
  const delay = state.reconnectDelay;
  state.reconnectDelay = Math.min(10_000, Math.round(state.reconnectDelay * 1.6));
  state.reconnectTimer = setTimeout(() => {
    state.reconnectTimer = null;
    ensureConnected();
  }, delay);
}

async function ensureConnected() {
  if (state.ws && (state.ws.readyState === WebSocket.OPEN || state.ws.readyState === WebSocket.CONNECTING)) return;
  if (state.connecting) return;

  let settings;
  try {
    settings = await loadSettings();
  } catch (error) {
    state.lastError = 'Gagal membaca penyimpanan ekstensi: ' + String(error?.message || error);
    return;
  }
  state.serverUrl = settings.serverUrl;
  state.hasToken = Boolean(settings.token);
  if (!settings.token) {
    state.authenticated = false;
    setBadge();
    return;
  }

  state.connecting = true;
  let socket;
  try {
    socket = new WebSocket(settings.serverUrl);
  } catch (error) {
    state.connecting = false;
    state.lastError = 'URL server tidak valid: ' + String(error?.message || error);
    scheduleReconnect();
    return;
  }
  state.ws = socket;
  state.wsUrl = settings.serverUrl;

  socket.onopen = () => {
    if (state.ws !== socket) return;
    state.connecting = false;
    state.reconnectDelay = 1500;
    safeSend(socket, { type: 'auth', token: settings.token, info: getInfo() });
    setTimeout(() => {
      if (state.ws === socket && !state.authenticated) {
        state.lastError = 'Server tidak mengirim konfirmasi. Pastikan URL menunjuk ke server Baton yang benar.';
        try {
          socket.close();
        } catch {
          // ignore
        }
      }
    }, 6000);
  };

  socket.onmessage = (event) => {
    if (state.ws !== socket) return;
    let message;
    try {
      message = JSON.parse(String(event.data));
    } catch {
      return;
    }
    if (!message || typeof message !== 'object') return;

    if (message.type === 'ready') {
      state.authenticated = true;
      state.server = message.server || 'Baton';
      state.lastError = '';
      setBadge();
    } else if (message.type === 'ping') {
      safeSend(socket, { type: 'pong' });
    } else if (message.type === 'detach') {
      detachAll();
    } else if (message.type === 'call') {
      handleCall(socket, message);
    } else if (message.type === 'error') {
      state.lastError = message.message || 'Kesalahan ekstensi.';
      if (message.code === 'auth_failed') {
        state.hasToken = false;
        state.authenticated = false;
        chrome.storage.local.remove('token').catch(() => {});
        setBadge();
        try {
          socket.close();
        } catch {
          // ignore
        }
      }
    }
  };

  socket.onclose = (event) => {
    if (state.ws !== socket) return;
    state.ws = null;
    state.wsUrl = null;
    state.authenticated = false;
    state.connecting = false;
    setBadge();
    detachAll();
    if (event && (event.code === 4003 || event.code === 4004)) {
      state.hasToken = false;
      chrome.storage.local.remove('token').catch(() => {});
    }
    if (!state.lastError) {
      state.lastError = state.hasToken
        ? 'Koneksi ke server Baton terputus. Menyambung ulang...'
        : 'Belum dipasangkan.';
    }
    if (state.hasToken) scheduleReconnect();
  };

  socket.onerror = () => {
    if (state.ws === socket) {
      state.lastError = 'Tidak bisa terhubung ke server Baton. Pastikan Baton berjalan di URL tersebut.';
    }
  };
}

async function pairWithCode(rawServerUrl, rawCode) {
  const serverUrl = normalizeServerUrl(rawServerUrl);
  const code = String(rawCode ?? '').trim();
  if (!code) throw new Error('Masukkan kode pairing dari remote_browser_connect(action="pair").');

  const result = await new Promise((resolve, reject) => {
    let socket;
    try {
      socket = new WebSocket(serverUrl);
    } catch (error) {
      reject(new Error('URL server tidak valid: ' + String(error?.message || error)));
      return;
    }
    let done = false;
    const finish = (fn, value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try {
        socket.close();
      } catch {
        // ignore
      }
      fn(value);
    };
    const timer = setTimeout(() => {
      finish(reject, new Error('Waktu pairing habis. Pastikan server Baton berjalan lalu coba lagi.'));
    }, 12_000);
    socket.onopen = () => {
      safeSend(socket, { type: 'pair', code, info: getInfo() });
    };
    socket.onmessage = (event) => {
      let message;
      try {
        message = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (message?.type === 'paired' && typeof message.token === 'string') finish(resolve, message);
      else if (message?.type === 'error') finish(reject, new Error(message.message || 'Pairing gagal.'));
    };
    socket.onerror = () => {
      finish(reject, new Error(`Tidak bisa terhubung ke server Baton di ${serverUrl}. Pastikan Baton berjalan.`));
    };
    socket.onclose = () => {
      finish(reject, new Error('Koneksi ditutup sebelum pairing selesai.'));
    };
  });

  await chrome.storage.local.set({ serverUrl, token: result.token });
  state.serverUrl = serverUrl;
  state.hasToken = true;
  state.authenticated = false;
  state.server = result.server || 'Baton';
  state.lastError = '';
  state.reconnectDelay = 1500;
  if (state.reconnectTimer) {
    clearTimeout(state.reconnectTimer);
    state.reconnectTimer = null;
  }
  if (state.ws) {
    const old = state.ws;
    state.ws = null;
    try {
      old.close();
    } catch {
      // ignore
    }
  }
  await ensureConnected();
  return getStatus();
}

async function forgetPairing() {
  await chrome.storage.local.remove('token');
  state.hasToken = false;
  state.authenticated = false;
  state.lastError = '';
  if (state.reconnectTimer) {
    clearTimeout(state.reconnectTimer);
    state.reconnectTimer = null;
  }
  if (state.ws) {
    const old = state.ws;
    state.ws = null;
    try {
      old.close();
    } catch {
      // ignore
    }
  }
  detachAll();
  setBadge();
  return getStatus();
}

async function getStatus() {
  let settings = { serverUrl: state.serverUrl, token: '' };
  try {
    settings = await loadSettings();
  } catch {
    // fall back to in-memory state
  }
  return {
    connected: Boolean(state.ws && state.ws.readyState === WebSocket.OPEN && state.authenticated),
    authenticated: state.authenticated,
    hasToken: Boolean(settings.token),
    serverUrl: settings.serverUrl,
    server: state.server,
    lastError: state.lastError,
    info: getInfo(),
  };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender?.id !== chrome.runtime.id) return false;
  (async () => {
    try {
      if (message?.type === 'getStatus') {
        sendResponse({ ok: true, status: await getStatus() });
      } else if (message?.type === 'pair') {
        sendResponse({ ok: true, status: await pairWithCode(message.serverUrl, message.code) });
      } else if (message?.type === 'forget') {
        sendResponse({ ok: true, status: await forgetPairing() });
      } else if (message?.type === 'reconnect') {
        state.lastError = '';
        state.reconnectDelay = 1500;
        if (state.reconnectTimer) {
          clearTimeout(state.reconnectTimer);
          state.reconnectTimer = null;
        }
        if (state.ws) {
          const old = state.ws;
          state.ws = null;
          try {
            old.close();
          } catch {
            // ignore
          }
        }
        await ensureConnected();
        sendResponse({ ok: true, status: await getStatus() });
      } else {
        sendResponse({ ok: false, error: 'Pesan tidak dikenal.' });
      }
    } catch (error) {
      sendResponse({ ok: false, error: String(error?.message || error), status: await getStatus().catch(() => null) });
    }
  })();
  return true;
});

async function setupAlarm() {
  try {
    const existing = await chrome.alarms.get(ALARM_NAME);
    if (!existing) await chrome.alarms.create(ALARM_NAME, { periodInMinutes: 0.5 });
  } catch {
    // alarms are a best-effort keepalive; the WebSocket itself keeps the worker alive while open
  }
}

chrome.runtime.onInstalled.addListener(() => {
  setupAlarm();
  ensureConnected().catch(() => {});
});
chrome.runtime.onStartup.addListener(() => {
  setupAlarm();
  ensureConnected().catch(() => {});
});
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm?.name === ALARM_NAME) ensureConnected().catch(() => {});
});

// ---------------------------------------------------------------------------
// CDP helpers
// ---------------------------------------------------------------------------

chrome.debugger.onEvent.addListener((source, method, params) => {
  if (!source?.tabId) return;
  for (const waiter of [...eventWaiters]) {
    if (waiter.tabId === source.tabId && waiter.method === method) waiter.fire(params);
  }
});

chrome.debugger.onDetach.addListener((source) => {
  if (source?.tabId != null) attachedTabs.delete(source.tabId);
});

chrome.tabs.onRemoved.addListener((tabId) => {
  attachedTabs.delete(tabId);
});

function detachAll() {
  for (const tabId of [...attachedTabs]) {
    attachedTabs.delete(tabId);
    chrome.debugger.detach({ tabId }).catch(() => {});
  }
}

function rawCdp(tabId, method, params) {
  return chrome.debugger.sendCommand({ tabId }, method, params ?? {});
}

async function ensureAttached(tabId) {
  if (attachedTabs.has(tabId)) return;
  let tab;
  try {
    tab = await chrome.tabs.get(tabId);
  } catch {
    throw new Error(`Tab ${tabId} tidak ditemukan. Ambil tab_id terbaru dengan remote_browser_tabs(action="list").`);
  }
  const url = String(tab.url ?? tab.pendingUrl ?? '');
  if (/^(chrome|edge|brave|devtools|chrome-extension|edge-extension|view-source):/i.test(url)) {
    throw new Error(
      `Chrome tidak mengizinkan ekstensi mengontrol halaman internal (${url.split(':')[0]}://). Buka URL http(s) biasa dulu.`,
    );
  }
  try {
    await chrome.debugger.attach({ tabId }, '1.3');
  } catch (firstError) {
    // A previous service worker instance (or an abandoned attach) may still hold the session.
    try {
      await chrome.debugger.detach({ tabId });
    } catch {
      // no existing session of ours
    }
    try {
      await chrome.debugger.attach({ tabId }, '1.3');
    } catch (error) {
      const message = String(error?.message || firstError?.message || error);
      if (/already attached/i.test(message)) {
        throw new Error(
          `Tab ${tabId} sedang di-debug oleh DevTools atau ekstensi lain. Tutup DevTools di tab tersebut lalu coba lagi.`,
        );
      }
      throw new Error(`Tidak bisa mengontrol tab ${tabId}: ${message}`);
    }
  }
  attachedTabs.add(tabId);
  await rawCdp(tabId, 'Page.enable').catch(() => {});
  await rawCdp(tabId, 'Runtime.enable').catch(() => {});
}

function cleanCdpError(text) {
  const first = String(text || 'Kesalahan halaman.').split('\n')[0];
  return first.replace(/^Uncaught\s+/, '').slice(0, 600);
}

async function rawEvaluate(tabId, expression, options = {}) {
  await ensureAttached(tabId);
  const timeoutMs = options.timeoutMs ?? 15_000;
  const maxRetries = options.retries ?? 8;
  const deadline = Date.now() + timeoutMs;
  let lastError;
  for (let attempt = 0; ; attempt += 1) {
    try {
      const response = await rawCdp(tabId, 'Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true,
        userGesture: true,
      });
      return response || {};
    } catch (error) {
      lastError = error;
      const message = String(error?.message || error);
      const transient = /Execution context was destroyed|Cannot find context|Inspected target navigated|No target with given id|Session with given id not found|Target closed/i.test(
        message,
      );
      if (transient && attempt < maxRetries && Date.now() < deadline) {
        await sleep(200);
        continue;
      }
      throw error;
    }
  }
  throw lastError;
}

function callExpression(fn, args) {
  const list = (args ?? [])
    .map((value) => (value === undefined ? 'undefined' : JSON.stringify(value)))
    .join(', ');
  return `(${fn.toString()})(${list})`;
}

async function evaluateFunction(tabId, fn, args, options) {
  const response = await rawEvaluate(tabId, callExpression(fn, args), options);
  if (response.exceptionDetails) {
    const detail =
      response.exceptionDetails.exception?.description || response.exceptionDetails.text || 'JavaScript error';
    throw new Error(cleanCdpError(detail));
  }
  return response.result?.value;
}

function waitForEvent(tabId, method, timeoutMs) {
  let fire = () => {};
  const promise = new Promise((resolve) => {
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      eventWaiters.delete(waiter);
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    const waiter = { tabId, method, fire: finish };
    eventWaiters.add(waiter);
    fire = finish;
  });
  return { promise, cancel: () => fire(null) };
}

async function waitUntilComplete(tabId, timeoutMs = 12_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await rawCdp(tabId, 'Runtime.evaluate', {
        expression: '({ ready: document.readyState, url: location.href, title: document.title })',
        returnByValue: true,
      });
      const value = response?.result?.value;
      if (value?.ready === 'complete') return value;
    } catch {
      // context is being replaced by a navigation; retry
    }
    await sleep(150);
  }
  return null;
}

async function waitTabComplete(tabId, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    let tab;
    try {
      tab = await chrome.tabs.get(tabId);
    } catch {
      throw new Error(`Tab ${tabId} ditutup.`);
    }
    if (tab.status === 'complete') return tab;
    await sleep(150);
  }
  return chrome.tabs.get(tabId).catch(() => null);
}

// ---------------------------------------------------------------------------
// Tabs
// ---------------------------------------------------------------------------

function summarizeTab(tab) {
  return {
    tab_id: tab.id,
    window_id: tab.windowId,
    title: tab.title ?? '',
    url: tab.url ?? tab.pendingUrl ?? '',
    active: Boolean(tab.active),
    pinned: Boolean(tab.pinned),
    status: tab.status ?? null,
  };
}

async function describeTabs() {
  const tabs = await chrome.tabs.query({});
  return tabs
    .map(summarizeTab)
    .sort((a, b) => {
      if (a.window_id !== b.window_id) return a.window_id - b.window_id;
      if (a.active !== b.active) return a.active ? -1 : 1;
      return a.tab_id - b.tab_id;
    });
}

async function resolveTab(tabId, options = {}) {
  if (Number.isInteger(tabId)) {
    try {
      return await chrome.tabs.get(tabId);
    } catch {
      throw new Error(`Tab ${tabId} tidak ditemukan. Ambil tab_id terbaru dengan remote_browser_tabs(action="list").`);
    }
  }
  const [active] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (active?.id != null) return active;
  const windows = await chrome.windows.getAll({ populate: true, windowTypes: ['normal'] });
  for (const win of windows) {
    const tab = (win.tabs || []).find((item) => item.active);
    if (tab?.id != null) return tab;
  }
  if (options.create) {
    return chrome.tabs.create({ url: 'about:blank', active: true });
  }
  throw new Error('Tidak ada tab aktif. Buka tab lewat remote_browser_tabs(action="open", url=...) lalu sertakan tab_id.');
}

async function handleTabs(params) {
  const action = String(params.action || 'list');
  const tabId = Number.isInteger(params.tab_id) ? params.tab_id : null;

  if (action === 'list') {
    return { action, tabs: await describeTabs() };
  }

  if (action === 'open') {
    if (!params.url) throw new Error('url wajib untuk action=open.');
    const active = params.active !== false;
    const created = await chrome.tabs.create({ url: String(params.url), active });
    if (active && created.windowId != null) {
      await chrome.windows.update(created.windowId, { focused: true }).catch(() => {});
    }
    await sleep(150);
    const tab = await waitTabComplete(created.id, 15_000).catch(() => null);
    return {
      action,
      tab_id: created.id,
      tab: tab ? summarizeTab(tab) : summarizeTab(await chrome.tabs.get(created.id)),
      tabs: await describeTabs(),
    };
  }

  if (action === 'activate') {
    if (tabId == null) throw new Error('tab_id wajib untuk action=activate.');
    const tab = await chrome.tabs.get(tabId);
    await chrome.tabs.update(tabId, { active: true });
    if (tab.windowId != null) await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
    return {
      action,
      tab_id: tabId,
      tab: summarizeTab(await chrome.tabs.get(tabId)),
      tabs: await describeTabs(),
    };
  }

  if (action === 'close') {
    if (tabId == null) throw new Error('tab_id wajib untuk action=close.');
    await chrome.tabs.remove(tabId);
    attachedTabs.delete(tabId);
    return { action, closed_tab_id: tabId, tabs: await describeTabs() };
  }

  if (action === 'reload') {
    const tab = await resolveTab(tabId);
    if (attachedTabs.has(tab.id)) {
      await rawCdp(tab.id, 'Page.reload', { ignoreCache: false }).catch(() => chrome.tabs.reload(tab.id));
    } else {
      await chrome.tabs.reload(tab.id);
    }
    await sleep(200);
    const current = await waitTabComplete(tab.id, 20_000).catch(() => null);
    return {
      action,
      tab_id: tab.id,
      tab: current ? summarizeTab(current) : summarizeTab(await chrome.tabs.get(tab.id)),
      tabs: await describeTabs(),
    };
  }

  if (action === 'back' || action === 'forward') {
    const tab = await resolveTab(tabId);
    await ensureAttached(tab.id);
    const history = await rawCdp(tab.id, 'Page.getNavigationHistory');
    const targetIndex = (history.currentIndex ?? 0) + (action === 'back' ? -1 : 1);
    const entry = (history.entries || [])[targetIndex];
    if (!entry) {
      throw new Error(`Tidak ada halaman ${action === 'back' ? 'sebelumnya' : 'berikutnya'} di riwayat tab ${tab.id}.`);
    }
    const waiter = waitForEvent(tab.id, 'Page.loadEventFired', 20_000);
    try {
      await rawCdp(tab.id, 'Page.navigateToHistoryEntry', { entryId: entry.id });
    } catch (error) {
      waiter.cancel();
      throw error;
    }
    await waiter.promise;
    await sleep(150);
    await waitUntilComplete(tab.id, 5000);
    return {
      action,
      tab_id: tab.id,
      tab: summarizeTab(await chrome.tabs.get(tab.id)),
      tabs: await describeTabs(),
    };
  }

  throw new Error('Aksi tabs tidak dikenal: ' + action);
}

// ---------------------------------------------------------------------------
// Navigation
// ---------------------------------------------------------------------------

async function handleNavigate(params) {
  const tab = params.tab_id == null ? await resolveTab(null, { create: true }) : await resolveTab(params.tab_id);
  const url = String(params.url || '');
  if (!/^https?:\/\//i.test(url) && !/^file:\/\//i.test(url)) {
    throw new Error('Hanya URL http(s) atau file:// yang diizinkan.');
  }
  await ensureAttached(tab.id);
  const loaded = waitForEvent(tab.id, 'Page.loadEventFired', 30_000);
  let response;
  try {
    response = await rawCdp(tab.id, 'Page.navigate', { url });
  } catch (error) {
    loaded.cancel();
    throw new Error('Navigasi gagal: ' + String(error?.message || error));
  }
  if (response?.errorText) {
    loaded.cancel();
    throw new Error(`Navigasi gagal: ${response.errorText} (${url})`);
  }
  if (response?.loaderId) {
    const event = await loaded.promise;
    if (!event) await waitUntilComplete(tab.id, 5000);
  } else {
    loaded.cancel();
    await sleep(200);
  }
  await sleep(120);
  const page = await waitUntilComplete(tab.id, 5000);
  const current = await chrome.tabs.get(tab.id);
  return {
    tab_id: tab.id,
    url: page?.url ?? current.url ?? url,
    title: page?.title ?? current.title ?? '',
    status: response?.loaderId ? 'loaded' : 'same-document',
    tab: summarizeTab(current),
  };
}

// ---------------------------------------------------------------------------
// Page scripts (serialized into the page through Runtime.evaluate)
// ---------------------------------------------------------------------------

function snapshotInPage(options) {
  const selector = options.selector;
  const limit = options.maxElements;
  document.querySelectorAll('[data-baton-ref]').forEach((node) => node.removeAttribute('data-baton-ref'));
  const nodes = Array.from(document.querySelectorAll(selector));
  const elements = [];
  let index = 0;
  for (const element of nodes) {
    if (elements.length >= limit) break;
    const rect = element.getBoundingClientRect();
    const style = window.getComputedStyle(element);
    if (rect.width <= 0 && rect.height <= 0) continue;
    if (style.display === 'none' || style.visibility === 'hidden') continue;
    index += 1;
    const ref = 'e' + index;
    element.setAttribute('data-baton-ref', ref);
    let label = '';
    try {
      if (element.labels && element.labels.length) {
        label = Array.from(element.labels)
          .map((node) => node.innerText || '')
          .join(' ');
      }
    } catch (error) {
      label = '';
    }
    const rawName =
      element.getAttribute('aria-label') ||
      label ||
      element.innerText ||
      element.getAttribute('placeholder') ||
      element.getAttribute('title') ||
      element.value ||
      element.name ||
      '';
    const isPassword = element.tagName === 'INPUT' && String(element.type).toLowerCase() === 'password';
    elements.push({
      ref,
      tag: element.tagName.toLowerCase(),
      type: element.getAttribute('type') || null,
      role: element.getAttribute('role') || null,
      name: String(rawName).replace(/\s+/g, ' ').trim().slice(0, 140),
      value: isPassword ? '***' : typeof element.value === 'string' ? element.value.slice(0, 140) : null,
      href: element.href ? String(element.href).slice(0, 200) : null,
      checked: typeof element.checked === 'boolean' ? element.checked : null,
      disabled: element.disabled === true,
    });
  }
  return {
    title: document.title,
    url: location.href,
    total_candidates: nodes.length,
    truncated: nodes.length > elements.length,
    elements,
    text_preview: (document.body?.innerText ?? '').replace(/\n{3,}/g, '\n\n').trim().slice(0, 1200),
  };
}

async function handleSnapshot(params) {
  const tab = await resolveTab(params.tab_id);
  const maxElements = Math.max(1, Math.min(300, Number(params.max_elements) || 150));
  await ensureAttached(tab.id);
  const snapshot = await evaluateFunction(tab.id, snapshotInPage, [
    { selector: INTERACTIVE_SELECTOR, maxElements },
  ]);
  return { tab_id: tab.id, ...snapshot };
}

function locateForPointer(ref) {
  const el = document.querySelector('[data-baton-ref="' + ref + '"]');
  if (!el) return { found: false };
  el.scrollIntoView({ block: 'center', inline: 'center' });
  const rect = el.getBoundingClientRect();
  const x = rect.left + rect.width / 2;
  const y = rect.top + rect.height / 2;
  const hit = document.elementFromPoint(x, y);
  const unobstructed = Boolean(hit) && (hit === el || el.contains(hit));
  return {
    found: true,
    x,
    y,
    width: rect.width,
    height: rect.height,
    tag: el.tagName.toLowerCase(),
    disabled: Boolean(el.disabled),
    inViewport: x >= 0 && y >= 0 && x <= window.innerWidth && y <= window.innerHeight,
    unobstructed,
    blocker: unobstructed || !hit ? null : hit.tagName.toLowerCase(),
    blocker_text:
      unobstructed || !hit
        ? null
        : String(hit.innerText || hit.getAttribute('aria-label') || '')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 80),
  };
}

function fillInPage(ref, text) {
  const el = document.querySelector('[data-baton-ref="' + ref + '"]');
  if (!el) return { found: false };
  const tag = el.tagName.toLowerCase();
  if (el.disabled) return { found: true, tag, disabled: true };
  el.scrollIntoView({ block: 'center', inline: 'center' });
  el.focus();
  if (tag === 'input' || tag === 'textarea') {
    if (tag === 'input') {
      const type = String(el.type || 'text').toLowerCase();
      const blocked = ['checkbox', 'radio', 'file', 'submit', 'button', 'reset', 'image', 'hidden', 'range', 'color'];
      if (blocked.includes(type)) return { found: true, tag, unsupported: tag + '[type=' + type + ']' };
    }
    const proto = tag === 'textarea' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (setter) setter.call(el, text);
    else el.value = text;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return { found: true, tag };
  }
  if (el.isContentEditable) {
    el.textContent = text;
    try {
      el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
    } catch (error) {
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }
    return { found: true, tag };
  }
  if (tag === 'select') {
    return { found: true, tag, unsupported: 'select (gunakan action=select)' };
  }
  return { found: true, tag, unsupported: tag };
}

function focusForType(ref) {
  const el = document.querySelector('[data-baton-ref="' + ref + '"]');
  if (!el) return { found: false };
  const tag = el.tagName.toLowerCase();
  if (el.disabled) return { found: true, tag, disabled: true };
  el.scrollIntoView({ block: 'center', inline: 'center' });
  el.focus();
  try {
    if (typeof el.setSelectionRange === 'function' && typeof el.value === 'string') {
      el.setSelectionRange(el.value.length, el.value.length);
    } else if (el.isContentEditable) {
      const range = document.createRange();
      range.selectNodeContents(el);
      range.collapse(false);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    }
  } catch (error) {
    // some input types do not support caret movement; focus is still set
  }
  return { found: true, tag };
}

function focusRef(ref) {
  const el = document.querySelector('[data-baton-ref="' + ref + '"]');
  if (!el) return { found: false };
  const tag = el.tagName.toLowerCase();
  if (el.disabled) return { found: true, tag, disabled: true };
  el.scrollIntoView({ block: 'center', inline: 'center' });
  el.focus();
  return { found: true, tag };
}

function selectInPage(ref, wanted) {
  const el = document.querySelector('[data-baton-ref="' + ref + '"]');
  if (!el) return { found: false };
  const tag = el.tagName.toLowerCase();
  if (tag !== 'select') return { found: true, tag, unsupported: tag };
  if (el.disabled) return { found: true, tag, disabled: true };
  const options = Array.from(el.options || []);
  const value = String(wanted);
  let option = options.find((entry) => entry.value === value);
  if (!option) option = options.find((entry) => (entry.label || entry.textContent || '').trim() === value.trim());
  if (!option) {
    option = options.find(
      (entry) => (entry.textContent || '').trim().toLowerCase() === value.trim().toLowerCase(),
    );
  }
  if (!option) {
    return {
      found: true,
      tag,
      no_match: true,
      options: options.slice(0, 25).map((entry) => ({
        value: entry.value,
        label: (entry.label || entry.textContent || '').trim().slice(0, 80),
      })),
    };
  }
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set;
  if (setter) setter.call(el, option.value);
  else el.value = option.value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  return { found: true, tag, value: el.value, label: (option.label || option.textContent || '').trim() };
}

function scrollRefIntoView(ref) {
  const el = document.querySelector('[data-baton-ref="' + ref + '"]');
  if (!el) return { found: false };
  el.scrollIntoView({ block: 'center', inline: 'center' });
  return { found: true };
}

function viewportCenter() {
  return { x: Math.round(window.innerWidth / 2), y: Math.round(window.innerHeight / 2) };
}

const KEY_DEFS = {
  Enter: { key: 'Enter', code: 'Enter', vk: 13, text: '\r' },
  Tab: { key: 'Tab', code: 'Tab', vk: 9 },
  Escape: { key: 'Escape', code: 'Escape', vk: 27 },
  Esc: { key: 'Escape', code: 'Escape', vk: 27 },
  Backspace: { key: 'Backspace', code: 'Backspace', vk: 8 },
  Delete: { key: 'Delete', code: 'Delete', vk: 46 },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', vk: 38 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', vk: 40 },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', vk: 37 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', vk: 39 },
  Up: { key: 'ArrowUp', code: 'ArrowUp', vk: 38 },
  Down: { key: 'ArrowDown', code: 'ArrowDown', vk: 40 },
  Left: { key: 'ArrowLeft', code: 'ArrowLeft', vk: 37 },
  Right: { key: 'ArrowRight', code: 'ArrowRight', vk: 39 },
  Home: { key: 'Home', code: 'Home', vk: 36 },
  End: { key: 'End', code: 'End', vk: 35 },
  PageUp: { key: 'PageUp', code: 'PageUp', vk: 33 },
  PageDown: { key: 'PageDown', code: 'PageDown', vk: 34 },
  Insert: { key: 'Insert', code: 'Insert', vk: 45 },
  Space: { key: ' ', code: 'Space', vk: 32, text: ' ' },
};

function parseKeyCombo(combo) {
  let raw = String(combo ?? '').trim();
  if (!raw) throw new Error('key kosong.');
  let tokens;
  if (raw === '+') tokens = ['+'];
  else if (raw.endsWith('++')) tokens = [...raw.slice(0, -2).split('+'), '+'];
  else tokens = raw.split('+');
  const parts = tokens.map((part) => part.trim()).filter((part) => part.length > 0);
  let modifiers = 0;
  const keyToken = parts.pop();
  for (const part of parts) {
    const lower = part.toLowerCase();
    if (lower === 'ctrl' || lower === 'control') modifiers |= 2;
    else if (lower === 'shift') modifiers |= 8;
    else if (lower === 'alt' || lower === 'option') modifiers |= 1;
    else if (lower === 'meta' || lower === 'cmd' || lower === 'command' || lower === 'win') modifiers |= 4;
    else throw new Error('Modifier tidak dikenal: ' + part + '. Contoh: Control+A, Shift+Tab.');
  }
  const canonical = keyToken.length > 1 ? keyToken[0].toUpperCase() + keyToken.slice(1).toLowerCase() : keyToken;
  const named = KEY_DEFS[keyToken] || KEY_DEFS[canonical];
  if (named) {
    let key = named.key;
    let text = named.text;
    if (modifiers & 8 && named.key.length === 1) key = named.key.toUpperCase();
    if (modifiers & (1 | 2 | 4)) text = undefined;
    return { key, code: named.code, vk: named.vk, text, modifiers };
  }
  const chars = Array.from(keyToken);
  if (chars.length === 1) {
    const ch = chars[0];
    const upper = ch.toUpperCase();
    let key = modifiers & 8 && /[a-z]/i.test(ch) ? upper : ch;
    let code = '';
    let vk = 0;
    if (/[a-z]/i.test(ch)) {
      code = 'Key' + upper;
      vk = upper.charCodeAt(0);
    } else if (/[0-9]/.test(ch)) {
      code = 'Digit' + ch;
      vk = ch.charCodeAt(0);
    } else if (ch === ' ') {
      key = ' ';
      code = 'Space';
      vk = 32;
    }
    let text = modifiers & (1 | 2 | 4) ? undefined : key;
    // punctuation that normally needs Shift on a US keyboard
    if (!(modifiers & (1 | 2 | 4)) && /[~!@#$%^&*()_+{}|:"<>?]/.test(ch)) {
      text = ch;
      modifiers |= 8;
    }
    return { key, code, vk, text, modifiers };
  }
  throw new Error('Tombol tidak dikenal: "' + keyToken + '". Contoh: Enter, Tab, Escape, Control+A.');
}

async function pressKey(tabId, combo) {
  const info = parseKeyCombo(combo);
  const down = {
    type: info.text ? 'keyDown' : 'rawKeyDown',
    key: info.key,
    code: info.code,
    modifiers: info.modifiers,
  };
  if (info.vk) {
    down.windowsVirtualKeyCode = info.vk;
    down.nativeVirtualKeyCode = info.vk;
  }
  if (info.text) {
    down.text = info.text;
    down.unmodifiedText = info.text;
  }
  await rawCdp(tabId, 'Input.dispatchKeyEvent', down);
  const up = {
    type: 'keyUp',
    key: info.key,
    code: info.code,
    modifiers: info.modifiers,
  };
  if (info.vk) {
    up.windowsVirtualKeyCode = info.vk;
    up.nativeVirtualKeyCode = info.vk;
  }
  await rawCdp(tabId, 'Input.dispatchKeyEvent', up);
  return info;
}

async function handleAction(params) {
  const tab = await resolveTab(params.tab_id);
  const tabId = tab.id;
  const action = String(params.action || '');
  const ref = params.ref ? String(params.ref) : '';
  if (ref && !/^e\d+$/.test(ref)) {
    throw new Error('ref tidak valid. Ambil ref dari remote_browser_snapshot terbaru.');
  }
  const settleMs = Math.max(0, Math.min(10_000, Number(params.wait_ms ?? 300)));
  await ensureAttached(tabId);
  let detail = null;

  if (action === 'click' || action === 'hover') {
    if (!ref) throw new Error('ref wajib untuk action=' + action + '.');
    const info = await evaluateFunction(tabId, locateForPointer, [ref]);
    if (!info?.found) {
      throw new Error('Ref ' + ref + ' tidak ada di halaman/tab ini. Ambil remote_browser_snapshot baru untuk tab ini.');
    }
    if (info.disabled) throw new Error('Elemen ' + ref + ' (' + info.tag + ') dalam keadaan disabled.');
    if (!info.inViewport) {
      throw new Error('Elemen ' + ref + ' tidak berada di viewport setelah di-scroll. Ambil snapshot baru.');
    }
    if (!info.unobstructed) {
      const blocker = info.blocker
        ? '<' + info.blocker + '>' + (info.blocker_text ? ' "' + info.blocker_text + '"' : '')
        : 'elemen lain';
      throw new Error(
        'Elemen ' + ref + ' tertutup oleh ' + blocker + ' di titik tengahnya. Tutup overlay/scroll dulu lalu ambil snapshot baru.',
      );
    }
    await rawCdp(tabId, 'Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: info.x,
      y: info.y,
      button: 'none',
      buttons: 0,
    });
    if (action === 'click') {
      await rawCdp(tabId, 'Input.dispatchMouseEvent', {
        type: 'mousePressed',
        x: info.x,
        y: info.y,
        button: 'left',
        buttons: 1,
        clickCount: 1,
      });
      await rawCdp(tabId, 'Input.dispatchMouseEvent', {
        type: 'mouseReleased',
        x: info.x,
        y: info.y,
        button: 'left',
        buttons: 0,
        clickCount: 1,
      });
    }
    detail = { ref, tag: info.tag };
  } else if (action === 'fill') {
    if (!ref) throw new Error('ref wajib untuk action=fill.');
    const info = await evaluateFunction(tabId, fillInPage, [ref, String(params.text ?? '')]);
    if (!info?.found) {
      throw new Error('Ref ' + ref + ' tidak ada di halaman/tab ini. Ambil remote_browser_snapshot baru untuk tab ini.');
    }
    if (info.disabled) throw new Error('Elemen ' + ref + ' (' + info.tag + ') dalam keadaan disabled.');
    if (info.unsupported) {
      throw new Error(
        'Elemen ' + ref + ' (' + info.unsupported + ') tidak bisa diisi dengan action=fill. Gunakan action=select untuk <select>, action=click untuk checkbox/radio.',
      );
    }
    detail = { ref, tag: info.tag };
  } else if (action === 'type') {
    if (typeof params.text !== 'string' || params.text.length === 0) {
      throw new Error('text wajib untuk action=type.');
    }
    if (ref) {
      const focus = await evaluateFunction(tabId, focusForType, [ref]);
      if (!focus?.found) {
        throw new Error('Ref ' + ref + ' tidak ada di halaman/tab ini. Ambil remote_browser_snapshot baru untuk tab ini.');
      }
      if (focus.disabled) throw new Error('Elemen ' + ref + ' (' + focus.tag + ') dalam keadaan disabled.');
    }
    const chars = Array.from(String(params.text));
    for (const ch of chars) {
      if (ch === '\n') {
        await pressKey(tabId, 'Enter');
      } else if (ch === '\t') {
        await pressKey(tabId, 'Tab');
      } else if (ch.charCodeAt(0) <= 127 && ch >= ' ') {
        await pressKey(tabId, ch === ' ' ? 'Space' : ch);
      } else {
        await rawCdp(tabId, 'Input.insertText', { text: ch });
      }
    }
    detail = { ref: ref || null, chars: chars.length };
  } else if (action === 'press') {
    if (!params.key) throw new Error('key wajib untuk action=press.');
    if (ref) {
      const focus = await evaluateFunction(tabId, focusRef, [ref]);
      if (!focus?.found) {
        throw new Error('Ref ' + ref + ' tidak ada di halaman/tab ini. Ambil remote_browser_snapshot baru untuk tab ini.');
      }
      if (focus.disabled) throw new Error('Elemen ' + ref + ' (' + focus.tag + ') dalam keadaan disabled.');
    }
    const info = await pressKey(tabId, String(params.key));
    detail = { ref: ref || null, key: info.key, modifiers: info.modifiers };
  } else if (action === 'select') {
    if (!ref) throw new Error('ref wajib untuk action=select.');
    const info = await evaluateFunction(tabId, selectInPage, [ref, String(params.value ?? '')]);
    if (!info?.found) {
      throw new Error('Ref ' + ref + ' tidak ada di halaman/tab ini. Ambil remote_browser_snapshot baru untuk tab ini.');
    }
    if (info.disabled) throw new Error('Elemen ' + ref + ' (' + info.tag + ') dalam keadaan disabled.');
    if (info.unsupported) {
      throw new Error(
        'Ref ' + ref + ' bukan <select> native (' + info.unsupported + '). Untuk dropdown custom, klik lalu pilih opsi dengan snapshot + click.',
      );
    }
    if (info.no_match) {
      throw new Error(
        'Opsi tidak ditemukan untuk nilai "' + String(params.value ?? '') + '". Opsi tersedia: ' + JSON.stringify(info.options),
      );
    }
    detail = { ref, value: info.value, label: info.label };
  } else if (action === 'scroll') {
    if (ref) {
      const info = await evaluateFunction(tabId, scrollRefIntoView, [ref]);
      if (!info?.found) {
        throw new Error('Ref ' + ref + ' tidak ada di halaman/tab ini. Ambil remote_browser_snapshot baru untuk tab ini.');
      }
      detail = { ref };
    } else {
      const deltaY = Math.max(-5000, Math.min(5000, Number(params.delta_y ?? 600)));
      const view = await evaluateFunction(tabId, viewportCenter, []);
      await rawCdp(tabId, 'Input.dispatchMouseEvent', {
        type: 'mouseWheel',
        x: view.x,
        y: view.y,
        deltaX: 0,
        deltaY,
      });
      detail = { delta_y: deltaY };
    }
  } else {
    throw new Error('Aksi tidak dikenal: ' + action);
  }

  if (settleMs > 0) await sleep(settleMs);
  // If the action started a navigation (link click, form submit), wait until it settles.
  const tabAfter = await chrome.tabs.get(tabId).catch(() => null);
  if (tabAfter && tabAfter.status !== 'complete') {
    await waitTabComplete(tabId, 10_000).catch(() => null);
  }
  const page = await waitUntilComplete(tabId, 10_000);
  const current = await chrome.tabs.get(tabId).catch(() => null);
  return {
    action,
    ok: true,
    tab_id: tabId,
    url: page?.url ?? current?.url ?? null,
    title: page?.title ?? current?.title ?? '',
    ...detail,
  };
}

function readTextInPage(maxChars) {
  const normalized = String(document.body?.innerText ?? '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return {
    url: location.href,
    title: document.title,
    length: normalized.length,
    truncated: normalized.length > maxChars,
    text: normalized.slice(0, maxChars),
  };
}

async function handleText(params) {
  const tab = await resolveTab(params.tab_id);
  const maxChars = Math.max(200, Math.min(20_000, Number(params.max_chars) || 8000));
  await ensureAttached(tab.id);
  const data = await evaluateFunction(tab.id, readTextInPage, [maxChars]);
  return { tab_id: tab.id, ...data };
}

async function handleEval(params) {
  const tab = await resolveTab(params.tab_id);
  const code = String(params.script ?? '').trim();
  if (!code) throw new Error('script kosong.');
  const serializer =
    "let __json; try { const __s = JSON.stringify(__raw); __json = __s === undefined ? 'null' : __s; } catch (__e) { __json = JSON.stringify(String(__raw)); }";
  const finish =
    'return { json: __json, url: location.href, title: document.title };';
  const expressionWrapper = `(async () => { const __raw = await (async () => (${code}))(); ${serializer} ${finish} })()`;
  const statementWrapper = `(async () => { const __raw = await (async () => { ${code} })(); ${serializer} ${finish} })()`;
  await ensureAttached(tab.id);

  let response = await rawEvaluate(tab.id, expressionWrapper, { timeoutMs: 20_000, retries: 6 });
  if (response.exceptionDetails) {
    const detail =
      response.exceptionDetails.exception?.description || response.exceptionDetails.text || '';
    if (/SyntaxError/i.test(detail)) {
      response = await rawEvaluate(tab.id, statementWrapper, { timeoutMs: 20_000, retries: 6 });
    }
  }
  if (response.exceptionDetails) {
    const detail =
      response.exceptionDetails.exception?.description || response.exceptionDetails.text || 'JavaScript error';
    throw new Error(cleanCdpError(detail));
  }
  const value = response.result?.value || {};
  return {
    tab_id: tab.id,
    url: value.url ?? null,
    title: value.title ?? '',
    json: typeof value.json === 'string' ? value.json : 'null',
  };
}

async function handleScreenshot(params) {
  const tab = await resolveTab(params.tab_id);
  await ensureAttached(tab.id);
  const quality = Math.max(20, Math.min(95, Number(params.quality) || 75));
  const fullPage = Boolean(params.full_page);
  const request = {
    format: 'jpeg',
    quality,
    fromSurface: true,
    captureBeyondViewport: fullPage,
  };
  let clipped = false;
  if (fullPage) {
    const metrics = await rawCdp(tab.id, 'Page.getLayoutMetrics');
    const size = metrics.cssContentSize || metrics.contentSize || { width: 0, height: 0 };
    const maxDimension = 12_000;
    const width = Math.max(1, Math.ceil(size.width || 0));
    const height = Math.max(1, Math.ceil(size.height || 0));
    clipped = width > maxDimension || height > maxDimension;
    request.clip = {
      x: 0,
      y: 0,
      width: Math.min(width, maxDimension),
      height: Math.min(height, maxDimension),
      scale: 1,
    };
  }
  const result = await rawCdp(tab.id, 'Page.captureScreenshot', request);
  if (!result?.data) throw new Error('Chrome tidak mengembalikan data screenshot.');
  return {
    tab_id: tab.id,
    mime: 'image/jpeg',
    data: result.data,
    full_page: fullPage,
    clipped,
  };
}

// ---------------------------------------------------------------------------
// Dispatch + lifecycle
// ---------------------------------------------------------------------------

async function dispatch(method, params) {
  switch (method) {
    case 'ping':
      return { pong: true };
    case 'status':
      return { info: getInfo(), attached_tabs: [...attachedTabs] };
    case 'tabs':
      return handleTabs(params);
    case 'navigate':
      return handleNavigate(params);
    case 'snapshot':
      return handleSnapshot(params);
    case 'action':
      return handleAction(params);
    case 'text':
      return handleText(params);
    case 'screenshot':
      return handleScreenshot(params);
    case 'eval':
      return handleEval(params);
    default:
      throw new Error('Perintah tidak dikenal: ' + method);
  }
}

async function handleCall(socket, message) {
  const { id, method, params } = message;
  if (id === undefined) return;
  try {
    const result = await dispatch(String(method || ''), params && typeof params === 'object' ? params : {});
    safeSend(socket, { type: 'result', id, ok: true, result: result ?? null });
  } catch (error) {
    safeSend(socket, { type: 'result', id, ok: false, error: String(error?.message || error) });
  }
}

setupAlarm();
ensureConnected().catch(() => {});
