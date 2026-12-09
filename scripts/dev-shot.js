/**
 * 开发期界面截图工具（不参与打包，package.json 的 files 只包含 src/ 与 package.json）。
 *
 * 用途：在没有人工点击的情况下，把某个界面状态渲染出来并截图，
 *      用于逐屏核对排版、对比度与对齐——review 时肉眼看不到的问题，截图能看到。
 *
 * 用法：
 *   MEDIASAVER_SHOT=/tmp/a.png MEDIASAVER_SHOT_MODE=hero \
 *     ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron .
 *
 * 注意：运行前需 unset ELECTRON_RUN_AS_NODE，否则 Electron 会退化成 node 启动，报 app 未定义。
 *
 * modes: hero | filled | dark | ctx | gallery | about | settings | shortcuts | alert | narrow
 *        parsing | done | saving  —— hero 实时面板的三种状态
 *
 * 说明：本文件只使用占位链接（v.douyin.com/EXAMPLE、x.com/sample/status/…）
 *      与 picsum.photos 占位图，不含任何真实账号或真实分享链接。
 */

const fs = require('fs');

const FILL = `(() => {
  state.results = [
    { link:{platform:'douyin',url:'https://v.douyin.com/EXAMPLE/'}, loading:false, data:{platform:'douyin',isGallery:false,hasLiveVideo:false,text:'示例图集文案',items:[{kind:'video',url:'https://picsum.photos/seed/a/400',thumb:'https://picsum.photos/seed/a/400'},{kind:'video',url:'https://picsum.photos/seed/b/400',thumb:'https://picsum.photos/seed/b/400'}]}},
    { link:{platform:'x',url:'https://x.com/sample/status/1000000000000000001'}, loading:false, data:{platform:'x',author:'sample',text:'示例推文文案',items:[{kind:'image',url:'https://picsum.photos/seed/c/400',thumb:'https://picsum.photos/seed/c/400'},{kind:'image',url:'https://picsum.photos/seed/d/400',thumb:'https://picsum.photos/seed/d/400'}]}}
  ];
  state.selected = new Set(['0:0','1:0','1:1']);
  document.getElementById('emptyState').hidden = true;
  renderResults(); updateSelection(); renderGallery();
  document.getElementById('resultSummary').textContent = '2 条链接 · 4 项媒体';
  document.querySelector('.scroll-area').scrollTop = document.getElementById('results').offsetTop - 80;
})()`;

const DEMO_LINKS = `[
  {platform:'douyin', url:'https://v.douyin.com/EXAMPLE/'},
  {platform:'x', url:'https://x.com/sample/status/1000000000000000001'}
]`;

// hero 实时面板的三种状态。用真实的 live* 函数驱动，保证截图与运行时一致。
const LIVE = {
  hero: `(() => {
    state.results = [];
    state.selected.clear();
    document.getElementById('emptyState').hidden = false;
    renderResults(); updateSelection(); renderGallery();
    liveReset();
    document.querySelector('.scroll-area').scrollTop = 0;
  })()`,
  parsing: `(() => {
    const links = ${DEMO_LINKS};
    state.results = links.map((l) => ({ link: l, loading: true }));
    document.getElementById('emptyState').hidden = true;
    renderResults();
    liveBuild(links);
    liveStage('0', 'request', '请求解析接口');
    setTimeout(() => {
      liveRowDone(0, true, { count: 3, secs: '2.4' });
      liveStage('1', 'request', '请求推文数据');
    }, 1200);
  })()`,
  done: `(() => {
    const links = ${DEMO_LINKS};
    const FILLX = ${FILL};
    FILLX;
    liveBuild(links);
    liveRowDone(0, true, { count: 3, secs: '2.4' });
    liveRowDone(1, true, { count: 2, secs: '1.1' });
    liveEnd({ title: '解析完成', count: '5 项媒体' });
    document.querySelector('.scroll-area').scrollTop = 0;
  })()`,
  saving: `(() => {
    const FILLX = ${FILL};
    FILLX;
    const links = ${DEMO_LINKS};
    liveBuild(links);
    liveRowDone(0, true, { count: 3, secs: '2.4' });
    liveRowDone(1, true, { count: 2, secs: '1.1' });
    liveEnd({ title: '解析完成', count: '5 项媒体' });
    liveSaveBegin(3);
    liveSaveProgress(2, 3);
    document.querySelector('.scroll-area').scrollTop = 0;
  })()`,
};

const EXTRA = {
  dark: "document.documentElement.dataset.theme='dark';",
  hero: "document.querySelector('.scroll-area').scrollTop = 0;",
  gallery: "switchView('gallery'); document.querySelector('.scroll-area').scrollTop = 0;",
  about: "switchView('about'); document.querySelector('.scroll-area').scrollTop = 0;",
  settings: "openSheet(document.getElementById('settingsOverlay'), document.getElementById('settingsBtn'));",
  shortcuts: "switchView('about'); openSheet(document.getElementById('shortcutOverlay'), document.getElementById('shortcutBtn'));",
  alert: "openAlert(document.getElementById('clearAlert'));",
  ctx: `(() => {
    const el = document.querySelector('.media-item');
    const r = el.getBoundingClientRect();
    el.dispatchEvent(new MouseEvent('contextmenu', {bubbles:true, clientX:r.left+40, clientY:r.top+40}));
  })();`,
};

// 这些模式自己构造状态，不需要先填充假结果
const SELF_CONTAINED = ['hero', 'parsing', 'done', 'saving'];

async function maybeCapture(mainWindow, app) {
  if (!process.env.MEDIASAVER_SHOT) return;
  const mode = process.env.MEDIASAVER_SHOT_MODE || 'filled';
  const target = process.env.MEDIASAVER_SHOT;

  // 窗口被终端挡住时，Chromium 会节流动画，capturePage 抓到的是过渡中间帧（卡片停在半透明）。
  // 关掉后台节流并抬到最前，截图才和用户真正看到的画面一致。
  try {
    mainWindow.webContents.setBackgroundThrottling(false);
    mainWindow.show();
    mainWindow.moveTop();
  } catch (_) {}

  setTimeout(async () => {
    try {
      if (mode === 'dark' || process.env.MEDIASAVER_SHOT_DARK === '1') {
        await mainWindow.webContents.executeJavaScript("document.documentElement.dataset.theme='dark'");
      }

      // 只想验证某个交互（IPC、函数返回值）时，用 MEDIASAVER_SHOT_EVAL 直接求值并打印，不截图
      if (process.env.MEDIASAVER_SHOT_EVAL) {
        const out = await mainWindow.webContents.executeJavaScript(process.env.MEDIASAVER_SHOT_EVAL);
        console.log('SHOT_EVAL', JSON.stringify(out));
        app.quit();
        return;
      }

      if (SELF_CONTAINED.includes(mode)) {
        await mainWindow.webContents.executeJavaScript(LIVE[mode]);
      } else {
        await mainWindow.webContents.executeJavaScript(FILL);
        if (EXTRA[mode]) await mainWindow.webContents.executeJavaScript(EXTRA[mode]);
      }
      // MEDIASAVER_SHOT_WIDTH 可单独指定窗口宽度，配合任意 mode 检查窄屏布局
      const shotWidth = Number(process.env.MEDIASAVER_SHOT_WIDTH || 0);
      if (mode === 'narrow' || shotWidth) mainWindow.setSize(shotWidth || 560, 820);

      // 截图用于对外展示时，把底栏的保存路径换成中性目录，避免暴露本机用户名
      const neutralDir = process.env.MEDIASAVER_SHOT_DIR;
      if (neutralDir) {
        await mainWindow.webContents.executeJavaScript(
          `(() => { const el = document.getElementById('dirPath'); if (el) el.textContent = ${JSON.stringify(neutralDir)}; })()`
        );
      }

      // 长页面需要看到下半部分时，用 MEDIASAVER_SHOT_SCROLL 指定滚动位置（px，或 'bottom'）
      const scroll = process.env.MEDIASAVER_SHOT_SCROLL;
      if (scroll) {
        const js = scroll === 'bottom'
          ? "(() => { const s = document.querySelector('.scroll-area'); s.scrollTop = s.scrollHeight; })()"
          : `(() => { document.querySelector('.scroll-area').scrollTop = ${Number(scroll) || 0}; })()`;
        await mainWindow.webContents.executeJavaScript(js);
      }

      await new Promise((r) => setTimeout(r, 2400));
      const img = await mainWindow.webContents.capturePage();
      fs.writeFileSync(target, img.toPNG());
      console.log('SHOT_SAVED', target);
    } catch (e) {
      console.error('SHOT_FAIL', e.message);
    }
    app.quit();
  }, 1400);
}

module.exports = { maybeCapture };
