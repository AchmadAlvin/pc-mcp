const $ = (id) => document.getElementById(id);
const DEFAULT_SERVER = 'ws://127.0.0.1:8787/extension';

let serverEdited = false;
let busy = false;
let flash = { text: '', kind: '', until: 0 };

async function send(message) {
  return chrome.runtime.sendMessage(message);
}

function setFlash(text, kind = '') {
  flash = { text, kind, until: Date.now() + 6000 };
  const node = $('message');
  node.textContent = text;
  node.className = 'message' + (kind ? ' ' + kind : '');
}

function render(status) {
  if (!status) return;
  if (!serverEdited) {
    $('serverUrl').value = status.serverUrl || DEFAULT_SERVER;
  }

  const statusNode = $('statusText');
  if (status.connected) {
    statusNode.textContent = 'Terhubung ke ' + (status.server || 'Baton');
    statusNode.className = 'status ok';
  } else if (!status.hasToken) {
    statusNode.textContent = 'Belum dipasangkan';
    statusNode.className = 'status off';
  } else {
    statusNode.textContent = status.lastError || 'Menyambung ulang ke server Baton...';
    statusNode.className = 'status warn';
  }

  const serverParts = [];
  if (status.server) serverParts.push('Server: ' + status.server);
  if (status.authenticated) serverParts.push('terautentikasi');
  $('serverInfo').textContent = serverParts.length ? serverParts.join(' - ') : 'Server: -';
  const browser = status.info?.browser || 'Chromium';
  const version = status.info?.extension_version ? ' v' + status.info.extension_version : '';
  $('browserInfo').textContent = 'Browser: ' + browser + version;

  let text = flash.text;
  let kind = flash.kind;
  if (Date.now() > flash.until) {
    if (status.connected) {
      text = 'Ekstensi siap dikendalikan oleh agent lewat remote_browser_*.';
      kind = 'ok';
    } else if (!status.hasToken) {
      text = 'Buat kode pairing di chat dengan remote_browser_connect(action="pair"), lalu masukkan di sini.';
      kind = '';
    } else {
      text = status.lastError || 'Menyambung ke server Baton...';
      kind = 'error';
    }
  }
  $('message').textContent = text;
  $('message').className = 'message' + (kind ? ' ' + kind : '');

  $('pairBtn').disabled = busy;
  $('reconnectBtn').disabled = busy || !status.hasToken;
  $('forgetBtn').disabled = busy || !status.hasToken;
}

async function refresh() {
  try {
    const response = await send({ type: 'getStatus' });
    if (response?.ok) render(response.status);
  } catch (error) {
    $('statusText').textContent = 'Ekstensi baru saja aktif...';
    $('statusText').className = 'status warn';
  }
}

async function pair() {
  if (busy) return;
  const code = $('pairCode').value.trim();
  const serverUrl = $('serverUrl').value.trim() || DEFAULT_SERVER;
  if (!code) {
    setFlash('Masukkan kode pairing dari chat terlebih dahulu.', 'error');
    return;
  }
  busy = true;
  setFlash('Menghubungkan dan memasangkan...', '');
  $('pairBtn').disabled = true;
  try {
    const response = await send({ type: 'pair', serverUrl, code });
    if (response?.ok) {
      $('pairCode').value = '';
      serverEdited = false;
      if (response.status) render(response.status);
      if (response.status?.connected) setFlash('Berhasil terhubung.', 'ok');
      else setFlash(response.status?.lastError || 'Token tersimpan, menunggu koneksi ke server...', '');
      setTimeout(refresh, 500);
    } else {
      setFlash(response?.error || 'Pairing gagal.', 'error');
    }
  } catch (error) {
    setFlash('Pairing gagal: ' + String(error?.message || error), 'error');
  } finally {
    busy = false;
    refresh();
  }
}

async function reconnect() {
  if (busy) return;
  busy = true;
  setFlash('Menyambung ulang...', '');
  try {
    const response = await send({ type: 'reconnect' });
    if (response?.status) render(response.status);
    if (!response?.ok) setFlash(response?.error || 'Gagal menyambung ulang.', 'error');
  } catch (error) {
    setFlash('Gagal menyambung ulang: ' + String(error?.message || error), 'error');
  } finally {
    busy = false;
    refresh();
  }
}

async function forget() {
  if (busy) return;
  busy = true;
  try {
    const response = await send({ type: 'forget' });
    if (response?.status) {
      serverEdited = false;
      render(response.status);
    }
    setFlash('Token dihapus. Server juga bisa dicabut dengan remote_browser_connect(action="revoke").', 'ok');
  } catch (error) {
    setFlash('Gagal menghapus token: ' + String(error?.message || error), 'error');
  } finally {
    busy = false;
    refresh();
  }
}

$('serverUrl').addEventListener('input', () => {
  serverEdited = true;
});
$('pairCode').addEventListener('keydown', (event) => {
  if (event.key === 'Enter') pair();
});
$('pairBtn').addEventListener('click', pair);
$('reconnectBtn').addEventListener('click', reconnect);
$('forgetBtn').addEventListener('click', forget);

refresh();
setInterval(refresh, 1000);
