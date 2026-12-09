/**
 * 用 Chromium 把 build/icon.svg 栅格化成 1024 PNG。
 * 为什么不用 ImageMagick：magick 内置的 SVG 代理不支持 linearGradient，
 * 会把渐变渲染成灰度/纯色，必须借 Chromium 的渲染管线。
 */
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const svg = fs.readFileSync(path.join(__dirname, 'icon.svg'), 'utf8');
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
    html,body{margin:0;padding:0;background:transparent}
    svg{display:block;width:1024px;height:1024px}
  </style></head><body>${svg}</body></html>`;

  const win = new BrowserWindow({
    width: 1024, height: 1024, show: false, transparent: true,
    frame: false, useContentSize: true,
    webPreferences: { offscreen: true, backgroundThrottling: false },
  });
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
  await new Promise((r) => setTimeout(r, 600));
  const img = await win.webContents.capturePage({ x: 0, y: 0, width: 1024, height: 1024 });
  fs.writeFileSync(path.join(__dirname, 'icon.png'), img.toPNG());
  console.log('ICON_OK', img.getSize());
  app.quit();
});
