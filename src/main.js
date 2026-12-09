'use strict';

const { app, BrowserWindow, ipcMain, dialog, shell, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const parser = require('./parser');

let mainWindow;
const SETTINGS_FILE = () => path.join(app.getPath('userData'), 'settings.json');

// 应用名同时决定菜单文案与 userData 目录，集中一处
const APP_NAME = '抖X助手';
app.setName(APP_NAME);

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1180,
    height: 820,
    minWidth: 880,
    minHeight: 620,
    title: APP_NAME,
    backgroundColor: '#f5f5f7',
    show: false,
    // macOS：隐藏系统标题栏、保留原生红绿灯按钮，并精确指定其位置
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    ...(process.platform === 'darwin' ? { trafficLightPosition: { x: 18, y: 21 } } : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  // 自定义窗口图标
  const iconPath = path.join(__dirname, '..', 'build', 'icon.png');
  if (fs.existsSync(iconPath)) mainWindow.setIcon(iconPath);

  mainWindow.loadFile(path.join(__dirname, 'index.html'));
  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
    mainWindow.focus();
    // 开发期截图工具，位于 scripts/，不参与打包；仅在设置 MEDIASAVER_SHOT 时生效
    if (process.env.MEDIASAVER_SHOT) {
      try {
        require(path.join(__dirname, '..', 'scripts', 'dev-shot.js')).maybeCapture(mainWindow, app);
      } catch (e) {
        console.error('dev-shot unavailable:', e.message);
      }
    }
  });

  mainWindow.on('closed', () => { mainWindow = null; });
}

// ---------- 原生菜单栏 ----------
// HIG cross-platform.md › Desktop：每个命令都能从菜单到达，尊重标准快捷键。
function sendMenuAction(action) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('menu-action', action);
  }
}

function buildMenu() {
  const isMac = process.platform === 'darwin';
  const appName = APP_NAME;
  const template = [
    ...(isMac ? [{
      label: appName,
      submenu: [
        { role: 'about', label: `关于${appName}` },
        { type: 'separator' },
        { role: 'services', label: '服务' },
        { type: 'separator' },
        { role: 'hide', label: `隐藏${appName}` },
        { role: 'hideOthers', label: '隐藏其他' },
        { role: 'unhide', label: '显示全部' },
        { type: 'separator' },
        { role: 'quit', label: `退出${appName}` },
      ],
    }] : []),
    {
      label: '文件',
      submenu: [
        { label: '选择保存目录…', accelerator: 'CmdOrCtrl+O', click: () => sendMenuAction('chooseDirectory') },
        { label: '开始解析', accelerator: 'CmdOrCtrl+Return', click: () => sendMenuAction('parse') },
        { type: 'separator' },
        ...(isMac ? [] : [{ role: 'quit', label: '退出' }]),
      ],
    },
    {
      label: '编辑',
      submenu: [
        { role: 'undo', label: '撤销' },
        { role: 'redo', label: '重做' },
        { type: 'separator' },
        { role: 'cut', label: '剪切' },
        { role: 'copy', label: '复制' },
        { role: 'paste', label: '粘贴' },
        { role: 'selectAll', label: '全选' },
      ],
    },
    {
      label: '视图',
      submenu: [
        { label: '切换深浅色', accelerator: 'CmdOrCtrl+Shift+T', click: () => sendMenuAction('toggleTheme') },
        { type: 'separator' },
        { role: 'resetZoom', label: '实际大小' },
        { role: 'zoomIn', label: '放大' },
        { role: 'zoomOut', label: '缩小' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: '全屏' },
      ],
    },
    {
      label: '设置',
      submenu: [
        { label: '接口设置…', accelerator: 'CmdOrCtrl+,', click: () => sendMenuAction('openSettings') },
      ],
    },
    ...(isMac ? [{
      label: '窗口',
      submenu: [
        { role: 'minimize', label: '最小化' },
        { role: 'zoom', label: '缩放' },
        { type: 'separator' },
        { role: 'front', label: '置于最前' },
      ],
    }] : []),
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

app.whenReady().then(() => {
  buildMenu();
  createWindow();

  const gotLock = app.requestSingleInstanceLock();
  if (!gotLock) app.quit();
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});

// ---------- 设置持久化 ----------
ipcMain.handle('load-settings', async () => {
  try {
    const file = SETTINGS_FILE();
    if (fs.existsSync(file)) {
      return { ...parser.DEFAULT_CONFIG, ...JSON.parse(fs.readFileSync(file, 'utf8')) };
    }
  } catch (e) { /* ignore */ }
  return { ...parser.DEFAULT_CONFIG };
});

ipcMain.handle('save-settings', async (_evt, settings) => {
  try {
    fs.mkdirSync(path.dirname(SETTINGS_FILE()), { recursive: true });
    fs.writeFileSync(SETTINGS_FILE(), JSON.stringify(settings, null, 2), 'utf8');
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

// ---------- 解析 ----------
ipcMain.handle('detect-links', async (_evt, text) => parser.detectLinks(text));

ipcMain.handle('parse-link', async (evt, { link, settings, jobId }) => {
  const onStage = (stage, detail) => {
    if (evt.sender.isDestroyed()) return;
    evt.sender.send('parse-stage', { jobId, stage, detail });
  };
  try {
    // 重试已经下沉到 parser 的 http 层：那里才是「换一条连接」能做到的地方，
    // 在外层重跑整个 parseLink 只会把请求数翻倍、把等待时间拉长。
    return { ok: true, data: await parser.parseLink(link, settings || {}, onStage) };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

// ---------- 缩略图代理 ----------
// 抖音 / X 的图片 CDN 会校验 Referer，渲染进程里 <img src> 直连大概率 403。
// 这里在主页带正确的 Referer + UA 抓回图片，转成 data URL 交给界面。
const thumbCache = new Map();
const THUMB_CACHE_MAX = 240;
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36';

function refererFor(url) {
  if (/douyin|zjcdn|byteimg|snssdk|ixigua|douyinpic/i.test(url)) return 'https://www.douyin.com/';
  if (/twimg\.com/i.test(url)) return 'https://x.com/';
  return '';
}

ipcMain.handle('fetch-thumb', async (_evt, url) => {
  if (!url || !/^https?:\/\//i.test(url)) return { ok: false, error: '无效地址' };
  const hit = thumbCache.get(url);
  if (hit) return { ok: true, dataUrl: hit };

  const headers = { 'User-Agent': UA, Accept: 'image/avif,image/webp,image/png,image/*,*/*;q=0.8' };
  const ref = refererFor(url);
  if (ref) headers.Referer = ref;

  // 图片走同样的「不复用旧连接 + 失败重试」策略：抓一张封面被 RST 就重来一次，
  // 比让整排卡片空着划算得多。
  let lastErr = '未知错误';
  for (let attempt = 0; attempt < 2; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    try {
      const resp = await fetch(url, {
        headers: { ...headers, Connection: 'close' },
        signal: controller.signal,
        redirect: 'follow',
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const buf = Buffer.from(await resp.arrayBuffer());
      if (!buf.length) throw new Error('空响应');
      if (buf.length > 12 * 1024 * 1024) throw new Error('图片过大');
      const mime = (resp.headers.get('content-type') || 'image/jpeg').split(';')[0];
      const dataUrl = `data:${mime};base64,${buf.toString('base64')}`;
      if (thumbCache.size >= THUMB_CACHE_MAX) thumbCache.clear();
      thumbCache.set(url, dataUrl);
      return { ok: true, dataUrl };
    } catch (e) {
      lastErr = e.message;
      if (attempt === 0) await new Promise((r) => setTimeout(r, 500));
    } finally {
      clearTimeout(timer);
    }
  }
  return { ok: false, error: lastErr };
});

// ---------- 选择保存目录 ----------
ipcMain.handle('choose-directory', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openDirectory', 'createDirectory'],
    title: '选择保存位置',
  });
  if (result.canceled || !result.filePaths.length) return { canceled: true };
  return { canceled: false, path: result.filePaths[0] };
});

ipcMain.handle('default-download-dir', async () => app.getPath('downloads'));

ipcMain.handle('open-path', async (_evt, p) => {
  try { await shell.openPath(p); return { ok: true }; }
  catch (e) { return { ok: false, error: e.message }; }
});

// 只放行 https 外链
ipcMain.handle('open-external', async (_evt, url) => {
  try {
    const u = new URL(String(url));
    if (u.protocol !== 'https:') return { ok: false, error: '仅支持 https 链接' };
    await shell.openExternal(u.toString());
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

// ---------- 下载媒体 ----------
function sanitize(name) {
  return String(name).replace(/[\\/:*?"<>|]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 60);
}

function extensionFromUrl(url, kind) {
  try {
    const u = new URL(url);
    const ext = path.extname(u.pathname).toLowerCase();
    if (ext && ext.length <= 6) return ext;
  } catch (e) { /* ignore */ }
  if (/mime_type=video_mp4/i.test(url) || kind === 'video') return '.mp4';
  return kind === 'video' ? '.mp4' : '.jpg';
}

/**
 * 下载单条媒体，返回 {ok, file, size}
 */
async function downloadOne(item, dir, index, prefix, settings) {
  const headers = {
    'User-Agent': settings.douyinUserAgentOverride ||
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36',
    // 大文件一次一个连接，用完就关，避免拿到被代理掐掉的旧 socket
    Connection: 'close',
  };
  // 抖音部分 CDN 需要 Referer
  if (/douyin|ixigua|byteimg|snssdk/i.test(item.url)) {
    headers.Referer = 'https://www.douyin.com/';
  }

  let lastErr = '未知错误';
  for (let attempt = 0; attempt < 2; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), (settings.requestTimeoutMs || 30000) * 3);
    try {
      const resp = await fetch(item.url, { headers, signal: controller.signal, redirect: 'follow' });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const buf = Buffer.from(await resp.arrayBuffer());
      if (!buf.length) throw new Error('空响应');
      const ext = extensionFromUrl(item.url, item.kind);
      const fname = `${sanitize(prefix || 'media')}_${String(index + 1).padStart(2, '0')}${ext}`;
      const file = path.join(dir, fname);
      fs.writeFileSync(file, buf);
      return { ok: true, file, size: buf.length, name: fname };
    } catch (e) {
      lastErr = e.message;
      // 连接被重置就整条重下一次；最后一次失败直接返回，不拖时间
      if (attempt === 0) await new Promise((r) => setTimeout(r, 700));
    } finally {
      clearTimeout(timer);
    }
  }
  return { ok: false, error: lastErr, name: `item_${index + 1}` };
}

ipcMain.handle('download-media', async (_evt, { items, dir, prefix, settings }) => {
  const results = [];
  for (let i = 0; i < items.length; i++) {
    const r = await downloadOne(items[i], dir, i, prefix, settings || {});
    results.push(r);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('download-progress', { current: i + 1, total: items.length, result: r });
    }
  }
  return { ok: true, results };
});
