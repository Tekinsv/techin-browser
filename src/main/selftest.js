'use strict';
// End-to-end self test: `npm run selftest` (uses a throwaway profile).
// Starts a local test web server, drives a real window and checks security,
// DRM, tab sleeping, permissions, downloads, crash recovery and more.
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const os = require('node:os');
const { app, desktopCapturer, session } = require('electron');
const palette = require('./palette');

const OUT_DIR = process.env.TECHIN_SELFTEST_OUT || path.join(os.tmpdir(), 'techin-selftest-out');
const NET = !process.argv.includes('--offline');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms = 10000, step = 50) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      const v = await fn();
      if (v) return v;
    } catch {}
    await sleep(step);
  }
  return null;
}

function startServer() {
  const pages = {
    '/': '<!doctype html><title>Test Page</title><h1>Techin Test</h1><p>Hello Test world</p><a id="l" href="/second" target="_blank">x</a>',
    '/second': '<!doctype html><title>Second</title><p>second</p>',
    '/a': '<!doctype html><title>A</title><p>A</p>',
    '/tall': '<!doctype html><title>Tall</title><body style="margin:0;height:6000px;background:linear-gradient(#fff,#ccd)"><p>tall</p></body>',
    '/b': '<!doctype html><title>B</title><p>B</p>',
    // Google's public Widevine test stream + license proxy, played with Shaka Player.
    '/drm':
      '<!doctype html><title>DRM</title><video id="v" width="640" muted></video><pre id="log"></pre><script src="https://cdn.jsdelivr.net/npm/shaka-player@4/dist/shaka-player.compiled.js"></script><script>const log=(m)=>(document.getElementById("log").textContent+=m+"\\n");shaka.polyfill.installAll();const p=new shaka.Player();p.attach(document.getElementById("v")).then(()=>{p.configure({drm:{servers:{"com.widevine.alpha":"https://cwip-shaka-proxy.appspot.com/no_auth"}}});return p.load("https://storage.googleapis.com/shaka-demo-assets/sintel-widevine/dash.mpd")}).then(()=>log("loaded "+p.keySystem())).catch((e)=>log("ERR "+e.code));</script>',
    '/login':
      '<!doctype html><title>Login</title><form action="/welcome" method="get" style="padding:40px;display:grid;gap:10px;width:260px"><input id="u" name="email" type="email" autocomplete="username" placeholder="E-posta"><input id="p" name="pass" type="password" placeholder="Parola"><button id="go">Giriş</button></form>',
    '/welcome': '<!doctype html><title>Welcome</title><h1>Hoş geldin</h1>',
    // the page focuses the username itself; step 1 of a two-step login (no password field)
    '/login-auto': '<!doctype html><title>Login</title><form action="/welcome" style="padding:40px;display:grid;gap:10px;width:260px"><input id="u" name="email" type="email" autofocus placeholder="E-posta"><input id="p" name="pass" type="password" placeholder="Parola"><button id="go">Giriş</button></form>',
    '/step1': '<!doctype html><title>Step</title><form action="/welcome" style="padding:40px;display:grid;gap:10px;width:260px"><input id="u" name="identifier" type="email" placeholder="E-posta veya telefon"><button id="go">İleri</button></form>',
    // a payment form and an address form (the address one has no autocomplete attributes: found by names)
    '/pay': '<!doctype html><title>Pay</title><form id="f" onsubmit="event.preventDefault()" style="padding:40px;display:grid;gap:10px;width:300px"><input id="cn" name="cardnumber" autocomplete="cc-number" placeholder="Kart numarası"><input id="nm" name="ccname" autocomplete="cc-name" placeholder="Kart üzerindeki isim"><input id="ex" name="exp" autocomplete="cc-exp" maxlength="5" placeholder="AA/YY"><input id="cv" name="cvc" placeholder="CVC"><button id="go">Öde</button></form>',
    '/addr': '<!doctype html><title>Addr</title><form id="f" onsubmit="event.preventDefault()" style="padding:40px;display:grid;gap:10px;width:300px"><input id="nm" name="fullname" placeholder="Ad Soyad"><input id="st" name="address" placeholder="Adres"><input id="ct" name="city" placeholder="Şehir"><input id="zp" name="zip" placeholder="Posta kodu"><input id="ph" name="phone" placeholder="Telefon"><button id="go">Kaydet</button></form>',
    // Icon that arrives slowly while the page rewrites its URL (like YouTube): the tab must keep the icon.
    '/favpage': '<!doctype html><title>Fav</title><link rel="icon" href="/fav.png"><script>setTimeout(() => history.replaceState(null, "", "/favpage?pp=1"), 60)</script><h1>icon</h1>',
    // a chat like Instagram DMs: newest message at the bottom, scroller is flex column-reverse
    '/chat': '<!doctype html><title>Chat</title><style>body{margin:0}#c{height:400px;width:420px;overflow-y:auto;display:flex;flex-direction:column-reverse;font:16px system-ui}#c div{padding:14px;border-bottom:1px solid #ccc}</style><div id="c">' + Array.from({ length: 80 }, (_, i) => '<div>mesaj ' + (80 - i) + '</div>').join('') + '</div>',
    '/vol': '<!doctype html><title>Vol</title><audio id="a" loop src="/tone.wav"></audio>',
    '/fs': '<!doctype html><title>FS</title><button id="b" style="margin:40px;font-size:24px" onclick="document.documentElement.requestFullscreen()">tam ekran</button>',
    '/media': '<!doctype html><title>Media</title><audio id="a" autoplay src="/tone.wav"></audio>',
    '/medialink': '<!doctype html><title>MediaLinks</title><a id="l" href="/media" style="display:block;padding:40px;font-size:30px">ses</a>',
    '/favlink': '<!doctype html><title>Links</title><a id="l" href="/favpage" style="display:block;padding:40px;font-size:30px">bağlantı</a>',
    '/long': '<!doctype html><title>Long</title><style>body{margin:0;font:18px system-ui}section{height:100vh;display:grid;place-items:center;scroll-snap-align:start}html{scroll-snap-type:y mandatory}</style>' + Array.from({ length: 6 }, (_, i) => `<section style="background:hsl(${i * 60} 60% 60%)">Short ${i + 1}</section>`).join('')
  };
  const server = http.createServer((req, res) => {
    const url = req.url.split('?')[0];
    if (url === '/file.bin') {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment; filename="test-download.bin"' });
      return res.end(Buffer.alloc(64 * 1024, 7));
    }
    if (url.startsWith('/update/')) {
      // Fake release feed for the updater test (random bytes, correct sha512).
      const bin = Buffer.alloc(200 * 1024, 42);
      const sha = require('node:crypto').createHash('sha512').update(bin).digest('base64');
      const name = 'Techin-Browser-Setup-9.9.9.exe';
      if (url === '/update/latest.yml') {
        res.writeHead(200, { 'Content-Type': 'text/yaml' });
        return res.end(`version: 9.9.9\nfiles:\n  - url: ${name}\n    sha512: ${sha}\n    size: ${bin.length}\npath: ${name}\nsha512: ${sha}\nreleaseDate: '2026-09-25T00:00:00.000Z'\nreleaseNotes: '<p>Yeni üst çubuk ve bölünmüş görünüm</p>'\n`);
      }
      if (url === '/update/' + name) {
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': bin.length });
        return res.end(bin);
      }
      res.writeHead(404);
      return res.end();
    }
    if (url === '/ads') {
      return res.end('<!doctype html><title>Ads</title><script src="https://securepubads.g.doubleclick.net/tag/js/gpt.js"></script><img src="https://www.google-analytics.com/collect?v=1">');
    }
    if (url === '/tone.wav') {
      // 20 s of a quiet tone (8 kHz, 8-bit mono WAV)
      const n = 8000 * 20;
      const b = Buffer.alloc(44 + n);
      b.write('RIFF', 0);
      b.writeUInt32LE(36 + n, 4);
      b.write('WAVEfmt ', 8);
      b.writeUInt32LE(16, 16);
      b.writeUInt16LE(1, 20);
      b.writeUInt16LE(1, 22);
      b.writeUInt32LE(8000, 24);
      b.writeUInt32LE(8000, 28);
      b.writeUInt16LE(1, 32);
      b.writeUInt16LE(8, 34);
      b.write('data', 36);
      b.writeUInt32LE(n, 40);
      for (let i = 0; i < n; i++) b[44 + i] = 128 + Math.round(12 * Math.sin(i / 8));
      res.writeHead(200, { 'Content-Type': 'audio/wav', 'Content-Length': b.length });
      return res.end(b);
    }
    if (url === '/fav.png') {
      const png = require('electron').nativeImage.createFromBitmap(Buffer.alloc(16 * 16 * 4, 180), { width: 16, height: 16 }).toPNG();
      return setTimeout(() => {
        res.writeHead(200, { 'Content-Type': 'image/png' });
        res.end(png);
      }, 400);
    }
    if (url === '/favicon.ico') {
      res.writeHead(404);
      return res.end();
    }
    const body = pages[url];
    if (!body) {
      res.writeHead(404, { 'Content-Type': 'text/html' });
      return res.end('<title>404</title>not found');
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(body);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, base: `http://127.0.0.1:${server.address().port}` })));
}

// The test window (not a Techin Browser the user may have open at the same time).
let captureWin = null;

async function capture(name) {
  try {
    const sources = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 1600, height: 1000 } });
    const id = captureWin && !captureWin.isDestroyed() ? captureWin.getMediaSourceId() : null;
    const src = id ? sources.find((s) => s.id === id) : null;
    if (!src) return null;
    const file = path.join(OUT_DIR, name + '.png');
    fs.writeFileSync(file, src.thumbnail.toPNG());
    return file;
  } catch {
    return null;
  }
}

/** A small MV3 extension that uses the parts of the API Techin adds itself. */
function writeProbeExtension(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const files = {
    'manifest.json': JSON.stringify({
      manifest_version: 3,
      name: 'Techin Probe',
      version: '1.0',
      background: { service_worker: 'sw.js' },
      action: { default_popup: 'popup.html', default_title: 'Probe' },
      options_page: 'options.html',
      permissions: ['tabs', 'storage', 'contextMenus'],
      host_permissions: ['<all_urls>'],
      content_scripts: [{ matches: ['http://127.0.0.1/*'], js: ['cs.js'] }]
    }),
    'sw.js': `chrome.runtime.onInstalled.addListener(() => {
        chrome.contextMenus.create({ id: 'm1', title: 'Probe: %s', contexts: ['selection', 'page'] });
        chrome.contextMenus.create({ id: 'm2', title: 'Probe 2', contexts: ['page'] });
      });
      chrome.action.setBadgeText({ text: '7' });
      chrome.contextMenus.onClicked.addListener(() => chrome.action.setBadgeText({ text: 'C' }));
      chrome.tabs.onUpdated.addListener((id, change, tab) => { if (change.status === 'complete' && tab.url) chrome.action.setTitle({ title: 'done ' + tab.url }); });
      chrome.runtime.onMessage.addListener((m, sender, reply) => {
        if (m === 'swq') { chrome.tabs.query({ active: true, lastFocusedWindow: true }).then((t) => reply(t[0] && t[0].id)); return true; }
      });`,
    'cs.js': "document.documentElement.dataset.probe = '1';",
    'popup.html': '<!doctype html><html><body style="margin:0"><div style="width:300px;height:180px">popup</div><script src="popup.js"></script></body></html>',
    'popup.js': `window.q = async () => {
      const [t] = await chrome.tabs.query({ active: true, currentWindow: true });
      await chrome.storage.sync.set({ s: 5 });
      return {
        active: t && t.id, url: t && t.url,
        sync: (await chrome.storage.sync.get('s')).s,
        win: (await chrome.windows.getCurrent({ populate: true })).tabs.length,
        cb: await new Promise((r) => chrome.tabs.query({ active: true, currentWindow: true }, (x) => r(x.length))),
        sw: await chrome.runtime.sendMessage('swq')
      };
    };`,
    'options.html': '<!doctype html><title>Probe options</title><p>options</p>'
  };
  for (const [f, c] of Object.entries(files)) fs.writeFileSync(path.join(dir, f), c);
}

async function loaded(tab, ms = 15000) {
  await waitFor(() => tab.alive && !tab.wc.isLoading(), ms);
  await sleep(150);
}

async function run(ctl) {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const results = [];
  const ok = (name, pass, info = '') => {
    results.push({ name, pass: !!pass, info: String(info ?? '') });
    console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${info ? '  — ' + info : ''}`);
    if (process.env.TECHIN_DIAG_BOUNDS && captureWin && !captureWin.isDestroyed()) console.log('   BOUNDS', JSON.stringify(captureWin.getBounds()), 'max', captureWin.isMaximized(), 'fs', captureWin.isFullScreen(), 'min', captureWin.isMinimized());
  };
  const t0 = Date.now();
  const { server, base } = await startServer();
  const dlDir = path.join(OUT_DIR, 'downloads');
  fs.rmSync(dlDir, { recursive: true, force: true });
  fs.mkdirSync(dlDir, { recursive: true });
  ctl.setSetting('downloadDir', dlDir);
  ctl.setSetting('onboarded', true);

  try {
    const w = ctl.newWindow({});
    captureWin = w.win;
    const uiErrors = [];
    w.uiView.webContents.on('console-message', (e, level, message) => {
      const lvl = e.level ?? level;
      if (lvl === 'error' || lvl === 3) uiErrors.push(e.message ?? message);
    });
    ok('Pencere ve arayüz açıldı', await waitFor(() => w.uiReady, 15000));
    // Keep the test window in front: Windows pauses painting of covered windows.
    w.win.setAlwaysOnTop(true);
    await sleep(600);
    ok('Başlangıç ekran görüntüsü', await capture('01-start'));

    // --- UI isolation
    const ui = await w.uiView.webContents.executeJavaScript('({ r: typeof require, p: typeof process, api: typeof window.techin, k: Object.keys(window.techin).sort().join(",") })');
    ok('Arayüz: Node.js erişimi yok (require/process)', ui.r === 'undefined' && ui.p === 'undefined', `${ui.r}/${ui.p}`);
    ok('Arayüz: yalnızca dar techin API açık', ui.api === 'object' && ui.k === 'cmd,log,onEvent,onState,pathForFile', ui.k);

    // --- basic navigation
    const tab = w.openUrl(base + '/', { newTab: true });
    await loaded(tab);
    ok('Yerel sayfa yüklendi', tab.title === 'Test Page', tab.title);

    const sb = await tab.wc.executeJavaScript('[typeof require, typeof process, typeof window.techin, typeof module].join(",")');
    ok('Sekme: sandbox — Node/Electron API yok', sb === 'undefined,undefined,undefined,undefined', sb);

    const ua = await tab.wc.executeJavaScript('navigator.userAgent');
    ok('User-Agent Chrome gibi (Electron izi yok)', /Chrome\/\d+\.0\.0\.0 Safari/.test(ua) && !/Electron|techin/i.test(ua), ua);

    const cs = await tab.wc.executeJavaScript('window.isSecureContext && crossOriginIsolated === false');
    ok('Yerel sayfa güvenli bağlamda', cs === true);

    // --- IPC must reject page senders
    const ipcBlocked = await tab.wc.executeJavaScript('typeof window.ipcRenderer === "undefined" && typeof window.techin === "undefined"');
    ok('Sayfa, tarayıcının iç kanalına erişemiyor', ipcBlocked);

    // --- window.open -> new tab (keeps opener)
    const before = w.tabs.size;
    await tab.wc.executeJavaScript("document.getElementById('l').click(); true", true);
    ok('target=_blank bağlantısı yeni sekmede açıldı', await waitFor(() => w.tabs.size === before + 1, 5000), `${w.tabs.size} sekme`);
    const child = [...w.tabs.values()].find((t) => t.openerId === tab.id);
    if (child) await loaded(child);
    ok('Yeni sekme doğru sayfayı gösteriyor', child && child.title === 'Second', child && child.title);

    // --- popup windows (sign-in style)
    w.activateTab(tab.id);
    await tab.wc.executeJavaScript(`window.__p = window.open('${base}/second', 'login', 'width=420,height=360'); true`, true);
    ok('Boyutlu window.open ayrı açılır pencere oluşturdu', await waitFor(() => ctl.popups.size === 1, 5000));
    const opener = await waitFor(async () => {
      const p = [...ctl.popups.values()][0];
      return p && (await p.wc.executeJavaScript('window.opener !== null'));
    }, 5000);
    ok('Açılır pencere opener bağlantısını koruyor (Google ile giriş vb.)', opener);
    await tab.wc.executeJavaScript('window.__p.close(); true', true);
    ok('Açılır pencere kapandı', await waitFor(() => ctl.popups.size === 0, 5000));

    // --- permissions prompt
    await tab.wc.executeJavaScript('navigator.geolocation.getCurrentPosition(() => {}, () => {}); true', true);
    const bar = await waitFor(() => w.infobars.find((b) => b.type === 'permission'), 5000);
    ok('Konum izni sorulan çubuk açıldı (sessizce verilmedi)', bar, bar && bar.perms.join(','));
    if (bar) w.respondInfobar(bar.id, 'deny');
    ok('Engelleme kararı site için kaydedildi', ctl.getSitePermission(base, 'geolocation', false) === 'deny');
    const permState = await tab.wc.executeJavaScript("navigator.permissions.query({name:'geolocation'}).then(r => r.state)");
    ok('Sayfa artık izni "denied" görüyor', permState === 'denied', permState);
    ctl.setSitePermission(base, 'geolocation', 'ask', false);

    // --- external protocol prompt
    await tab.wc.executeJavaScript("location.href = 'mailto:test@example.com'; true", true);
    const ext = await waitFor(() => w.infobars.find((b) => b.type === 'external'), 5000);
    ok('Harici uygulama (mailto:) açmadan önce soruldu', ext, ext && ext.url);
    if (ext) w.respondInfobar(ext.id, 'deny');
    await tab.wc.executeJavaScript("location.href = 'ms-msdt:/id PCWDiagnostic'; true", true).catch(() => {});
    await sleep(500);
    ok('Tehlikeli protokol (ms-msdt, Follina) sormadan reddedildi', !w.infobars.some((b) => b.type === 'external'));

    // --- find in page
    w.openFind();
    w.findQuery({ text: 'Test', newSession: true });
    const found = await waitFor(() => tab.findResult && tab.findResult.matches >= 1, 5000);
    ok('Sayfada bul çalışıyor', found, tab.findResult && JSON.stringify(tab.findResult));
    w.closeFind();

    // --- palette
    w.openPalette('new');
    ok('Komut çubuğu açıldı, arayüz sayfanın üstünde', await waitFor(() => w.modal && w.uiOnTop, 1000, 10));
    const q = palette.query(ctl, w, 'second');
    ok('Komut çubuğu açık sekmeyi buluyor', q.some((r) => r.type === 'tab'), q.map((r) => r.type).join(','));
    const q2 = palette.query(ctl, w, 'ayarlar');
    ok('Komut çubuğu komutları buluyor', q2.some((r) => r.type === 'action' && r.id === 'settings'));
    await sleep(400);
    await capture('02-palette');
    w.closeModal();
    ok('Komut çubuğu kapandı, sayfa yeniden üstte', !w.modal && !w.uiOnTop);

    // --- back/forward history survives sleep
    tab.load(base + '/a');
    await loaded(tab);
    tab.load(base + '/b');
    await loaded(tab);
    const other = w.createTab({ url: base + '/second' });
    await loaded(other);
    ok('Diğer sekmeye geçildi', w.activeTabId === other.id);
    const slept = tab.sleep();
    ok('Arka plan sekmesi uyutuldu (işlem kapatıldı)', slept && !tab.alive);
    const nav = tab.navState;
    ok('Uyuyan sekme geri/ileri geçmişini tutuyor', nav && nav.entries.length >= 3, nav && nav.entries.length);
    w.activateTab(tab.id);
    await loaded(tab);
    ok('Sekme uyandı ve kaldığı sayfada', tab.alive && tab.url.endsWith('/b'), tab.url);
    ok('Uyanınca "geri" hâlâ çalışıyor', tab.wc.navigationHistory.canGoBack());

    // --- crash recovery
    tab.wc.forcefullyCrashRenderer();
    ok('Çöken sekme algılandı', await waitFor(() => tab.crashed, 5000), String(tab.crashed));
    ok('Çökme diğer sekmeleri etkilemedi', other.alive && !other.crashed);
    await capture('03-crash');
    tab.reload();
    await loaded(tab);
    ok('Çöken sekme yeniden yüklendi', tab.alive && !tab.crashed && tab.title === 'B', tab.title);

    // --- malware / phishing block
    ctl.protection.threats.malware.add('malware-test.invalid');
    tab.load('http://malware-test.invalid/payload');
    ok('Zararlı site engellendi ve uyarı gösterildi', await waitFor(() => tab.error && tab.error.kind === 'malware', 8000), tab.error && tab.error.kind);
    await sleep(300);
    await capture('04-malware');
    w.errorAction('back');
    await sleep(300);

    // --- downloads + Mark of the Web
    tab.wc.downloadURL(base + '/file.bin');
    const dl = await waitFor(() => ctl.downloads.items.find((d) => d.filename === 'test-download.bin' && d.state === 'completed'), 10000);
    ok('İndirme tamamlandı', dl, dl && dl.path);
    if (dl) {
      let motw = '';
      try {
        motw = fs.readFileSync(dl.path + ':Zone.Identifier', 'utf8');
      } catch {}
      ok('İndirilen dosya "internetten geldi" (SmartScreen) işaretli', /ZoneId=3/.test(motw), motw.replace(/\r?\n/g, ' | '));
    }
    tab.wc.downloadURL(base + '/file.bin');
    const dl2 = await waitFor(() => ctl.downloads.items.find((d) => d.filename === 'test-download (1).bin'), 10000);
    ok('Aynı adlı dosya üzerine yazılmadı (test-download (1).bin)', dl2);

    // --- Firefox-like smooth wheel (page.js): sample scroll position every frame
    const wheelRun = async (path) => {
      tab.load(base + path);
      await loaded(tab);
      await tab.wc.executeJavaScript('window.__s = []; (function f(){ window.__s.push([performance.now(), Math.round(scrollY)]); if (window.__s.length < 90) requestAnimationFrame(f); })(); true');
      tab.wc.focus();
      tab.wc.sendInputEvent({ type: 'mouseWheel', x: 300, y: 300, deltaX: 0, deltaY: -100, wheelTicksX: 0, wheelTicksY: -1, canScroll: true, hasPreciseScrollingDeltas: false });
      await sleep(1600);
      const s = await tab.wc.executeJavaScript('({ s: window.__s, h: innerHeight })');
      const ys = s.s.map((p) => p[1]);
      const moving = s.s.filter((p, i) => i > 0 && p[1] !== s.s[i - 1][1]);
      const ms = moving.length ? Math.round(moving[moving.length - 1][0] - moving[0][0]) : 0;
      return { final: ys[ys.length - 1], steps: new Set(ys).size, ms, h: s.h };
    };
    const snapRun = await wheelRun('/long');
    ok('Shorts tarzı sayfada tek tekerlek adımı sonraki videoya kayarak geçiyor', Math.abs(snapRun.final - snapRun.h) <= 2 && snapRun.steps >= 10 && snapRun.ms >= 250, JSON.stringify(snapRun));
    const tallRun = await wheelRun('/tall');
    ok('Normal sayfada tekerlek kaydırması yumuşak (Firefox gibi)', tallRun.final >= 90 && tallRun.final <= 110 && tallRun.steps >= 8 && tallRun.ms >= 200, JSON.stringify(tallRun));
    const pk = await tab.wc.executeJavaScript("navigator.credentials.get({ publicKey: { challenge: new Uint8Array(16) } }).then(() => 'resolved', (e) => e.name).then((r) => typeof window.PublicKeyCredential + ' ' + r)");
    ok('Geçiş anahtarı (Windows Hello) penceresi açılmıyor', pk === 'undefined NotAllowedError', pk);
    // --- scroll snapping page (Shorts-like)
    tab.load(base + '/long');
    await loaded(tab);
    const snap = await tab.wc.executeJavaScript('getComputedStyle(document.documentElement).scrollSnapType');
    ok('Kaydırmalı (Shorts tarzı) sayfa yüklendi', /mandatory/.test(snap), snap);

    // --- DRM
    const wv = ctl.meta.widevine || {};
    ok('Widevine bileşeni hazır', wv.available && wv.version, JSON.stringify(wv));
    const eme = await tab.wc.executeJavaScript(`navigator.requestMediaKeySystemAccess('com.widevine.alpha', [{ initDataTypes: ['cenc'], videoCapabilities: [{ contentType: 'video/mp4; codecs="avc1.42E01E"', robustness: 'SW_SECURE_CRYPTO' }], audioCapabilities: [{ contentType: 'audio/mp4; codecs="mp4a.40.2"', robustness: 'SW_SECURE_CRYPTO' }] }]).then(a => a.keySystem + ' ok').catch(e => 'ERR ' + e.message)`);
    ok('Sayfalar Widevine DRM kullanabiliyor (Netflix/Spotify için)', /ok$/.test(eme), eme);

    // --- ad blocking
    const ready = await waitFor(() => ctl.protection.blocker, NET ? 60000 : 1000, 200);
    ok('Reklam engelleyici listeleri yüklendi', ready, `${ctl.protection.status.rules} kural`);
    if (ready) {
      const m = ctl.protection.matchRequest({ id: 1, url: 'https://securepubads.g.doubleclick.net/tag/js/gpt.js', resourceType: 'script', referrer: 'https://example.com/', webContentsId: 0 });
      ok('Reklam betiği (doubleclick) engelleniyor / zararsızlaştırılıyor', m && (m.cancel || m.redirectURL), m && (m.cancel ? 'iptal' : 'boş betiğe yönlendirildi'));
      const clean = ctl.protection.matchRequest({ id: 2, url: 'https://example.com/app.js', resourceType: 'script', referrer: 'https://example.com/', webContentsId: 0 });
      ok('Normal betik engellenmiyor', !clean);
      tab.load(base + '/ads');
      await loaded(tab);
      await sleep(500);
      ok('Sayfadaki reklam/izleyici istekleri sayıldı', tab.blocked >= 1, `${tab.blocked} engellendi`);
    }

    if (NET && process.argv.includes('--drm')) {
      // --- real Widevine playback: Google's protected test stream (license via Widevine servers)
      tab.load(base + '/drm');
      await loaded(tab, 30000);
      const played = await waitFor(
        async () => {
          const s = await tab.wc.executeJavaScript('(() => { const v = document.getElementById("v"); if (v.paused && v.readyState > 2) v.play().catch(() => {}); return { t: v.currentTime, keys: !!v.mediaKeys, w: v.videoWidth, log: document.getElementById("log").textContent }; })()', true);
          return s && s.t > 3 && s.keys ? s : null;
        },
        60000,
        1000
      );
      await capture('12-drm');
      ok('Widevine korumalı video gerçekten oynatıldı (lisans alındı)', played, played ? `${played.t.toFixed(1)} sn oynatıldı, ${played.w}px, mediaKeys aktif` : 'oynatılamadı');
    }

    // --- password manager: offer to save after a login, suggest + fill on click, origin-bound
    {
      const click = async (wc, p) => {
        for (const type of ['mouseMove', 'mouseDown', 'mouseUp']) {
          wc.sendInputEvent({ type, x: Math.round(p.x), y: Math.round(p.y), button: 'left', clickCount: 1 });
          await sleep(40);
        }
      };
      const center = (wc, sel) => wc.executeJavaScript(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
      const pt = w.createTab({ url: base + '/login' });
      await loaded(pt, 10000);
      await sleep(300);
      await pt.wc.executeJavaScript("document.getElementById('u').value = 'deneme@ornek.com'; document.getElementById('p').value = 'Gizli-Parola-123'; true");
      pt.wc.focus();
      await click(pt.wc, await center(pt.wc, '#go'));
      const bar = await waitFor(() => w.infobars.find((b) => b.type === 'password' && b.tabId === pt.id), 6000, 100);
      ok('Oturum açınca "Parola kaydedilsin mi?" soruluyor', !!bar && bar.username === 'deneme@ornek.com' && bar.mode === 'save', bar ? `${bar.host} / ${bar.username}` : 'çubuk çıkmadı');
      await sleep(300);
      await capture('17-password-save');
      if (bar) w.respondInfobar(bar.id, 'save');
      const item = ctl.passwords.items.find((it) => it.origin === base && it.username === 'deneme@ornek.com');
      ok('Parola şifrelenmiş olarak kaydedildi', !!item && !item.pw.includes('Gizli-Parola') && ctl.passwords.reveal(item.id) === 'Gizli-Parola-123', item ? 'DPAPI ile şifreli' : 'kaydedilmedi');
      // suggestion list on the login field, filled only by a real click on it
      pt.load(base + '/login');
      await loaded(pt, 10000);
      await sleep(300);
      pt.wc.focus();
      await click(pt.wc, await center(pt.wc, '#u'));
      const list = await waitFor(() => pt.wc.executeJavaScript("(() => { const e = document.querySelector('techin-passwords'); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()"), 4000, 100);
      ok('Giriş alanına tıklayınca kayıtlı hesap önerisi çıkıyor', !!list && list.h > 20, JSON.stringify(list));
      await capture('18-password-suggest');
      const leaked = await pt.wc.executeJavaScript("typeof require === 'undefined' && typeof ipcRenderer === 'undefined' && document.getElementById('p').value === ''");
      if (list) await click(pt.wc, { x: list.x + 60, y: list.y + 44 });
      const filled = await waitFor(() => pt.wc.executeJavaScript("document.getElementById('p').value === 'Gizli-Parola-123' && document.getElementById('u').value === 'deneme@ornek.com'"), 3000, 100);
      ok('Öneriye tıklayınca kullanıcı adı ve parola dolduruluyor (öncesinde sayfa parolayı göremiyor)', leaked && !!filled);
      // the page put the focus in the username field itself: clicking it must still show the list
      const listShown = () => waitFor(() => pt.wc.executeJavaScript("(() => { const e = document.querySelector('techin-passwords'); return !!e && e.isConnected && e.getBoundingClientRect().height > 20; })()"), 3000, 100);
      pt.load(base + '/login-auto');
      await loaded(pt, 10000);
      await sleep(400);
      pt.wc.focus();
      await pt.wc.executeJavaScript("{ const e = document.querySelector('techin-passwords'); if (e) e.remove(); } true");
      await click(pt.wc, await center(pt.wc, '#u'));
      ok('Sayfanın kendisi odakladığı kullanıcı adı alanına tıklayınca da öneri çıkıyor', !!(await listShown()));
      pt.load(base + '/step1');
      await loaded(pt, 10000);
      await sleep(300);
      pt.wc.focus();
      await click(pt.wc, await center(pt.wc, '#u'));
      ok('Parola alanı olmayan ilk adımda (yalnızca e-posta) da kayıtlı hesap öneriliyor', !!(await listShown()));
      // another origin (localhost instead of 127.0.0.1) gets nothing
      pt.load(base.replace('127.0.0.1', 'localhost') + '/login');
      await loaded(pt, 10000);
      await sleep(300);
      pt.wc.focus();
      await click(pt.wc, await center(pt.wc, '#u'));
      await sleep(700);
      const other = await pt.wc.executeJavaScript("!!document.querySelector('techin-passwords')");
      ok('Başka bir site o parolayı göremiyor (öneri çıkmıyor)', !other);
      pt.close({ force: true });
      w.activateTab(tab.id);
      if (item) ctl.passwords.remove(item.id);
    }

    // --- payment cards and addresses: save after sending a form, fill on a click (never the CVC)
    {
      const click = async (wc, p) => {
        for (const type of ['mouseMove', 'mouseDown', 'mouseUp']) {
          wc.sendInputEvent({ type, x: Math.round(p.x), y: Math.round(p.y), button: 'left', clickCount: 1 });
          await sleep(40);
        }
      };
      const center = (wc, sel) => wc.executeJavaScript(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
      const listRect = (wc) =>
        waitFor(() => wc.executeJavaScript("(() => { const e = document.querySelector('techin-autofill'); if (!e || !e.isConnected) return null; const r = e.getBoundingClientRect(); return r.height > 20 ? { x: r.left, y: r.top, h: r.height } : null; })()"), 3000, 100);
      const af = ctl.autofill;
      const pay = w.createTab({ url: base + '/pay' });
      await loaded(pay, 10000);
      await pay.wc.executeJavaScript("for (const [i, v] of [['cn', '4111 1111 1111 1111'], ['nm', 'Deneme Kişi'], ['ex', '08/29'], ['cv', '987']]) document.getElementById(i).value = v; document.getElementById('f').requestSubmit(); true");
      const cbar = await waitFor(() => w.infobars.find((b) => b.type === 'autofill' && b.mode === 'card' && b.tabId === pay.id), 4000, 100);
      ok('Kartla ödeme formu gönderilince "Bu kart kaydedilsin mi?" soruluyor', !!cbar && /1111/.test(cbar.host), cbar && cbar.host);
      await sleep(300);
      await capture('19-card-save');
      if (cbar) w.respondInfobar(cbar.id, 'save');
      const card = af.cards.find((c) => c.last4 === '1111');
      const raw = JSON.stringify(af.store.data);
      ok('Kart numarası şifreli kaydedildi, güvenlik kodu (CVC) hiç kaydedilmedi', !!card && !raw.includes('4111111111111111') && !raw.includes('987') && card.expM === 8 && card.expY === 2029 && card.name === 'Deneme Kişi', card && `${card.brand} ${card.last4} ${card.expM}/${card.expY}`);
      pay.load(base + '/pay');
      await loaded(pay, 10000);
      await sleep(300);
      pay.wc.focus();
      await click(pay.wc, await center(pay.wc, '#cn'));
      const cl = await listRect(pay.wc);
      await capture('20-card-suggest');
      if (cl) await click(pay.wc, { x: cl.x + 80, y: cl.y + 46 });
      const cfill = await waitFor(
        () =>
          pay.wc
            .executeJavaScript("(() => { const v = (i) => document.getElementById(i).value; return v('cn') === '4111111111111111' && v('nm') === 'Deneme Kişi' && v('ex') === '08/29' && v('cv') === '' ? 'ok' : JSON.stringify([v('cn'), v('nm'), v('ex'), v('cv')]); })()")
            .then((r) => (r === 'ok' ? r : null)),
        3000,
        100
      );
      ok('Kart alanına tıklayınca kayıtlı kart öneriliyor, tıklayınca numara/isim/tarih doluyor (CVC boş)', !!cl && !!cfill, JSON.stringify(cl));
      pay.close({ force: true });
      const ad = w.createTab({ url: base + '/addr' });
      await loaded(ad, 10000);
      await ad.wc.executeJavaScript("for (const [i, v] of [['nm', 'Ayşe Yılmaz'], ['st', 'Atatürk Cad. No 5'], ['ct', 'İzmir'], ['zp', '35000'], ['ph', '05551112233']]) document.getElementById(i).value = v; document.getElementById('f').requestSubmit(); true");
      const abar = await waitFor(() => w.infobars.find((b) => b.type === 'autofill' && b.mode === 'address' && b.tabId === ad.id), 4000, 100);
      if (abar) w.respondInfobar(abar.id, 'save');
      const addr = af.addresses.find((a) => a.street === 'Atatürk Cad. No 5');
      ok('Adres formu gönderilince adres kaydedilmek üzere soruluyor ve kaydediliyor', !!abar && !!addr && addr.city === 'İzmir' && addr.zip === '35000' && addr.name === 'Ayşe Yılmaz', abar ? abar.host : 'çubuk yok');
      ad.load(base + '/addr');
      await loaded(ad, 10000);
      await sleep(300);
      ad.wc.focus();
      await click(ad.wc, await center(ad.wc, '#st'));
      const al = await listRect(ad.wc);
      if (al) await click(ad.wc, { x: al.x + 80, y: al.y + 46 });
      const afill = await waitFor(
        () =>
          ad.wc
            .executeJavaScript("['nm', 'st', 'ct', 'zp', 'ph'].map((i) => document.getElementById(i).value).join('|')")
            .then((r) => (r === 'Ayşe Yılmaz|Atatürk Cad. No 5|İzmir|35000|05551112233' ? r : null)),
        3000,
        100
      );
      ok('Adres alanına tıklayınca kayıtlı adres öneriliyor, tıklayınca tüm form doluyor', !!al && !!afill);
      ad.close({ force: true });
      w.activateTab(tab.id);
      if (card) af.remove('card', card.id);
      if (addr) af.remove('address', addr.id);
    }

    // --- New tab: command bar, start page or home page (setting)
    {
      ctl.setSetting('newTabPage', 'start');
      const nt = w.newTab();
      await sleep(200);
      const startOk = !!nt && w.activeTabId === nt.id && nt.blankStart && !w.shownViews.includes(nt.view) && !w.modal && (await w.uiView.webContents.executeJavaScript("!document.getElementById('start').classList.contains('hidden')"));
      w.openUrl(base + '/a', { newTab: true });
      const reused = w.activeTabId === nt.id && !nt.blankStart && (await waitFor(() => nt.url.startsWith(base + '/a'), 5000, 100));
      nt.close({ force: true });
      ctl.setSetting('newTabPage', 'home');
      ctl.setSetting('homeUrl', base + '/b');
      const before = w.tabs.size;
      w.newTab();
      const homeTab = w.activeTab();
      const homeOk = w.tabs.size === before + 1 && homeTab && (await waitFor(() => homeTab.url.startsWith(base + '/b'), 5000, 100));
      if (homeTab) homeTab.close({ force: true });
      ctl.setSetting('newTabPage', 'palette');
      w.activateTab(tab.id);
      w.newTab();
      const palOk = w.modal && w.modal.type === 'palette';
      w.closeModal();
      ok('Yeni sekme ayarı: başlangıç sayfası (listede yeni sekme) / ana sayfa / arama çubuğu', !!(startOk && reused && homeOk && palOk), JSON.stringify({ startOk, reused: !!reused, homeOk: !!homeOk, palOk: !!palOk }));
    }

    // --- v1.0.12 fixes
    {
      const uiq = (code) => w.uiView.webContents.executeJavaScript(code);
      // a link opened with the middle button (background tab) keeps its icon although the page rewrites its URL
      const lt = w.createTab({ url: base + '/favlink' });
      await loaded(lt, 10000);
      await sleep(300);
      const lp = await lt.wc.executeJavaScript("(() => { const r = document.getElementById('l').getBoundingClientRect(); return { x: Math.round(r.left + 20), y: Math.round(r.top + r.height / 2) }; })()");
      const before = w.tabs.size;
      lt.wc.focus();
      for (const type of ['mouseDown', 'mouseUp']) {
        lt.wc.sendInputEvent({ type, x: lp.x, y: lp.y, button: 'middle', clickCount: 1 });
        await sleep(40);
      }
      const bg = await waitFor(() => w.tabs.size > before && [...w.tabs.values()].find((t) => t !== lt && t.url.includes('/favpage')), 5000, 100);
      const icon = bg && (await waitFor(() => bg.favicon, 5000, 100));
      ok('Orta tıkla arka planda açılan sekmede site simgesi görünüyor', !!icon && w.activeTabId === lt.id, bg ? `${bg.url} simge: ${icon ? 'var' : 'yok'}` : 'sekme açılmadı');
      if (bg) {
        // going on to another site (without an icon) must not keep the old site's icon
        bg.load(base.replace('127.0.0.1', 'localhost') + '/b');
        const moved = await waitFor(() => bg.url.includes('localhost') && bg.alive && !bg.wc.isLoading(), 5000, 100);
        await sleep(300);
        ok('Başka siteye geçince eski sitenin simgesi kalmıyor', !!moved && !bg.favicon, `simge: ${bg.favicon ? 'eski simge kaldı' : 'temizlendi'}`);
        bg.close({ force: true });
      }
      lt.close({ force: true });
      w.activateTab(tab.id);

      // interface text size really changes the text
      const fsOf = () => uiq("parseFloat(getComputedStyle(document.querySelector('#btn-newtab .t')).fontSize)");
      ctl.setSetting('uiScale', 'normal');
      await sleep(300);
      const fsN = await fsOf();
      ctl.setSetting('uiScale', 'large');
      await sleep(300);
      const fsL = await fsOf();
      ctl.setSetting('uiScale', 'normal');
      ok('Arayüz yazı boyutu ayarı yazıları gerçekten büyütüyor', fsL > fsN + 0.5, `${fsN}px → ${fsL}px`);

      // any color for the space
      const sp = ctl.library.space(w.activeSpaceId);
      ctl.library.updateSpace(sp.id, { color: '#e11d48' });
      w.scheduleState();
      await sleep(300);
      const g1 = await uiq("getComputedStyle(document.documentElement).getPropertyValue('--g1').trim()");
      ctl.library.updateSpace(sp.id, { color: null });
      w.scheduleState();
      // #e11d48 = rgb(225, 29, 72); the browser may report it as hsl() or rgb()
      ok('Alan rengi serbestçe seçilebiliyor (renk seçici)', /hsl\(350 |rgb\(22[4-7], (2[89]|30), 7[1-3]\)/.test(g1), g1);

      // F11 is a plain switch; a video/page going fullscreen fades to black FIRST (Firefox-like)
      const events = [];
      const origSend = w.sendEvent.bind(w);
      const origHtml = w.setHtmlFullscreen.bind(w);
      w.sendEvent = (n, d) => {
        if (n === 'curtain') events.push(d.phase + (d.phase === 'fade' ? (d.on ? '+' : '-') : ''));
        return origSend(n, d);
      };
      w.setHtmlFullscreen = (t, on) => {
        events.push(on ? 'PAGE-IN' : 'PAGE-OUT');
        return origHtml(t, on);
      };
      w.toggleFocusMode();
      const f11On = await waitFor(() => w.win.isFullScreen(), 3000, 50);
      w.toggleFocusMode();
      const f11Off = await waitFor(() => !w.win.isFullScreen(), 3000, 50);
      await sleep(300);
      const f11Quiet = events.length === 0;
      const ft = w.createTab({ url: base + '/fs' });
      await loaded(ft, 10000);
      await sleep(300);
      const fb = await ft.wc.executeJavaScript("(() => { const r = document.getElementById('b').getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()");
      ft.wc.focus();
      for (const type of ['mouseMove', 'mouseDown', 'mouseUp']) {
        ft.wc.sendInputEvent({ type, x: fb.x, y: fb.y, button: 'left', clickCount: 1 });
        await sleep(40);
      }
      const pageOn = await waitFor(() => w.win.isFullScreen() && !w._fsBusy && !w.curtainUp, 4000, 50);
      await sleep(700); // like a person watching for a moment before leaving fullscreen
      await ft.wc.executeJavaScript('document.exitFullscreen().then(() => true)', true).catch(() => null);
      const pageOff = await waitFor(() => !w.win.isFullScreen() && !w._fsBusy && !w.curtainUp, 4000, 50);
      await sleep(200);
      w.sendEvent = origSend;
      w.setHtmlFullscreen = origHtml;
      ft.close({ force: true });
      w.activateTab(tab.id);
      const seq = events.join(' ');
      ok('F11 düz tam ekran; video tam ekranında önce kararıyor sonra geçiyor (Firefox gibi)', !!f11On && !!f11Off && f11Quiet && !!pageOn && !!pageOff && /^prep fade\+ PAGE-IN fade- (done )?prep fade\+ PAGE-OUT fade- done$/.test(seq) && !w.uiOnTop, seq);

      // auto-hidden sidebar: thin edge, floats over the page on hover
      ctl.setSetting('sidebarAutoHide', true);
      await sleep(300);
      const mA = w.metrics();
      w.setSidebarPeek(true);
      const peekOn = await waitFor(() => w.uiOnTop && w.sidebarPeek, 2000, 50);
      await sleep(400); // slide-in animation
      const peekUi = await uiq("document.documentElement.classList.contains('sb-peek') && getComputedStyle(document.getElementById('sidebar')).opacity === '1'");
      w.setSidebarPeek(false);
      await sleep(200);
      const peekOff = !w.uiOnTop && !w.sidebarPeek;
      ctl.setSetting('sidebarAutoHide', false);
      await sleep(200);
      ok('Kenar çubuğu otomatik gizleniyor, kenara gelince sayfanın üstünde açılıyor', mA.sidebar === 0 && mA.content.x >= 6 && !!peekOn && peekUi && peekOff, JSON.stringify({ x: mA.content.x, peekOn: !!peekOn, peekUi, peekOff }));
      // same on the right side (the peeking sidebar used to open outside the window)
      ctl.setSetting('sidebarSide', 'right');
      ctl.setSetting('sidebarAutoHide', true);
      await sleep(300);
      w.setSidebarPeek(true);
      await waitFor(() => w.uiOnTop && w.sidebarPeek, 2000, 50);
      await sleep(400);
      const rr = await uiq("(() => { const r = document.getElementById('sidebar').getBoundingClientRect(); return { l: Math.round(r.left), r: Math.round(r.right), iw: innerWidth }; })()");
      w.setSidebarPeek(false);
      ctl.setSetting('sidebarAutoHide', false);
      ctl.setSetting('sidebarSide', 'left');
      await sleep(200);
      ok('Sağdaki kenar çubuğu da kenara gelince pencerenin içinde açılıyor', rr.l > rr.iw / 2 && rr.r <= rr.iw, JSON.stringify(rr));

      // a tab opened in the background doesn't start its video/audio until the user interacts with it
      const mt = w.createTab({ url: base + '/medialink' });
      await loaded(mt, 10000);
      await sleep(300);
      const mp = await mt.wc.executeJavaScript("(() => { const r = document.getElementById('l').getBoundingClientRect(); return { x: Math.round(r.left + 20), y: Math.round(r.top + r.height / 2) }; })()");
      mt.wc.focus();
      for (const type of ['mouseDown', 'mouseUp']) {
        mt.wc.sendInputEvent({ type, x: mp.x, y: mp.y, button: 'middle', clickCount: 1 });
        await sleep(40);
      }
      const bgm = await waitFor(() => [...w.tabs.values()].find((t) => t !== mt && t.url.includes('/media') && !t.url.includes('link') && t.alive && !t.wc.isLoading()), 5000, 100);
      await sleep(1500);
      const held = bgm ? await bgm.wc.executeJavaScript("document.getElementById('a').paused") : null;
      const quiet = bgm ? !bgm.wc.isCurrentlyAudible() : null;
      let userPlay = null;
      if (bgm) {
        w.activateTab(bgm.id);
        await sleep(600);
        const stillHeld = await bgm.wc.executeJavaScript("document.getElementById('a').paused");
        const scripted = await bgm.wc.executeJavaScript("document.getElementById('a').play().then(() => 'played').catch((e) => e.name)");
        // a real click in the page (like pressing the site's play button) unlocks playback
        bgm.wc.focus();
        for (const type of ['mouseMove', 'mouseDown', 'mouseUp']) {
          bgm.wc.sendInputEvent({ type, x: 60, y: 60, button: 'left', clickCount: 1 });
          await sleep(40);
        }
        const clicked = await bgm.wc.executeJavaScript("document.getElementById('a').play().then(() => 'played').catch((e) => e.name)");
        userPlay = stillHeld && scripted === 'NotAllowedError' ? clicked : `held=${stillHeld} scripted=${scripted}`;
        bgm.close({ force: true });
      }
      mt.close({ force: true });
      w.activateTab(tab.id);
      ok('Arka planda açılan sekmede video/ses kendiliğinden başlamıyor, oynat deyince başlıyor', held === true && quiet === true && userPlay === 'played', JSON.stringify({ held, quiet, userPlay }));
    }

    // --- "open on the other screen": the live tab moves to a fullscreen window on the other monitor
    {
      // never onto the main screen while someone works there (the test runs on the side screen)
      const primary = require('electron').screen.getPrimaryDisplay().id;
      const others = ctl.otherDisplays(w).filter((d) => d.id !== primary || process.env.TECHIN_TEST_MAIN_SCREEN);
      if (!others.length) {
        ok('Sekme yan ekranda tam ekran açılıyor (atlandı: boş ikinci ekran yok)', true, 'ana ekrana açılmadı');
      } else {
        const st = w.createTab({ url: base + '/a' });
        await loaded(st, 10000);
        await st.wc.executeJavaScript('window.__stay = 42; true');
        const before = w.tabs.size;
        ctl.openTabOnDisplay(w, st.id, others[0].id);
        const side = [...ctl.windows].find((x) => x !== w && x.sideScreen);
        const shown = side && (await waitFor(() => side.win.isVisible() && side.win.isFullScreen(), 6000, 100));
        const onOther = side && require('electron').screen.getDisplayMatching(side.win.getBounds()).id === others[0].id;
        const same = side && side.tabs.get(st.id) === st && st.win === side && (await st.wc.executeJavaScript('window.__stay')) === 42;
        const moved = !w.tabs.has(st.id) && w.tabs.size === before - 1;
        // and back: it goes to this window, the empty side window closes by itself
        const here = require('electron').screen.getDisplayMatching(w.win.getBounds()).id;
        if (side) ctl.openTabOnDisplay(side, st.id, here);
        const back = w.tabs.get(st.id) === st && (await st.wc.executeJavaScript('window.__stay')) === 42;
        const closed = side && (await waitFor(() => side.win.isDestroyed(), 3000, 100));
        if (w.tabs.has(st.id)) st.close({ force: true });
        w.activateTab(tab.id);
        ok('Sekme yan ekranda tam ekran açılıyor, sayfa yeniden yüklenmiyor; geri gönderilebiliyor', !!(shown && onOther && same && moved && back && closed), JSON.stringify({ shown: !!shown, onOther, same: !!same, moved, back, closed: !!closed }));

        // the same from a favorite at the bottom of the sidebar, while its page is closed
        const favTab = w.createTab({ url: base + '/b' });
        await loaded(favTab, 10000);
        w.pinTab(favTab.id, 'favorite');
        const itemId = favTab.refId;
        favTab.close({ force: true });
        const opened = itemId ? ctl.openItemOnDisplay(w, itemId, others[0].id) : null;
        const side2 = [...ctl.windows].find((x) => x !== w && x.sideScreen && !x.win.isDestroyed());
        const favOk = !!opened && !!side2 && opened.win === side2 && (await waitFor(() => opened.url.startsWith(base + '/b'), 5000, 100));
        if (side2) side2.win.close();
        if (itemId) w.unpinItem(itemId, 0);
        await sleep(300);
        for (const t2 of [...w.tabs.values()]) if (t2.url.startsWith(base + '/b')) t2.close({ force: true });
        w.activateTab(tab.id);
        ok('Sık kullanılan / sabitlenmiş siteler de yan ekranda açılabiliyor', !!favOk, JSON.stringify({ opened: !!opened, side: !!side2 }));
        // the closed side window leaves the focus nowhere: give it back to the test window
        w.win.focus();
        w.win.setAlwaysOnTop(true);
        await sleep(400);
      }
    }

    // --- wheel in a reversed chat box (Instagram DMs) must not jump back to the newest message
    {
      const ct = w.createTab({ url: base + '/chat' });
      await loaded(ct, 10000);
      await sleep(300);
      const top = () => ct.wc.executeJavaScript("Math.round(document.getElementById('c').scrollTop)");
      const wheel = async (down, n) => {
        ct.wc.focus();
        for (let i = 0; i < n; i++) {
          ct.wc.sendInputEvent({ type: 'mouseWheel', x: 200, y: 200, deltaX: 0, deltaY: down ? -100 : 100, wheelTicksX: 0, wheelTicksY: down ? -1 : 1, canScroll: true, hasPreciseScrollingDeltas: false });
          await sleep(120);
        }
        await sleep(700);
      };
      await ct.wc.executeJavaScript('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))'); // painted once: input reaches it
      await sleep(150);
      const t0 = await top();
      await wheel(false, 4); // up into older messages
      const tUp = await top();
      await wheel(true, 1); // one notch back down
      const tDown = await top();
      ct.close({ force: true });
      w.activateTab(tab.id);
      ok('Instagram sohbeti gibi ters kutuda yukarı kaydırma geri alta atlamıyor', t0 === 0 && tUp < -200 && tDown < tUp + 250 && tDown < -50, JSON.stringify({ t0, tUp, tDown }));
    }

    // --- per-site volume: the site keeps its own value, the real volume follows the browser's setting
    {
      const vt = w.createTab({ url: base + '/vol' });
      await loaded(vt, 10000);
      await vt.wc.executeJavaScript("document.getElementById('a').play().then(() => true)", true).catch(() => null);
      await sleep(300);
      // a fresh isolated world sees the untouched volume property = the real volume
      const real = () => vt.wc.executeJavaScriptInIsolatedWorld(1999, [{ code: "Math.round(document.getElementById('a').volume * 100)" }]);
      const site = () => vt.wc.executeJavaScript("Math.round(document.getElementById('a').volume * 100)");
      ctl.setVolumeFor('127.0.0.1', 50, false);
      await sleep(300);
      const r1 = { site: await site(), real: await real() };
      await vt.wc.executeJavaScript("document.getElementById('a').volume = 0.8; true");
      const r2 = { site: await site(), real: await real() };
      vt.wc.reload();
      await loaded(vt, 10000);
      await vt.wc.executeJavaScript("document.getElementById('a').play().then(() => true)", true).catch(() => null);
      await sleep(400);
      const r3 = { site: await site(), real: await real() };
      // the toolbar button opens the volume panel
      await w.uiView.webContents.executeJavaScript("document.getElementById('btn-volume').click(); true");
      const pop = await waitFor(() => w.modal && w.modal.type === 'volume', 2000, 50);
      const popUi = await w.uiView.webContents.executeJavaScript("!!document.querySelector('.volume-pop input[type=range]') && document.querySelector('.vol-val').textContent");
      w.closeModal();
      ctl.setVolumeFor('127.0.0.1', 100, false);
      vt.close({ force: true });
      w.activateTab(tab.id);
      ok('Siteye özel ses ayarı: sitenin kendi sesi bozulmadan gerçek ses kısılıyor ve hatırlanıyor', r1.site === 100 && r1.real === 50 && r2.site === 80 && r2.real === 40 && r3.real === 50 && !!pop && popUi === '%50', JSON.stringify({ r1, r2, r3, pop: !!pop, popUi }));
    }

    // --- bookmarks: star / Ctrl+D -> bar under the address bar; F11 top edge brings the bars down
    {
      const uiq = (code) => w.uiView.webContents.executeJavaScript(code);
      const bt = w.createTab({ url: base + '/a' });
      await loaded(bt, 10000);
      const y0 = w.metrics().content.y;
      w.toggleBookmark();
      await sleep(400);
      const y1 = w.metrics().content.y;
      const ui1 = await uiq("({ bar: !document.getElementById('bmbar').classList.contains('hidden'), chips: document.querySelectorAll('#bmlist .bm').length, star: document.getElementById('btn-star').classList.contains('on') })");
      // like Chrome, the star opens the edit box (name + folder) of the new bookmark
      ok('Yıldız: yer imi eklenince ad/klasör kutusu açılıyor', w.modal && w.modal.type === 'bookmark' && w.modal.data.isNew && Array.isArray(w.modal.data.folders), JSON.stringify(w.modal && w.modal.data && { isNew: w.modal.data.isNew }));
      await capture('16-bookmark-added');
      w.closeModal();
      // open it from the bar in another tab
      const other = w.createTab({ url: base + '/b' });
      await loaded(other, 10000);
      await sleep(300);
      await uiq("document.querySelector('#bmlist .bm').click(); true");
      const opened = await waitFor(() => other.url.startsWith(base + '/a'), 4000, 100);
      // F11: the top edge brings the address + bookmarks bars down over the page
      await w.toggleFocusMode();
      await waitFor(() => w.win.isFullScreen(), 3000, 50);
      await sleep(300);
      w.onScreenEdge('top');
      const peek = await waitFor(() => w.topPeek && w.uiOnTop, 2000, 50);
      await sleep(400);
      const ui2 = await uiq("({ open: document.documentElement.classList.contains('top-open'), top: Math.round(document.getElementById('topbar').getBoundingClientRect().top), bar: !document.getElementById('bmbar').classList.contains('hidden') })");
      w.setTopPeek(false);
      await w.toggleFocusMode();
      await waitFor(() => !w.win.isFullScreen(), 3000, 50);
      await sleep(400);
      const back = await uiq("!document.documentElement.classList.contains('chrome-out')");
      ctl.bookmarks.removeUrl(base + '/a');
      await sleep(300);
      const y2 = w.metrics().content.y;
      bt.close({ force: true });
      other.close({ force: true });
      w.activateTab(tab.id);
      ok('Yer imleri: yıldızla eklenince çubuk çıkıyor, tıklayınca açılıyor, silinince kalkıyor', y1 === y0 + 30 && ui1.bar && ui1.chips === 1 && ui1.star && !!opened && y2 === y0, JSON.stringify({ y0, y1, y2, ui1, opened: !!opened }));
      ok('F11 (Zen gibi): üst kenara gelince adres ve yer imleri çubuğu kayarak iniyor; çıkınca her şey geri geliyor', !!peek && ui2.open && ui2.top === 0 && ui2.bar && back, JSON.stringify({ peek: !!peek, ui2, back }));
    }
    // --- bookmark folders: drag onto a folder, the edit box's folder picker, the manager
    {
      const uiq = (code) => w.uiView.webContents.executeJavaScript(code);
      const bm = ctl.bookmarks;
      const { HANDLERS } = require('./ipc');
      const folder = bm.addFolder('Klasör A');
      const one = bm.add({ url: base + '/a', title: 'A' });
      const two = bm.add({ url: base + '/b', title: 'B' });
      await sleep(500);
      const dragged = await uiq(`(() => {
        const src = document.querySelector('#bmlist .bm[data-id="${one.id}"]');
        const dst = document.querySelector('#bmlist .bm[data-id="${folder.id}"]');
        if (!src || !dst) return 'missing';
        const dt = new DataTransfer();
        src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt }));
        const r = dst.getBoundingClientRect();
        const o = { bubbles: true, cancelable: true, dataTransfer: dt, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
        dst.dispatchEvent(new DragEvent('dragover', o));
        const lit = dst.classList.contains('drop-in');
        dst.dispatchEvent(new DragEvent('drop', o));
        src.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }));
        return lit ? 'ok' : 'no highlight';
      })()`);
      await waitFor(() => bm.parentId(one.id) === folder.id, 2000);
      ok('Yer imi çubukta klasörün üstüne sürüklenince klasörün içine giriyor', dragged === 'ok' && bm.parentId(one.id) === folder.id, `${dragged}, parent ${bm.parentId(one.id)}`);
      w.editBookmark(two.id);
      const pick = w.modal && w.modal.type === 'bookmark' && w.modal.data.folders.some((f) => f.id === folder.id);
      await HANDLERS['bookmark.save'](ctl, w, { id: two.id, title: 'B', url: base + '/b', parentId: folder.id });
      ok('Düzenleme kutusunda klasör seçilince yer imi o klasöre taşınıyor', pick && bm.parentId(two.id) === folder.id && !w.modal, `parent ${bm.parentId(two.id)}`);
      await HANDLERS['bookmark.save'](ctl, w, { id: two.id, title: 'B', url: base + '/b', parentId: '', newFolder: 'Yeni K' });
      const made = bm.folders().find((f) => f.title === 'Yeni K');
      ok('Düzenleme kutusundan yeni klasör açılıp içine taşınıyor', made && bm.parentId(two.id) === made.id);
      ok('Klasör kendi içine taşınamıyor', bm.move(folder.id, folder.id) === false);
      ctl.openBookmarkManager(w);
      const rows = await waitFor(() => uiq(`(() => { const r = [...document.querySelectorAll('.bm-row')]; const a = r.find((x) => x.dataset.id === '${one.id}'); return r.length >= 4 && a ? { rows: r.length, depth: a.style.getPropertyValue('--d') } : null; })()`), 4000);
      ok('Ayarlar → Yer imleri: klasörler ve içindekiler ağaç olarak görünüyor', rows && rows.depth === '1', JSON.stringify(rows));
      await sleep(600);
      await capture('17-bookmark-manager');
      w.closePanel();
      for (const n of [folder, made].filter(Boolean)) bm.remove(n.id);
      await sleep(300);
    }

    // --- session cookies (e.g. YouTube's theater mode "wide=1") survive a restart, encrypted on disk
    {
      const sc = require('./sessioncookies');
      const ses = session.fromPartition('techin-selftest-cookies');
      const file = path.join(OUT_DIR, 'session-cookies-test.bin');
      await ses.cookies.set({ url: 'https://www.youtube.com/', name: 'wide', value: '1', domain: '.youtube.com', secure: true });
      await ses.cookies.set({ url: 'https://example.com/', name: 'keep', value: 'x', expirationDate: Math.floor(Date.now() / 1000) + 3600 });
      const saved = await sc.saveSessionCookies(ses, file);
      const raw = fs.readFileSync(file);
      await ses.clearStorageData({ storages: ['cookies'] });
      const restored = await sc.restoreSessionCookies(ses, file);
      const back = await ses.cookies.get({ name: 'wide' });
      ok('Oturum çerezleri (ör. YouTube sinema modu) yeniden açılışta geri geliyor, diskte şifreli', saved === 1 && restored === 1 && back.length === 1 && back[0].value === '1' && back[0].session && !raw.includes('wide') && !fs.existsSync(file), JSON.stringify({ saved, restored, session: back[0] && back[0].session }));
    }

    // --- a local HTML file must not read other local files (the file:// fuse
    // stays on for castlabs VMP signing; security.js blocks fetch between files)
    {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'techin-file-'));
      fs.writeFileSync(path.join(dir, 'secret.txt'), 'GIZLI');
      fs.writeFileSync(path.join(dir, 'pic.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>');
      fs.writeFileSync(path.join(dir, 'a.html'), "<!doctype html><title>wait</title><img id=\"i\" src=\"pic.svg\"><script>fetch('secret.txt').then((r) => r.text()).then((t) => { document.title = 'READ:' + t; }).catch(() => { document.title = 'BLOCKED'; });</script>");
      const ft = w.createTab({ url: require('node:url').pathToFileURL(path.join(dir, 'a.html')).href });
      const res = await waitFor(async () => {
        const r = await ft.wc.executeJavaScript("({ title: document.title, img: document.getElementById('i') ? document.getElementById('i').naturalWidth : 0 })").catch(() => null);
        return r && r.title !== 'wait' && r.img ? r : null;
      }, 6000, 150);
      ok('Yerel HTML dosyası diğer yerel dosyaları okuyamıyor (resimler yine yükleniyor)', !!res && res.title === 'BLOCKED' && res.img === 10, JSON.stringify(res));
      ft.close({ force: true });
      w.activateTab(tab.id);
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {}
    }

    if (NET) {
      // --- HTTPS upgrade (network)
      tab.load('http://example.com/');
      await loaded(tab, 20000);
      ok('HTTP adres otomatik HTTPS’e yükseltildi', tab.url.startsWith('https://example.com'), tab.url);
      // --- YouTube with the ad blocker on: Home -> Shorts must play (regression: gray screen)
      {
        const yt = w.createTab({ url: 'https://www.youtube.com/' });
        const ytErrs = [];
        yt.wc.on('console-message', (e, l, m) => {
          const msg = String(e.message ?? m);
          if (/JSONPath|Maximum call stack/.test(msg)) ytErrs.push(msg.slice(0, 100));
        });
        await sleep(7000);
        await yt.wc.executeJavaScript("(() => { const a = [...document.querySelectorAll('ytd-guide-entry-renderer a, ytd-mini-guide-entry-renderer a')].find((x) => /shorts/i.test(x.getAttribute('href') || '')); if (a) a.click(); })()", true).catch(() => {});
        const vid = await waitFor(() => yt.wc.executeJavaScript("(() => { const v = document.querySelector('ytd-shorts video'); return !!v && v.readyState > 2 && location.pathname.startsWith('/shorts'); })()"), 15000, 500);
        ok('Reklam engelleyici açıkken YouTube Shorts açılıp oynuyor (gri ekran yok)', vid && !ytErrs.length, ytErrs.join(' | ') || yt.url);
        if (vid) {
          const shortId = (p) => (typeof p === 'string' && p.length > 14 && p.startsWith('/shorts/') ? p : null);
          const before = await waitFor(async () => shortId(await yt.wc.executeJavaScript('location.pathname')), 8000, 200);
          await sleep(800);
          const pt = await yt.wc.executeJavaScript('(() => { const r = document.getElementById("shorts-container").getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()');
          await yt.wc.executeJavaScript("window.__wp = 'none'; window.addEventListener('wheel', (e) => { window.__wp = e.defaultPrevented; }, { passive: true }); true");
          yt.wc.focus();
          yt.wc.sendInputEvent({ type: 'mouseWheel', x: pt.x, y: pt.y, deltaX: 0, deltaY: -100, wheelTicksX: 0, wheelTicksY: -1, canScroll: true, hasPreciseScrollingDeltas: false });
          const after = await waitFor(async () => { const p = await yt.wc.executeJavaScript('location.pathname'); return p !== before && p; }, 5000, 100);
          if (!after) console.log('SHORTS-DIAG', JSON.stringify(await yt.wc.executeJavaScript('({ active: document.activeElement && (document.activeElement.tagName + "#" + document.activeElement.id), focus: document.hasFocus(), prevented: window.__wp, hover: (document.elementFromPoint(innerWidth / 2, innerHeight / 2) || {}).id, btn: !!document.querySelector("#navigation-button-down button") })')));
          ok('Shorts: tek tekerlek adımı YouTube kendi kayma geçişiyle sonraki videoya geçiyor', !!after, `${before} -> ${after}`);
          // Ambient mode switch in the "..." menu must really turn the glow off
          // (YouTube sends that switch without its toggle actions; page.js adds them).
          await sleep(1500);
          const realClick = async (p) => {
            for (const type of ['mouseMove', 'mouseDown', 'mouseUp']) {
              yt.wc.sendInputEvent({ type, x: p.x, y: p.y, button: 'left', clickCount: 1 });
              await sleep(40);
            }
          };
          const ambient = () => yt.wc.executeJavaScript("(() => { const c = document.querySelector('ytd-shorts')?.polymerController; const cc = c && Object.keys(c).map((k) => c[k]).find((v) => v && typeof v === 'object' && 'settingEnabled' in v && 'prefersReducedMotionQuery' in v); return cc ? cc.settingEnabled : null; })()").catch(() => null);
          const menuAt = await yt.wc.executeJavaScript("(() => { const r = [...document.querySelectorAll('button[aria-haspopup], #menu-button button, button')].filter((x) => /Daha fazla|More actions/i.test(x.getAttribute('aria-label') || '')).map((x) => x.getBoundingClientRect()).find((q) => q.width > 0 && q.top >= 0 && q.bottom <= innerHeight); return r ? { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } : null; })()").catch(() => null);
          const was = await ambient();
          if (menuAt && was !== null) {
            await realClick(menuAt);
            const findSwitch = () => yt.wc.executeJavaScript("(() => { const s = [...document.querySelectorAll('yt-list-item-view-model [role=\"switch\"]')].find((x) => x.offsetParent && /Ambi/i.test(x.getAttribute('aria-label') || '')); if (!s) return null; const q = s.getBoundingClientRect(); return { x: Math.round(q.left + q.width / 2), y: Math.round(q.top + q.height / 2), on: s.getAttribute('aria-checked') === 'true' }; })()").catch(() => null);
            // Two flips (on->off->on or off->on->off): the effect must follow the switch each time.
            const trail = [];
            for (let i = 0; i < 2; i++) {
              if (i > 0) await realClick(menuAt); // the menu closes after a tap
              const sw = await waitFor(findSwitch, 4000, 200);
              if (!sw) break;
              await realClick(sw);
              const want = !sw.on;
              trail.push(`${sw.on}->${(await waitFor(async () => ((await ambient()) === want ? 'ok' : null), 3000, 150)) ? want : await ambient()}`);
              await sleep(600);
            }
            const good = trail.length === 2 && trail.every((s) => s === 'true->false' || s === 'false->true');
            ok('Shorts: "Ambiyans modu" düğmesi efekti gerçekten açıp kapatıyor', good, `başta ${was}; düğme->efekt: ${trail.join(', ')}`);
          } else {
            ok('Shorts: "Ambiyans modu" düğmesi efekti gerçekten açıp kapatıyor', false, `menü ${!!menuAt}, ambiyans ${was}`);
          }
          // Wheel over the open comments panel scrolls the comments, not the videos.
          await sleep(1500);
          const cBtn = await yt.wc.executeJavaScript("(() => { const b = [...document.querySelectorAll('button')].filter((x) => /yorum|comment/i.test(x.getAttribute('aria-label') || '')).map((x) => x.getBoundingClientRect()).find((q) => q.width > 0 && q.top >= 0 && q.bottom <= innerHeight); return b ? { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) } : null; })()").catch(() => null);
          const panelState = () => yt.wc.executeJavaScript("(() => { const p = [...document.querySelectorAll('ytd-engagement-panel-section-list-renderer')].find((x) => x.offsetParent && /comment/i.test(x.getAttribute('target-id') || x.id || '') && x.getBoundingClientRect().width > 50); if (!p) return null; const r = p.getBoundingClientRect(); const sc = [...p.querySelectorAll('*')].find((n) => n.scrollHeight > n.clientHeight + 1 && /(auto|scroll)/.test(getComputedStyle(n).overflowY)); return sc ? { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height * 0.6), top: Math.round(sc.scrollTop), path: location.pathname } : null; })()").catch(() => null);
          if (cBtn) {
            for (const type of ['mouseMove', 'mouseDown', 'mouseUp']) {
              yt.wc.sendInputEvent({ type, x: cBtn.x, y: cBtn.y, button: 'left', clickCount: 1 });
              await sleep(40);
            }
          }
          const p0 = await waitFor(panelState, 8000, 250);
          let p1 = null;
          if (p0) {
            for (let i = 0; i < 3; i++) {
              yt.wc.sendInputEvent({ type: 'mouseWheel', x: p0.x, y: p0.y, deltaX: 0, deltaY: -100, wheelTicksX: 0, wheelTicksY: -1, canScroll: true, hasPreciseScrollingDeltas: false });
              await sleep(250);
            }
            await sleep(1200);
            p1 = await panelState();
          }
          ok('Shorts: yorumların üstünde tekerlek yorumları kaydırıyor, video değişmiyor', !!p0 && !!p1 && p1.path === p0.path && p1.top > p0.top, JSON.stringify({ p0, p1 }));
        }
        yt.close({ force: true });
        w.activateTab(tab.id);
      }
      // --- Instagram Reels: one notch = one reel, slid Firefox-like (transform slide)
      {
        const ig = w.createTab({ url: 'https://www.instagram.com/reels/' });
        await sleep(9000);
        const FEED = "[...document.querySelectorAll('div')].find((n) => /y/.test(getComputedStyle(n).scrollSnapType) && n.scrollHeight > n.clientHeight + 100)";
        const pt = await ig.wc.executeJavaScript(`(() => { const f = ${FEED}; if (!f) return null; const r = f.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`).catch(() => null);
        const trail = [];
        if (pt) {
          // down, up, down: stays within the reels Instagram shows before asking to log in
          for (const down of [true, false, true]) {
            const before = await ig.wc.executeJavaScript('location.pathname');
            await ig.wc.executeJavaScript("window.__igT = null; (() => { const f = " + FEED + "; const fr = f.getBoundingClientRect(); let cur = document.elementFromPoint(fr.left + fr.width / 2, fr.top + fr.height / 2); while (cur && cur.parentElement !== f) cur = cur.parentElement; const k = [cur || [...f.children].sort((p, q) => Math.abs(p.getBoundingClientRect().top - fr.top) - Math.abs(q.getBoundingClientRect().top - fr.top))[0]]; let t0 = null; let y0 = null; (function r() { const y = k[0].getBoundingClientRect().top; if (t0 === null && y0 !== null && y !== y0) t0 = performance.now(); if (y0 === null) y0 = y; if (t0 !== null && window.__igT === null && performance.now() - t0 >= 100) window.__igT = Math.round((Math.abs(y - y0) / k[0].getBoundingClientRect().height) * 100); if (t0 === null || performance.now() - t0 < 200) requestAnimationFrame(r); })(); })(); true").catch(() => {});
            ig.wc.focus();
            ig.wc.sendInputEvent({ type: 'mouseWheel', x: pt.x, y: pt.y, deltaX: 0, deltaY: down ? -100 : 100, wheelTicksX: 0, wheelTicksY: down ? -1 : 1, canScroll: true, hasPreciseScrollingDeltas: false });
            const after = await waitFor(async () => {
              const p = await ig.wc.executeJavaScript('location.pathname').catch(() => before);
              return p !== before ? p : null;
            }, 3000, 100);
            const startMs = await ig.wc.executeJavaScript('window.__igT').catch(() => null);
            trail.push({ down, changed: !!after, pctAt100ms: startMs });
            await sleep(900);
          }
        }
        // Chromium's own snap creeps (~5% of the way after 100 ms of motion); the slide is ~half way.
        // A background window may skip frames and miss one measurement; every one taken must be fast.
        const measured = trail.filter((r) => r.pctAt100ms !== null);
        const good = trail.length === 3 && trail.every((r) => r.changed) && measured.length >= 2 && measured.every((r) => r.pctAt100ms >= 30);
        ok('Instagram Reels: tek tekerlek adımı hızlı başlayıp bir sonraki/önceki reel’e kayıyor', good, JSON.stringify(trail));
        ig.close({ force: true });
        w.activateTab(tab.id);
      }
      // --- Chrome Web Store used to crash the whole browser (webstorePrivate)
      {
        const ws = w.createTab({ url: 'https://chromewebstore.google.com/detail/ublock-origin-lite/ddkjiahejlhfcafbddmgiahcphecmpfh' });
        await loaded(ws, 20000);
        await sleep(4000);
        const st = await ws.wc.executeJavaScript("({ api: typeof chrome !== 'undefined' && chrome.webstorePrivate === globalThis.electronWebstore, title: document.title })").catch((e) => ({ err: e.message }));
        ok('Chrome Web Mağazası açılınca tarayıcı çökmüyor (çalışan kurulum API\'si yerinde)', st && st.api === true && !st.err, JSON.stringify(st));
        ws.close({ force: true });
        w.activateTab(tab.id);
      }
      // --- Google sign-in: "Google Chrome" of our engine's version, only on accounts.google.com
      tab.load('https://accounts.google.com/ServiceLogin?hl=tr&continue=https://www.youtube.com/');
      await loaded(tab, 20000);
      await sleep(2500);
      const gua = await tab.wc.executeJavaScript("({ ua: navigator.userAgent, brands: navigator.userAgentData ? navigator.userAgentData.brands.map((b) => b.brand).join(',') : '' })");
      ok('Google giriş sayfasında Google Chrome kimliği (motorun kendi sürümüyle)', new RegExp('Chrome/' + process.versions.chrome.split('.')[0] + '\\.').test(gua.ua) && /Google Chrome/.test(gua.brands), gua.ua + ' / ' + gua.brands);
      {
        // the real check: Google takes the e-mail step instead of "this browser may not be secure"
        const box = await tab.wc.executeJavaScript("(() => { const i = document.querySelector('input[type=email], input[name=identifier]'); if (!i) return null; const r = i.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()");
        let verdict = 'giriş kutusu yok';
        if (box) {
          tab.wc.focus();
          for (const type of ['mouseDown', 'mouseUp']) tab.wc.sendInputEvent({ type, x: box.x, y: box.y, button: 'left', clickCount: 1 });
          await sleep(300);
          for (const ch of 'techin.deneme.kontrol.9271@gmail.com') tab.wc.sendInputEvent({ type: 'char', keyCode: ch });
          await sleep(300);
          tab.wc.sendInputEvent({ type: 'keyDown', keyCode: 'Return' });
          tab.wc.sendInputEvent({ type: 'keyUp', keyCode: 'Return' });
          verdict = (await waitFor(() => (/\/rejected/.test(tab.wc.getURL()) ? 'reddedildi' : /bulunamad|find your/i.test(tab.wc.getURL()) ? 'ok' : null), 9000, 300)) || (await tab.wc.executeJavaScript('/bulunamad|couldn.t find|password|şifre|parola/i.test(document.body.innerText) ? "ok" : "?"'));
        }
        ok('Google girişi engellenmiyor ("Bu tarayıcı güvenli olmayabilir" çıkmıyor)', verdict === 'ok', verdict + ' ' + tab.wc.getURL().slice(0, 60));
      }
      tab.load('https://example.com/');
      await loaded(tab, 20000);
      const back = await tab.wc.executeJavaScript('navigator.userAgent');
      ok('Diğer sitelerde yeniden Chrome kimliği', /Chrome\/\d+/.test(back) && !/Firefox/.test(back), back);
      // --- certificate errors (network)
      tab.load('https://self-signed.badssl.com/');
      ok('Geçersiz sertifika engellendi ve uyarı gösterildi', await waitFor(() => tab.error && tab.error.kind === 'cert', 20000), tab.error && tab.error.desc);
      await sleep(300);
      await capture('05-cert');
      w.errorAction('back');
      const thr = ctl.protection.counts();
      ok('Zararlı/oltalama listeleri indirildi', thr.malware > 100 && thr.phishing > 100, `${thr.malware} + ${thr.phishing}`);
    }

    // --- close / reopen, shortcuts, spaces, incognito, session restore
    const countBefore = w.tabs.size;
    const closing = w.createTab({ url: base + '/a' });
    await loaded(closing);
    w.closeTab(closing.id);
    ok('Sekme kapatıldı', await waitFor(() => w.tabs.size === countBefore, 5000));
    w.reopenClosed();
    ok('Kapatılan sekme geri açıldı (Ctrl+Shift+T)', await waitFor(() => w.tabs.size === countBefore + 1 && w.activeTab()?.url.endsWith('/a'), 5000));
    w.activeTab().close({ force: true });
    await sleep(200);
    w.activateTab(tab.id);
    ok('Ctrl+T kısayolu komut çubuğunu açıyor', w.handleKey({ type: 'keyDown', control: true, code: 'KeyT', key: 't' }, tab) && w.modal?.type === 'palette');
    w.closeModal();
    ok('Ctrl+Tab sonraki sekmeye geçiyor', w.handleKey({ type: 'keyDown', control: true, code: 'Tab', key: 'Tab' }, tab) && w.activeTabId !== tab.id);
    w.activateTab(tab.id);
    const sp2 = ctl.library.addSpace({ name: 'İş', icon: '💼', hue: 20 });
    w.switchSpace(sp2.id);
    ok('Yeni alana geçildi (boş başlangıç ekranı)', w.activeSpaceId === sp2.id && w.activeTabId === null);
    w.switchSpace(ctl.library.spaces[0].id);
    ok('Eski alana dönünce son sekme geri geldi', w.activeTabId === tab.id);
    await tab.wc.executeJavaScript('document.cookie = "techin_test=1; max-age=600"; true');
    const inc = ctl.newWindow({ incognito: true });
    await waitFor(() => inc.uiReady, 10000);
    const itab = inc.openUrl(base + '/second', { newTab: true });
    await loaded(itab);
    const icookie = await itab.wc.executeJavaScript('document.cookie');
    ok('Gizli pencere çerezleri normal pencereyle paylaşmıyor', !icookie.includes('techin_test'), icookie || '(boş)');
    ok('Gizli pencere geçmişe kaydetmiyor', !ctl.history.items.some((it) => it.url === base + '/second' && it.last > Date.now() - 3000));
    inc.win.close();
    await sleep(300);
    const snapshot = JSON.parse(JSON.stringify(w.serialize()));
    const r = ctl.newWindow({ restore: snapshot });
    await waitFor(() => r.uiReady, 10000);
    await loaded(r.activeTab());
    ok('Oturum geri yüklendi (sekmeler + etkin sekme)', r.tabs.size === w.tabs.size && r.activeTab()?.url === tab.url, `${r.tabs.size}/${w.tabs.size} sekme`);
    ok('Geri yüklenen arka plan sekmeleri uykuda başlıyor (RAM tasarrufu)', [...r.tabs.values()].filter((x) => x.alive).length === 1);
    r.win.close();
    await sleep(300);
    w.win.focus();

    // --- v1.0.1: search words, Arc-style top bar, split view, hidden sidebar, updates
    const sw = w.openUrl('youtube', { newTab: true });
    ok('Tek kelime ("youtube") arama motorunda aranıyor', sw.url.startsWith('https://www.google.com/search?q=youtube'), sw.url);
    sw.close({ force: true });
    await sleep(200);
    w.activateTab(tab.id);
    await sleep(300);
    const tb = await w.uiView.webContents.executeJavaScript(`(() => {
      const r = (s) => document.querySelector(s).getBoundingClientRect();
      const close = r('.winctl .close'), copy = r('#btn-copy'), url = r('#urlbar');
      const sb = r('#btn-sidebar'), back = r('#btn-back');
      return { W: innerWidth, closeRight: close.right, closeTop: close.top, copyLeftOfUrl: copy.right <= url.left + 1, navGap: back.left - sb.right, newTabLast: document.getElementById('today').nextElementSibling.id === 'btn-newtab' };
    })()`);
    ok('Kapat düğmesi sağ üst köşede', Math.abs(tb.closeRight - tb.W) < 2 && tb.closeTop < 4, JSON.stringify({ right: tb.closeRight, W: tb.W }));
    ok('Üst çubukta adresin solunda bağlantı kopyalama düğmesi', tb.copyLeftOfUrl);
    ok('Geri/ileri/yenile kenar çubuğu düğmesinin hemen yanında', tb.navGap >= 0 && tb.navGap < 12, `boşluk ${Math.round(tb.navGap)} px`);
    ok('Yeni sekme düğmesi sekme listesinin altında', tb.newTabLast);
    const { clipboard } = require('electron');
    await clipboard.writeText('');
    await w.uiView.webContents.executeJavaScript("document.getElementById('btn-copy').click(); true");
    ok('Kopyala düğmesi sayfa adresini panoya kopyalıyor', await waitFor(async () => (await clipboard.readText()) === tab.url, 3000), await clipboard.readText());
    w.toggleSplit(other.id);
    await sleep(500);
    ok('Bölünmüş görünüm: iki sayfa yan yana', w.shownViews.length === 2 && w.paneRects().length === 2, `${w.shownViews.length} görünüm`);
    const [pa, pb] = w.paneRects();
    ok('Bölünmüş görünüm: yarımlar çakışmıyor', pa.x + pa.width < pb.x && Math.abs(pa.width - pb.width) <= 1);
    await capture('13-split');
    w.toggleSplit();
    ok('Bölünmüş görünüm kapandı', w.shownViews.length === 1 && !w.split);
    ctl.setSetting('sidebarHidden', true);
    await sleep(400);
    ok('Kenar çubuğu gizlenince sayfa genişliyor', w.metrics().sidebar === 0 && w.metrics().content.x === w.metrics().gap);
    await capture('14-sidebar-hidden');
    ctl.setSetting('sidebarHidden', false);
    ctl.updater.useTestFeed(base + '/update/');
    await ctl.updater.check(true);
    ok('Yeni güncelleme bulundu', await waitFor(() => ctl.updater.state.status === 'available', 8000), JSON.stringify({ s: ctl.updater.state.status, v: ctl.updater.state.version, e: ctl.updater.state.error }));
    ok('"Yeni güncelleme var, indirmek ister misiniz?" penceresi açıldı', await waitFor(() => w.modal && w.modal.type === 'update', 3000));
    await sleep(300);
    ok('Üst çubukta "Güncelleme var" düğmesi görünüyor', await w.uiView.webContents.executeJavaScript("!document.getElementById('btn-update').classList.contains('hidden')"));
    await capture('15-update');
    await w.uiView.webContents.executeJavaScript("[...document.querySelectorAll('.update-dialog .btn.primary')].pop().click(); true");
    ok('Güncelleme indirildi ve doğrulandı (sha512)', await waitFor(() => ctl.updater.state.status === 'ready', 15000), JSON.stringify({ s: ctl.updater.state.status, e: ctl.updater.state.error }));
    await sleep(300);
    await capture('16-update-ready');
    w.closeModal();

    // --- UI walkthrough (clicks every settings section, types into the command bar ...)
    const ux = (code) => w.uiView.webContents.executeJavaScript(code);
    const pageShown = w.shownViews.length > 0;
    w.openPanel('settings');
    await sleep(600);
    {
      // Settings float as a window over the live page (dimmed), UI raised on top.
      const st = await ux("(() => { const p = document.getElementById('panel').getBoundingClientRect(); const c = document.getElementById('content').getBoundingClientRect(); return { hole: getComputedStyle(document.getElementById('bg')).clipPath !== 'none', bg: !document.getElementById('panelbg').classList.contains('hidden'), inset: Math.round(p.left - c.left), w: Math.round(p.width), cw: Math.round(c.width) }; })()");
      ok('Ayarlar ortada ayrı bir pencere, arkasında canlı sayfa görünüyor', st.bg && st.inset >= 20 && st.w < st.cw && (!pageShown || (st.hole && w.shownViews.length > 0 && w.uiOnTop)), JSON.stringify({ ...st, pageShown, views: w.shownViews.length, uiOnTop: w.uiOnTop }));
    }
    const sections = await ux('document.querySelectorAll(".snav button").length');
    let memRows = 0;
    const perf = await ux('[...document.querySelectorAll(".snav button")].findIndex((b) => /Performans|Performance/.test(b.textContent))');
    for (let i = 0; i < sections; i++) {
      await ux(`document.querySelectorAll(".snav button")[${i}].click(); true`);
      await sleep(i === perf ? 900 : i === 3 ? 500 : 180);
      if (i === 2) await capture('06b-privacy');
      if (i === 3) await capture('06d-passwords');
      if (i === perf) {
        await capture('06c-performance');
        memRows = await ux('document.querySelectorAll(".memrow").length');
      }
    }
    ok('Tüm ayar bölümleri açıldı', sections === 13, `${sections} bölüm`);
    ok('Performans bölümü sekme belleklerini listeliyor', memRows >= 1, `${memRows} satır`);
    await ux('document.querySelectorAll(".snav button")[0].click(); true');
    await sleep(300);
    await capture('06-settings');
    w.openPanel('history');
    await sleep(400);
    ok('Geçmiş paneli kayıtları gösteriyor', (await ux('document.querySelectorAll(".hrow").length')) >= 1);
    w.openPanel('downloads');
    await sleep(300);
    ok('İndirilenler paneli dosyaları gösteriyor', (await ux('document.querySelectorAll(".dl").length')) >= 2);
    await capture('06d-downloads');
    w.closePanel();
    w.openPalette('new');
    await sleep(200);
    await ux('const i = document.querySelector(".palette input"); i.value = "sec"; i.dispatchEvent(new InputEvent("input", { inputType: "insertText" })); true');
    await sleep(400);
    const rows = await ux('document.querySelectorAll(".palette .res").length');
    ok('Komut çubuğu yazınca sonuç listeliyor', rows >= 2, `${rows} sonuç`);
    await ux('document.querySelector(".palette input").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); true');
    ok('Esc komut çubuğunu kapatıyor', await waitFor(() => !w.modal, 2000));
    // Raising the UI over the page must not flash the UI's own background where
    // the page is (regression: black flicker when opening site settings).
    let raiseShot = null;
    {
      const c = w.buildState().layout.content;
      const rect = { x: Math.round(c.x + c.width / 2 - 20), y: Math.round(c.y + c.height / 2 - 20), width: 40, height: 40 };
      const cv = w.win.contentView;
      const add = cv.addChildView;
      cv.addChildView = function (v, ...rest) {
        const res = add.call(this, v, ...rest);
        if (v === w.uiView && w.modal && !raiseShot) raiseShot = w.uiView.webContents.capturePage(rect);
        return res;
      };
      setTimeout(() => (cv.addChildView = add), 1500);
    }
    await ctl.siteInfo(w);
    await sleep(300);
    {
      let alpha = null;
      if (raiseShot) {
        const b = (await raiseShot).toBitmap();
        let s = 0;
        for (let i = 3; i < b.length; i += 4) s += b[i];
        alpha = Math.round(s / (b.length / 4));
      }
      ok('Pencere açılırken sayfa bir an kararmıyor (titreme yok)', alpha !== null && alpha < 200, `arayüz üste alındığında sayfa bölgesi opaklığı: ${alpha}/255`);
    }
    ok('Site bilgisi penceresi açıldı', (await ux('!!document.querySelector(".siteinfo")')) && w.modal?.type === 'siteinfo');
    await capture('09-siteinfo');
    w.closeModal();
    w.openModal({ type: 'space', data: { id: null, name: '', icon: '', hue: 150 } });
    await sleep(300);
    ok('Alan düzenleyici açıldı', await ux('!!document.querySelector(".hue")'));
    await capture('10-space');
    const spacesBefore = ctl.library.spaces.length;
    await ux('(() => { const i = document.querySelector(".dialog input"); i.value = "Oyun"; i.dispatchEvent(new Event("input")); document.querySelector(".emojis button:nth-child(4)").click(); [...document.querySelectorAll(".dialog .btn.primary")].pop().click(); return true; })()');
    const made = await waitFor(() => ctl.library.spaces.length === spacesBefore + 1 && !w.modal, 3000);
    const newest = ctl.library.spaces[ctl.library.spaces.length - 1];
    ok('Arayüzden yeni alan oluşturuldu ve geçildi', made && newest.name === 'Oyun' && w.activeSpaceId === newest.id, newest.name + ' ' + newest.icon);
    w.switchSpace(ctl.library.spaces[0].id);
    ctl.setSetting('language', 'en');
    await sleep(300);
    const en = await ux('document.querySelector("#btn-newtab .t").textContent');
    ok('Arayüz İngilizceye geçiyor', en === 'New tab', en);
    ctl.setSetting('language', 'tr');
    await sleep(200);
    ok('Arayüzde JavaScript/CSP hatası yok', uiErrors.length === 0, uiErrors.slice(0, 3).join(' | '));

    // --- memory
    await sleep(300);
    const mem = ctl.memoryStats(w);
    const pm = require('electron').app.getAppMetrics().map((x) => `${x.type}:${Math.round((x.memory.privateBytes || x.memory.workingSetSize) / 1024)}`).join(' ');
    const mu = process.memoryUsage();
    console.log(`       ana süreç JS: heap ${Math.round(mu.heapUsed / 1048576)} MB, external ${Math.round(mu.external / 1048576)} MB, arrayBuffers ${Math.round(mu.arrayBuffers / 1048576)} MB`);
    ok('Bellek ölçümü', mem.total > 0, `toplam ${mem.total} MB, ${mem.processes} işlem, ${mem.tabs.length} sekme — ${pm}`);

    // --- light/dark + compact screenshots
    tab.load(base + '/long');
    await loaded(tab);
    ctl.setSetting('sidebarCompact', true);
    await sleep(500);
    ok('Simge şeridi modunda kenar çubuğu 52 px', w.metrics().sidebar === 52);
    ok('Simge şeridinde üstte boşluk yok (alan başlığı gizli)', await w.uiView.webContents.executeJavaScript("getComputedStyle(document.getElementById('spacehead')).display === 'none'"));
    await capture('07-compact');
    ctl.setSetting('sidebarCompact', false);
    ctl.setSetting('theme', 'light');
    await sleep(700);
    await capture('08-light');
    // Drag & drop in the sidebar with real DOM drag events.
    const dnd = (fromSel, toId) =>
      ux(`(() => {
        const dt = new DataTransfer();
        const src = document.querySelector('${fromSel}');
        if (!src) return 'no source';
        src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt }));
        const to = document.getElementById('${toId}');
        const r = to.getBoundingClientRect();
        const o = { bubbles: true, cancelable: true, dataTransfer: dt, clientX: r.left + 6, clientY: r.top + 6 };
        to.dispatchEvent(new DragEvent('dragover', o));
        to.dispatchEvent(new DragEvent('drop', o));
        src.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }));
        return 'ok';
      })()`);
    await dnd(`#today .row[data-tab="${tab.id}"]`, 'favorites');
    await waitFor(() => ctl.library.favorites.length === 1, 3000);
    await sleep(200);
    await dnd(`#today .row[data-tab="${other.id}"]`, 'pinned');
    await waitFor(() => ctl.library.spaces[0].pinned.length === 1, 3000);
    await sleep(400);
    ok('Sürükle-bırak: sekme sık kullanılanlara ve sabitlenenlere taşındı', ctl.library.favorites.length === 1 && ctl.library.spaces[0].pinned.length === 1, `fav ${ctl.library.favorites.length}, sabit ${ctl.library.spaces[0].pinned.length}`);
    await capture('11-favorites');
    {
      // Arc-style: favorites sit at the bottom, right above the downloads button
      const pos = async () =>
        w.uiView.webContents.executeJavaScript("(() => { const f = document.getElementById('favorites').getBoundingClientRect(); const foot = document.querySelector('.sb-foot').getBoundingClientRect(); const list = document.getElementById('sbscroll').getBoundingClientRect(); return { favTop: Math.round(f.top), favBottom: Math.round(f.bottom), footTop: Math.round(foot.top), listTop: Math.round(list.top), tiles: document.querySelectorAll('#favorites .fav').length, w: Math.round(document.querySelector('#favorites .fav').getBoundingClientRect().width) }; })()");
      const wide = await pos();
      ctl.setSetting('sidebarCompact', true);
      await sleep(400);
      const narrow = await pos();
      ctl.setSetting('sidebarCompact', false);
      await sleep(300);
      const atBottom = (p) => p.tiles >= 1 && p.favTop > p.listTop && p.footTop - p.favBottom >= 0 && p.footTop - p.favBottom < 24;
      ok('Sık kullanılanlar altta, indirme düğmesinin hemen üstünde (dar hâlde sekme gibi)', atBottom(wide) && atBottom(narrow) && narrow.w < 50, JSON.stringify({ wide, narrow }));
    }
    ctl.setSetting('theme', 'dark');
    await sleep(700);
    await capture('08-dark');

    // --- Chrome extensions: a local test extension exercising the API we add
    {
      const X = ctl.extensions;
      ok('Eklenti sistemi hazır', X && X.ready);
      const dir = path.join(OUT_DIR, 'probe-ext-' + Date.now());
      for (const d of fs.readdirSync(OUT_DIR)) if (d.startsWith('probe-ext-')) fs.rmSync(path.join(OUT_DIR, d), { recursive: true, force: true });
      writeProbeExtension(dir);
      const page = w.createTab({ url: base + '/a' });
      await loaded(page);
      const ext = await X.api.loadExtension(dir);
      const id = ext.id;
      const btn = () => (X.uiState(w).items || []).find((i) => i.id === id) || {};
      ok('Eklenti: araç çubuğu düğmesi + rozet (service worker, chrome.action)', await waitFor(() => btn().badge === '7', 8000), JSON.stringify(btn()));
      ok('Eklenti: düğme arayüzde çizildi', await waitFor(() => w.uiView.webContents.executeJavaScript(`!!document.querySelector('#extbar button[data-ext="${id}"] .ext-badge')`), 3000));
      ok('Eklenti: kurulunca onInstalled geldi, sağ tık maddeleri oluştu', await waitFor(() => X.menus.get(id)?.size === 2, 5000));
      page.reload();
      await loaded(page);
      ok('Eklenti: içerik betiği sayfada çalıştı', await waitFor(() => page.wc.executeJavaScript('document.documentElement.dataset.probe === "1"'), 3000));
      ok('Eklenti: tabs.onUpdated olayı ulaştı', await waitFor(() => btn().title === 'done ' + base + '/a', 5000), btn().title);
      const sel = X.pageMenuItems(page, { selectionText: 'Merhaba', mediaType: 'none' });
      ok('Eklenti: seçimde sağ tık maddesi (%s)', sel.length === 1 && sel[0].label === 'Probe: Merhaba', JSON.stringify(sel.map((i) => i.label)));
      const all = X.pageMenuItems(page, { mediaType: 'none' });
      ok('Eklenti: birden çok madde → eklenti adıyla alt menü', all.length === 1 && all[0].submenu && all[0].submenu.length === 2);
      if (sel[0]) sel[0].click();
      ok('Eklenti: menü tıklaması eklentiye ulaştı, eklenti cevap verdi', await waitFor(() => btn().badge === 'C', 5000), btn().badge);
      X.activate(w, id, { x: 900, y: 6, width: 30, height: 30 });
      const pop = await waitFor(() => X.popup && X.popup.id === id && !X.popup.view.webContents.isLoading() && X.popup, 8000);
      await sleep(400);
      const pb = pop && pop.view.getBounds();
      ok('Eklenti: açılır pencere içeriğine göre boyutlandı', pb && Math.abs(pb.width - 300) <= 2 && Math.abs(pb.height - 180) <= 2, JSON.stringify(pb));
      await capture('14-extension-popup');
      const q = pop ? await pop.view.webContents.executeJavaScript('q()').catch((e) => ({ err: e.message })) : {};
      ok('Eklenti: açılır pencere etkin sekmeyi buldu (tabs.query)', q.active === page.wc.id && q.url === base + '/a', JSON.stringify(q));
      ok('Eklenti: storage.sync, windows, callback biçimi', q.sync === 5 && q.win >= 1 && q.cb === 1, JSON.stringify(q));
      ok('Eklenti: service worker kendi tabs.query cevabını verdi', q.sw === page.wc.id, q.sw);
      if (pop) await pop.view.webContents.executeJavaScript('window.close(); 1').catch(() => {});
      ok('Eklenti: window.close() açılır pencereyi kapattı', await waitFor(() => !X.popup, 3000));
      await X.call(id, 'runtime.openOptionsPage', [], {});
      const opt = await waitFor(() => [...w.tabs.values()].find((t) => t.url.startsWith(`chrome-extension://${id}/`) && t.alive && !t.wc.isLoading()), 5000);
      ok('Eklenti: seçenekler sayfası sekmede açıldı', opt && opt.title === 'Probe options', opt && opt.title);
      if (opt) w.closeTab(opt.id);
      {
        // An extension's hidden page (Google Translate's audio) must not be a window:
        // a hidden window kept the browser alive after closing it, and reopening lost the tabs.
        const { BrowserWindow } = require('electron');
        const before = BrowserWindow.getAllWindows().length;
        await X.call(id, 'offscreen.createDocument', [{ url: 'options.html', reasons: ['AUDIO_PLAYBACK'], justification: 'test' }], {});
        const has = await X.call(id, 'offscreen.hasDocument', [], {});
        ok('Eklenti: görünmez sayfa açıldı ama pencere değil (tarayıcıyı kapanmaktan alıkoymaz)', has && BrowserWindow.getAllWindows().length === before, `${before} -> ${BrowserWindow.getAllWindows().length}`);
        await X.call(id, 'offscreen.closeDocument', [], {});
      }
      ctl.openExtensionSettings(w);
      ok('Ayarlar → Eklentiler listesinde görünüyor', await waitFor(() => w.uiView.webContents.executeJavaScript("[...document.querySelectorAll('.ext-row b')].some((b) => b.textContent === 'Techin Probe')"), 4000));
      await sleep(700);
      await capture('15-extensions-settings');
      w.closePanel();
      await X.uninstall(id);
      ok('Eklenti: kaldırıldı, düğmesi gitti', await waitFor(() => !btn().id, 3000));

      if (NET && process.argv.includes('--drm')) {
        // Chrome Web Store: after an install Chromium puts its crashing store API
        // back on the store page; it must be swapped for the working one.
        const store = w.createTab({ url: 'https://chromewebstore.google.com/detail/aapbdbdomjkkjkaonfhkkikfgjllcleb' });
        await loaded(store, 30000);
        await sleep(2500);
        const same = () => store.wc.executeJavaScript('chrome.webstorePrivate === globalThis.electronWebstore && typeof chrome.webstorePrivate.beginInstallWithManifest3 === "function"');
        ok('Chrome Web Mağazası: kurulum API\'si hazır', await same());
        const { installExtension } = require('electron-chrome-web-store');
        const gt = await installExtension('aapbdbdomjkkjkaonfhkkikfgjllcleb', { session: X.ses, extensionsPath: X.dir }).catch((e) => e);
        ok('Mağazadan Google Çeviri kuruldu', gt && gt.id === 'aapbdbdomjkkjkaonfhkkikfgjllcleb', gt && (gt.version || gt.message));
        store.wc.mainFrame.send('chrome.management.onInstalled', { id: 'aapbdbdomjkkjkaonfhkkikfgjllcleb', enabled: true });
        await sleep(1500);
        ok('Kurulumdan sonra mağaza sayfası çalışan API\'yi kullanıyor (çökme yok)', await same());
        ok('Google Çeviri: sağ tık maddesi oluştu', await waitFor(() => X.menus.get('aapbdbdomjkkjkaonfhkkikfgjllcleb')?.size >= 1, 8000));
        await X.uninstall('aapbdbdomjkkjkaonfhkkikfgjllcleb');
        w.closeTab(store.id);
      }
    }
  } catch (err) {
    ok('Beklenmeyen hata', false, err.stack);
  }

  server.close();
  const passed = results.filter((r) => r.pass).length;
  const summary = { passed, failed: results.length - passed, total: results.length, seconds: Math.round((Date.now() - t0) / 1000), results };
  fs.writeFileSync(path.join(OUT_DIR, 'report.json'), JSON.stringify(summary, null, 2));
  console.log(`\n${passed}/${results.length} test geçti (${summary.seconds} sn). Rapor: ${path.join(OUT_DIR, 'report.json')}`);
  setTimeout(() => app.exit(summary.failed ? 1 : 0), 300);
}

module.exports = { run };
