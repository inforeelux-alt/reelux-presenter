const { app, BrowserWindow, ipcMain, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
const crypto = require('crypto');

const CLOUD_RELAY_BASE = 'https://reelux-gallery.vercel.app/api/presenter/remote';
let cloudCodeCache = '';
function getCloudRemoteCode() {
  if (cloudCodeCache) return cloudCodeCache;
  const f = path.join(app.getPath('userData'), 'remote-code.txt');
  try {
    if (fs.existsSync(f)) {
      const existing = fs.readFileSync(f, 'utf8').trim();
      if (/^[A-Z0-9]{6,12}$/.test(existing)) { cloudCodeCache = existing; return cloudCodeCache; }
    }
  } catch {}
  cloudCodeCache = crypto.randomBytes(4).toString('hex').toUpperCase();
  try { fs.writeFileSync(f, cloudCodeCache); } catch {}
  return cloudCodeCache;
}

const BRIDGE_PORT = 47390;
const LYRICS_CACHE = { ts: 0, songs: [] };
const LYRICS_TTL_MS = 15 * 60 * 1000;

function getCacheDir(sub = '') {
  const dir = path.join(app.getPath('userData'), 'offline-cache', sub);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function readJsonCache(filePath, fallback = null) {
  try {
    if (fs.existsSync(filePath)) return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {}
  return fallback;
}

function writeJsonCache(filePath, data) {
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(data));
  } catch {}
}

let mainWin = null;
let audienceWin = null;
let stageWin = null;
let sseClients = new Set();
let liveState = {
  cueTitle: 'Welcome Screen',
  slideIdx: 0,
  slides: [{ label: 'READY', text: 'REELUX PRESENTER\nReady for Live Stage', ref: '', chords: '' }],
  slide: { label: 'READY', text: 'REELUX PRESENTER\nReady for Live Stage', ref: '', chords: '' },
  nextSlide: null,
  bg: '',
  lowerThird: true,
  black: false,
  clearText: false,
  alertText: '',
  showAlert: false,
  timer: '',
};

function getLanIps() {
  const ips = [];
  const ifaces = os.networkInterfaces();
  for (const name of Object.keys(ifaces)) {
    for (const iface of ifaces[name] || []) {
      if (iface.family === 'IPv4' && !iface.internal) {
        ips.push(iface.address);
      }
    }
  }
  return ips;
}

function decodeHtml(str = '') {
  return String(str)
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&ndash;/g, '–')
    .replace(/&mdash;/g, '—');
}

function slugToTitle(slug = '') {
  return decodeURIComponent(slug)
    .replace(/^\/+|\/+$/g, '')
    .split('-')
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

function detectLang(text = '', slug = '') {
  if (/[\u0C00-\u0C7F]/.test(text) || /telugu|andhra|keerthan|kraisthava|yesayya|yesuni|prabhuva|yehova|devuni|sthotram|prema|krupa/i.test(slug)) {
    return 'te';
  }
  if (/[\u0900-\u097F]/.test(text) || /hindi|yeshu|masih|prabhu|aaradhana|stuti|mahima|pyaar|tere|mere|tu-hi|daya|chattan|bhajan|geet/i.test(slug)) {
    return 'hi';
  }
  return 'en';
}

function loadBundledCatalog() {
  try {
    const p = path.join(__dirname, 'assets', 'songs-catalog.json');
    if (fs.existsSync(p)) {
      const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
      if (Array.isArray(parsed?.songs) && parsed.songs.length) return parsed;
    }
  } catch {}
  return null;
}

async function getLyricsIndex(force = false) {
  const now = Date.now();
  const indexCacheFile = path.join(getCacheDir(), 'lyrics-index.json');
  if (!LYRICS_CACHE.songs.length) {
    const disk = readJsonCache(indexCacheFile);
    const bundled = loadBundledCatalog();
    if (bundled && (!disk?.songs?.length || bundled.songs.length >= disk.songs.length)) {
      LYRICS_CACHE.songs = bundled.songs;
      LYRICS_CACHE.ts = bundled.updatedAt ? Date.parse(bundled.updatedAt) || now : now;
    } else if (disk?.songs?.length) {
      LYRICS_CACHE.songs = disk.songs;
      LYRICS_CACHE.ts = disk.ts || 0;
    }
  }
  if (!force && LYRICS_CACHE.songs.length && now - LYRICS_CACHE.ts < LYRICS_TTL_MS) {
    return LYRICS_CACHE.songs;
  }
  const headers = { 'User-Agent': 'ReeluxPresenterDesktop/1.0' };
  let sitemapResp;
  let colResps = [];
  try {
    [sitemapResp, ...colResps] = await Promise.all([
      fetch('https://christianlyricz.com/sitemap.xml', { headers }),
      fetch('https://christianlyricz.com/collection/andhra-kraisthava-keerthanalu/', { headers }).catch(() => null),
      fetch('https://christianlyricz.com/collection/songs-of-zion/', { headers }).catch(() => null),
      fetch('https://christianlyricz.com/collection/hosanna-ministries/', { headers }).catch(() => null),
      fetch('https://christianlyricz.com/collection/joyful-journey/', { headers }).catch(() => null),
      fetch('https://christianlyricz.com/top-telugu-chords/', { headers }).catch(() => null),
    ]);
  } catch (err) {
    if (LYRICS_CACHE.songs.length) return LYRICS_CACHE.songs;
    throw err;
  }
  if (!sitemapResp.ok) {
    if (LYRICS_CACHE.songs.length) return LYRICS_CACHE.songs;
    throw new Error(`Lyrics index HTTP ${sitemapResp.status}`);
  }
  const xml = await sitemapResp.text();

  const map = new Map();
  for (const prev of LYRICS_CACHE.songs) {
    if (prev?.url) map.set(prev.url, prev);
  }
  for (const cr of colResps) {
    if (!cr || !cr.ok) continue;
    try {
      const ch = await cr.text();
      const lr = /href="(\/(?:song|\d{4}\/\d{2}\/\d{2})\/([^"/]+)\/?)"[^>]*>([^<]{2,140})<\/a>/gi;
      let lm;
      while ((lm = lr.exec(ch)) !== null) {
        const rel = lm[1].replace(/\/$/, '') + '/';
        const url = `https://christianlyricz.com${rel}`;
        const slug = lm[2];
        const rawTitle = decodeHtml(lm[3]).replace(/^\d+\.\s*/, '').trim();
        const prev = map.get(url);
        map.set(url, { ...(prev || {}), slug, title: prev?.title || rawTitle || slugToTitle(slug), url, lang: prev?.lang || detectLang(rawTitle, slug) });
      }
    } catch {}
  }

  const smRe = /<loc>(https:\/\/christianlyricz\.com\/(?:song|\d{4}\/\d{2}\/\d{2})\/([^/<]+)\/?)<\/loc>/g;
  let m;
  while ((m = smRe.exec(xml)) !== null) {
    const url = m[1].replace(/\/$/, '') + '/';
    const slug = m[2];
    if (!map.has(url)) {
      const title = slugToTitle(slug);
      map.set(url, { slug, title, url, lang: detectLang(title, slug) });
    }
  }

  const songs = Array.from(map.values());
  if (songs.length) {
    LYRICS_CACHE.songs = songs;
    LYRICS_CACHE.ts = now;
    writeJsonCache(indexCacheFile, { ts: now, songs });
  }
  return LYRICS_CACHE.songs;
}

// Auto-wire Reelux.presenter Live Overlay Browser Source inside Reelux.stream scene collections
function syncBridgeToStreamApp() {
  const scenesDirs = [];
  if (process.platform === 'darwin') {
    scenesDirs.push(path.join(os.homedir(), 'Library', 'Application Support', 'obs-studio', 'basic', 'scenes'));
    scenesDirs.push(path.join(os.homedir(), 'Library', 'Application Support', 'reelux-stream', 'basic', 'scenes'));
  } else if (process.platform === 'win32' && process.env.APPDATA) {
    scenesDirs.push(path.join(process.env.APPDATA, 'obs-studio', 'basic', 'scenes'));
    scenesDirs.push(path.join(process.env.APPDATA, 'reelux-stream', 'basic', 'scenes'));
  } else {
    scenesDirs.push(path.join(os.homedir(), '.config', 'obs-studio', 'basic', 'scenes'));
  }

  let updated = 0;
  const overlayUrl = `http://127.0.0.1:${BRIDGE_PORT}/overlay`;
  const sourceDef = {
    prev_ver: 520093696,
    name: 'Reelux.presenter Live Overlay',
    uuid: 'reelux-presenter-live-overlay-source',
    id: 'browser_source',
    versioned_id: 'browser_source',
    settings: {
      url: overlayUrl,
      width: 1920,
      height: 1080,
      fps: 30,
      shutdown: false,
      restart_when_active: false,
      css: 'body { background-color: rgba(0, 0, 0, 0); margin: 0px auto; overflow: hidden; }',
    },
    mixers: 0,
    sync: 0,
    flags: 0,
    volume: 1.0,
    balance: 0.5,
    enabled: true,
    muted: false,
  };

  for (const dir of scenesDirs) {
    if (!fs.existsSync(dir)) continue;
    for (const file of fs.readdirSync(dir)) {
      if (!file.endsWith('.json')) continue;
      const fullPath = path.join(dir, file);
      try {
        const raw = fs.readFileSync(fullPath, 'utf8');
        const json = JSON.parse(raw);
        if (!Array.isArray(json.sources)) continue;
        const already = json.sources.some(
          (s) => s?.name === 'Reelux.presenter Live Overlay' || s?.settings?.url === overlayUrl
        );
        if (!already) {
          json.sources.push(sourceDef);
          // Attach to the first scene item list if present
          const firstScene = json.sources.find((s) => s?.id === 'scene' && Array.isArray(s?.settings?.items));
          if (firstScene) {
            firstScene.settings.items.unshift({
              name: 'Reelux.presenter Live Overlay',
              source_uuid: 'reelux-presenter-live-overlay-source',
              visible: true,
              locked: false,
              rot: 0.0,
              pos: { x: 0.0, y: 0.0 },
              scale: { x: 1.0, y: 1.0 },
              crop_left: 0,
              crop_top: 0,
              crop_right: 0,
              crop_bottom: 0,
              align: 5,
              bounds_type: 0,
              bounds_align: 0,
              bounds: { x: 0.0, y: 0.0 },
              blend_method: 'default',
              blend_type: 'normal',
            });
          }
          fs.writeFileSync(fullPath, JSON.stringify(json, null, 2));
          updated++;
        }
      } catch {}
    }
  }
  return { ok: true, overlayUrl, updated, updatedScenes: updated };
}

function broadcastLiveState(payload) {
  liveState = payload;
  const msg = `data: ${JSON.stringify(liveState)}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(msg);
    } catch {
      sseClients.delete(res);
    }
  }
  if (audienceWin && !audienceWin.isDestroyed()) {
    audienceWin.webContents.send('live:state', liveState);
  }
  if (stageWin && !stageWin.isDestroyed()) {
    stageWin.webContents.send('live:state', liveState);
  }
  const code = getCloudRemoteCode();
  const slim = {
    cueTitle: liveState.cueTitle,
    slideIdx: liveState.slideIdx,
    slides: (liveState.slides || []).slice(0, 60).map((s) => ({ label: s.label, text: s.text })),
    slide: liveState.slide ? { label: liveState.slide.label, text: liveState.slide.text } : null,
    nextSlide: liveState.nextSlide ? { label: liveState.nextSlide.label, text: liveState.nextSlide.text } : null,
    black: Boolean(liveState.black),
    clearText: Boolean(liveState.clearText),
  };
  fetch(`${CLOUD_RELAY_BASE}/state?code=${encodeURIComponent(code)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(slim),
  }).catch(() => {});
}

function startBridgeServer() {
  const overlayPage = (mode) => `<!doctype html><html><head><meta charset="utf-8"/><title>Reelux.presenter ${mode}</title>
  <link href="https://fonts.googleapis.com/css2?family=Space+Mono:wght@700&family=Tektur:wght@700;800&display=swap" rel="stylesheet"/>
  <style>
    *{box-sizing:border-box}html,body{margin:0;width:100vw;height:100vh;overflow:hidden;font-family:system-ui,-apple-system,sans-serif;color:#fff;background:${mode === 'overlay' ? 'transparent' : '#0b0b0f'}}
    #bgLayer{position:fixed;inset:0;z-index:0;overflow:hidden}
    #bgLayer img,#bgLayer video{width:100%;height:100%;object-fit:cover;display:block}
    #bgDim{position:fixed;inset:0;z-index:1;pointer-events:none;background:rgba(10,10,16,0.35)}
    #wrap{position:relative;z-index:2;width:100%;height:100%;display:flex;align-items:center;justify-content:center;text-align:center;padding:4vw;transition:opacity .2s}
    #wrap.lt{align-items:flex-end;padding:0 5vw 4vh}
    #box{max-width:88vw}
    #wrap.lt #box{width:100%;padding:22px 30px;border-radius:16px;background:rgba(19,19,25,.9);border-left:6px solid #8b5cf6;text-align:left;box-shadow:0 16px 40px rgba(0,0,0,.55)}
    .txt{font-family:'Tektur',system-ui,sans-serif;font-size:${mode === 'overlay' ? 'clamp(28px,3.6vw,54px)' : 'clamp(34px,4.8vw,68px)'};font-weight:800;line-height:1.25;white-space:pre-line;text-shadow:0 4px 18px rgba(0,0,0,.85)}
    .ref{margin-top:8px;font-family:'Space Mono',monospace;font-size:clamp(14px,1.4vw,20px);color:#a7f3d0}
    .alert{position:fixed;top:24px;left:24px;right:24px;z-index:5;padding:12px 20px;border-radius:12px;background:rgba(124,58,237,.95);font-family:'Space Mono',monospace;font-weight:700;font-size:20px;text-align:center}
    .chords{color:#fde68a;font-family:'Space Mono',monospace;font-size:24px;margin-bottom:16px}
    .next{position:fixed;bottom:24px;left:32px;right:32px;color:#94a3b8;font-family:'Space Mono',monospace;font-size:18px;border-top:1px solid #2d2d3d;padding-top:12px}
  </style></head><body>
  <div id="bgLayer"></div><div id="bgDim"></div>
  <div id="wrap"><div id="box"></div></div>
  <script>
    const mode = ${JSON.stringify(mode)};
    let lastMediaKey = '';
    function paint(s){
      const w=document.getElementById('wrap'), b=document.getElementById('box'), bg=document.getElementById('bgLayer'), dim=document.getElementById('bgDim');
      if(!s || s.black){ w.className=''; b.innerHTML=''; bg.innerHTML=''; lastMediaKey=''; if(mode!=='overlay') document.body.style.background='#000'; return; }
      if(mode !== 'overlay'){
        const mKey = (s.mediaUrl||'')+'|'+(s.mediaKind||'')+'|'+(s.bg||'');
        if(mKey !== lastMediaKey){
          lastMediaKey = mKey;
          if(s.mediaUrl && s.mediaKind === 'VIDEO') bg.innerHTML = '<video src="'+s.mediaUrl+'" autoplay muted loop playsinline></video>';
          else if(s.mediaUrl) bg.innerHTML = '<img src="'+s.mediaUrl+'" alt=""/>';
          else if(s.bg === 'bg-ocean') bg.innerHTML = '<div style="width:100%;height:100%;background:radial-gradient(circle at 30% 20%,#1d4ed8,#081326 80%)"></div>';
          else if(s.bg === 'bg-amber') bg.innerHTML = '<div style="width:100%;height:100%;background:radial-gradient(circle at 25% 20%,#9a3412,#1b1116 80%)"></div>';
          else if(s.bg === 'bg-dotgrid') bg.innerHTML = '<div style="width:100%;height:100%;background:#131317;background-image:radial-gradient(rgba(167,139,250,.35) 1.5px,transparent 1.5px);background-size:22px 22px"></div>';
          else if(s.bg === 'bg-violet') bg.innerHTML = '<div style="width:100%;height:100%;background:radial-gradient(circle at 25% 20%,#4c1d95,#12101c 75%)"></div>';
          else bg.innerHTML = '';
        }
        dim.style.background = s.mediaUrl ? 'rgba(10,10,16,'+(s.mediaDim ?? 0.35)+')' : 'transparent';
      } else { bg.innerHTML=''; dim.style.background='transparent'; }
      const useLt = mode==='overlay' && s.lowerThird;
      w.className = useLt ? 'lt' : '';
      let h = '';
      if(s.showAlert && s.alertText) h += '<div class="alert">'+s.alertText.replace(/[<>]/g,'')+'</div>';
      if(mode==='stage'){
        if(s.slide?.chords) h += '<div class="chords">CHORDS: '+s.slide.chords+'</div>';
      }
      if(!s.clearText && s.slide){
        h += '<div class="txt" style="'+(s.fontFamily ? 'font-family:'+s.fontFamily+';' : '')+'">'+(s.slide.text||'').replace(/[<>]/g,'')+'</div>';
        if(s.slide.ref) h += '<div class="ref">'+(s.slide.ref||'').replace(/[<>]/g,'')+'</div>';
      }
      if(mode==='stage' && s.nextSlide){
        h += '<div class="next">NEXT: '+(s.nextSlide.text||'').replace(/[<>]/g,'').replace(/\\n/g,' / ')+'</div>';
      }
      b.innerHTML = h;
    }
    const es = new EventSource('/events');
    es.onmessage = (e) => { try { paint(JSON.parse(e.data)); } catch {} };
  </script></body></html>`;

  const remotePage = `<!doctype html><html><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1"/><title>Reelux.presenter — Wi-Fi Phone Remote</title>
  <style>
    *{box-sizing:border-box}body{margin:0;min-height:100vh;background:#131317;background-image:radial-gradient(#2d2d3d 1.2px,transparent 1.2px);background-size:22px 22px;color:#fff;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;padding:14px;display:flex;flex-direction:column;gap:12px}
    .hd{display:flex;align-items:center;justify-content:space-between;background:#1b1b21;border:1.5px solid #2f2f3f;border-radius:12px;padding:10px 14px}
    .brand{display:flex;align-items:center;gap:8px;font-weight:800;font-size:14px}.dot{width:8px;height:8px;border-radius:50%;background:#10b981;box-shadow:0 0 8px #10b981}
    .cur{background:#1b1b21;border:1.5px solid #353549;border-radius:14px;padding:14px;text-align:center}
    .cur-txt{font-size:18px;font-weight:800;line-height:1.35;white-space:pre-line}
    .cur-ref{font-size:11px;color:#6ee7b7;margin-top:6px}
    .nxt{margin-top:10px;padding-top:8px;border-top:1px dashed #2f2f3f;font-size:12px;color:#9898b4}
    .grid{display:grid;grid-template-columns:1fr 1fr;gap:10px}
    button{padding:16px 12px;border-radius:12px;border:1.5px solid #37374b;border-bottom:4px solid #09090d;background:#23232e;color:#fff;font-size:15px;font-weight:800;cursor:pointer;touch-action:manipulation}
    button:active{transform:translateY(2px);border-bottom-width:2px}
    .pri{background:#8b5cf6;border-color:#c4b5fd;border-bottom-color:#5b21b6}
    .em{background:#10b981;border-color:#6ee7b7;border-bottom-color:#065f46;color:#03150d}
    .rose{background:#e11d48;border-color:#fda4af;border-bottom-color:#881337}
    .slides{display:flex;flex-direction:column;gap:8px}
    .sl{padding:12px;border-radius:10px;text-align:left;font-size:13px;font-weight:600;background:#191922;border:1.5px solid #2e2e3e}
    .sl.active{border-color:#10b981;background:#14241e}
  </style></head><body>
  <div class="hd"><div class="brand"><span class="dot"></span>REELUX.PRESENTER</div><span id="cueT" style="font-size:11px;color:#c4b5fd;font-weight:700;">Wi-Fi Remote</span></div>
  <div class="cur"><div class="cur-txt" id="curTxt">Connected</div><div class="cur-ref" id="curRef"></div><div class="nxt" id="nxtTxt"></div></div>
  <div class="grid">
    <button onclick="send({action:'prev'})">← Prev</button>
    <button class="em" onclick="send({action:'next'})">Next →</button>
    <button onclick="send({action:'clear'})">Clear Text</button>
    <button class="rose" onclick="send({action:'black'})">Black Screen</button>
    <button class="pri" onclick="send({action:'prevCue'})">← Cue</button>
    <button class="pri" onclick="send({action:'nextCue'})">Cue →</button>
  </div>
  <div class="slides" id="slideList"></div>
  <script>
    function send(cmd){
      fetch('/api/remote',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(cmd)}).catch(()=>{});
    }
    function paint(s){
      if(!s) return;
      document.getElementById('cueT').textContent = s.cueTitle || 'Wi-Fi Remote';
      document.getElementById('curTxt').textContent = s.black ? '(Black Screen)' : s.clearText ? '(Text Cleared)' : (s.slide?.text || '');
      document.getElementById('curRef').textContent = s.slide?.ref || '';
      document.getElementById('nxtTxt').textContent = s.nextSlide ? 'Next: ' + (s.nextSlide.text||'').replace(/\\n/g,' / ') : '';
      const list = document.getElementById('slideList');
      if(Array.isArray(s.slides)){
        list.innerHTML = s.slides.map((sl, i) =>
          '<button class="sl '+(i===s.slideIdx?'active':'')+'" onclick="send({action:\\'goto\\',index:'+i+'})">['+(sl.label||('S'+(i+1)))+'] '+(sl.text||'').replace(/[<>]/g,'').replace(/\\n/g,' / ')+'</button>'
        ).join('');
      }
    }
    const es = new EventSource('/events');
    es.onmessage = (e) => { try { paint(JSON.parse(e.data)); } catch {} };
  </script></body></html>`;

  const server = http.createServer((req, res) => {
    const u = req.url.split('?')[0];
    if (req.method === 'POST' && u === '/api/remote') {
      let body = '';
      req.on('data', (c) => { body += c; if (body.length > 8192) req.destroy(); });
      req.on('end', () => {
        try {
          const cmd = JSON.parse(body || '{}');
          if (mainWin && !mainWin.isDestroyed()) {
            mainWin.webContents.send('remote:cmd', cmd);
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end('{"ok":true}');
        } catch {
          res.writeHead(400);
          res.end('{"error":"bad json"}');
        }
      });
      return;
    }
    if (u === '/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
        'Access-Control-Allow-Origin': '*',
      });
      res.write(`data: ${JSON.stringify(liveState)}\n\n`);
      sseClients.add(res);
      req.on('close', () => sseClients.delete(res));
      return;
    }
    if (u === '/remote') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(remotePage);
      return;
    }
    if (u === '/stage') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(overlayPage('stage'));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(overlayPage('overlay'));
  });
  server.listen(BRIDGE_PORT, '0.0.0.0', () => {
    const ips = getLanIps();
    console.log(`Reelux.presenter bridge: http://127.0.0.1:${BRIDGE_PORT}/overlay | Wi-Fi Remote: http://${ips[0] || '127.0.0.1'}:${BRIDGE_PORT}/remote`);
  });
}

function createMainWindow() {
  mainWin = new BrowserWindow({
    width: 1460,
    height: 900,
    minWidth: 1120,
    minHeight: 720,
    title: 'Reelux.presenter',
    backgroundColor: '#131317',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  mainWin.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  mainWin.on('closed', () => {
    if (audienceWin && !audienceWin.isDestroyed()) audienceWin.close();
    if (stageWin && !stageWin.isDestroyed()) stageWin.close();
    app.quit();
  });
}

function openExternalWindow(kind) {
  const displays = screen.getAllDisplays();
  const primary = screen.getPrimaryDisplay();
  const external = displays.filter((d) => d.id !== primary.id);
  const targetDisplay = kind === 'stage' ? external[1] || external[0] || primary : external[0] || primary;
  const isFull = external.length > 0;
  const win = new BrowserWindow({
    x: isFull ? targetDisplay.bounds.x : undefined,
    y: isFull ? targetDisplay.bounds.y : undefined,
    width: isFull ? targetDisplay.bounds.width : 1024,
    height: isFull ? targetDisplay.bounds.height : 576,
    fullscreen: isFull,
    frame: !isFull,
    backgroundColor: '#000000',
    title: kind === 'stage' ? 'Reelux.presenter — Stage Monitor' : 'Reelux.presenter — Audience Screen',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.loadURL(`http://127.0.0.1:${BRIDGE_PORT}/${kind === 'stage' ? 'stage' : 'overlay-full'}`);
  return win;
}

app.whenReady().then(() => {
  startBridgeServer();
  syncBridgeToStreamApp();
  createMainWindow();
  // Auto-sync song catalog on background timer every 15 min
  setInterval(() => getLyricsIndex(true).catch(() => {}), LYRICS_TTL_MS);
  // Poll Anywhere Cloud Phone Remote commands (works on 4G/5G & any Wi-Fi)
  let lastCmdTs = Date.now();
  const seenCmds = new Set();
  const code = getCloudRemoteCode();
  setInterval(async () => {
    try {
      const r = await fetch(`${CLOUD_RELAY_BASE}/cmds?code=${encodeURIComponent(code)}&after=${lastCmdTs}`);
      if (!r.ok) return;
      const d = await r.json();
      for (const cmd of d?.cmds || []) {
        if (seenCmds.has(cmd.id)) continue;
        seenCmds.add(cmd.id);
        if (seenCmds.size > 200) seenCmds.clear();
        if (cmd.ts && cmd.ts > lastCmdTs) lastCmdTs = cmd.ts;
        if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send('remote:cmd', cmd);
      }
    } catch {}
  }, 1100);
});

ipcMain.handle('lyrics:search', async (_, { q = '', lang = 'all', offset = 0, limit = 500, refresh = false }) => {
  const songs = await getLyricsIndex(Boolean(refresh));
  const tokens = String(q).trim().toLowerCase().split(/\s+/).filter(Boolean);
  const langF = String(lang || 'all').toLowerCase();
  const matched = songs.filter((s) => {
    if (langF !== 'all' && s.lang !== langF) return false;
    if (!tokens.length) return true;
    const hay = `${s.title} ${s.alt || ''} ${s.slug}`.toLowerCase();
    return tokens.every((t) => hay.includes(t));
  });
  return {
    total: songs.length,
    matched: matched.length,
    hasMore: offset + limit < matched.length,
    results: matched.slice(offset, offset + limit),
  };
});

ipcMain.handle('lyrics:song', async (_, { url, linesPerSlide = 4 }) => {
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' || parsed.hostname !== 'christianlyricz.com') {
    throw new Error('Only christianlyricz.com song URLs allowed');
  }
  const perSlide = Math.max(1, Math.min(8, Number(linesPerSlide) || 4));
  const resp = await fetch(parsed.toString(), { headers: { 'User-Agent': 'ReeluxPresenterDesktop/1.0' } });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  const html = await resp.text();
  const titleM = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  const title = titleM ? decodeHtml(titleM[1].replace(/<[^>]+>/g, '').trim()) : slugToTitle(parsed.pathname);
  const secM = html.match(/<section[^>]*>([\s\S]*?)<\/section>/i);
  const scope = secM ? secM[1] : html;
  const pRe = /<p[^>]*>([\s\S]*?)<\/p>/gi;
  const slides = [];
  let pm;
  while ((pm = pRe.exec(scope)) !== null) {
    const clean = decodeHtml(pm[1].replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '')).trim();
    const sLines = clean.split('\n').map((ln) => ln.trim()).filter(Boolean);
    if (!sLines.length) continue;
    if (perSlide >= 4 && sLines.length <= 6) {
      slides.push({ label: `S${slides.length + 1}`, text: sLines.join('\n'), ref: title, chords: '' });
    } else {
      for (let i = 0; i < sLines.length; i += perSlide) {
        slides.push({ label: `S${slides.length + 1}`, text: sLines.slice(i, i + perSlide).join('\n'), ref: title, chords: '' });
      }
    }
  }
  return { title, slides, liveFetched: true };
});

ipcMain.handle('bible:chapter', async (_, { translation = 'tel_irv', book = 'JHN', chapter = 3 }) => {
  const safeKey = `${translation}_${book}_${chapter}.json`;
  const cacheFile = path.join(getCacheDir('bible'), safeKey);
  try {
    const resp = await fetch(`https://bible.helloao.org/api/${translation}/${book}/${chapter}.json`);
    if (!resp.ok) throw new Error(`Bible HTTP ${resp.status}`);
    const data = await resp.json();
    const verses = [];
    for (const item of data?.chapter?.content || []) {
      if (item?.type === 'verse' && Array.isArray(item.content)) {
        const text = item.content.map((p) => (typeof p === 'string' ? p : p?.noteId ? '' : p?.text || '')).join(' ').replace(/\s+/g, ' ').trim();
        if (text) verses.push({ number: item.number, text });
      }
    }
    const result = {
      bookName: data?.book?.commonName || data?.book?.name || book,
      translationName: data?.translation?.englishName || translation,
      chapter,
      verses,
    };
    if (verses.length) writeJsonCache(cacheFile, result);
    return result;
  } catch (err) {
    const offline = readJsonCache(cacheFile);
    if (offline) return { ...offline, fromOfflineCache: true };
    throw err;
  }
});

ipcMain.on('live:publish', (_, payload) => broadcastLiveState(payload));
ipcMain.handle('stream:autoSync', () => syncBridgeToStreamApp());
ipcMain.handle('app:status', () => {
  const ips = getLanIps();
  const displays = screen.getAllDisplays();
  const remoteCode = getCloudRemoteCode();
  return {
    displays: displays.length,
    displayList: displays.map((d, idx) => ({
      id: d.id,
      label: d.label || `Display ${idx + 1}`,
      width: d.bounds?.width || 1920,
      height: d.bounds?.height || 1080,
      primary: idx === 0,
    })),
    remoteCode,
    cloudRemoteUrl: `https://reelux-gallery.vercel.app/presenter-remote.html?code=${remoteCode}`,
    bridgeUrl: `http://127.0.0.1:${BRIDGE_PORT}/overlay`,
    stageUrl: `http://${ips[0] || '127.0.0.1'}:${BRIDGE_PORT}/stage`,
    remoteUrl: `http://${ips[0] || '127.0.0.1'}:${BRIDGE_PORT}/remote`,
    lanIps: ips,
  };
});
ipcMain.handle('display:toggleAudience', () => {
  if (audienceWin && !audienceWin.isDestroyed()) { audienceWin.close(); audienceWin = null; return false; }
  audienceWin = openExternalWindow('audience');
  audienceWin.on('closed', () => { audienceWin = null; });
  return true;
});
ipcMain.handle('display:toggleStage', () => {
  if (stageWin && !stageWin.isDestroyed()) { stageWin.close(); stageWin = null; return false; }
  stageWin = openExternalWindow('stage');
  stageWin.on('closed', () => { stageWin = null; });
  return true;
});
