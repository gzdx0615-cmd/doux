'use strict';

const $ = (id) => document.getElementById(id);

const state = {
  settings: null,
  prefs: { autoSelect: true, openFolder: false },
  results: [],          // [{ link, data?, error?, loading? }]
  selected: new Set(),  // key: `${resultIndex}:${itemIndex}`
  saveDir: '',
  downloading: false,
  view: 'workspace',
  galleryFilter: 'all',
  activeIndex: -1,      // 串行解析时当前正在处理第几条（-1 表示没有）
};

function toast(msg, isErr = false) {
  const el = $('toast');
  el.textContent = msg;
  el.className = 'toast show' + (isErr ? ' err' : '');
  el.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { el.classList.remove('show'); }, 2800);
}

// ---------------- 初始化 ----------------
/**
 * 修饰键按平台显示：macOS 用 ⌘ ⇧ ⌥，Windows / Linux 用 Ctrl Shift Alt。
 * HIG cross-platform.md：不要把一个平台的键位符号硬编码给另一个平台。
 */
function localizeShortcutKeys() {
  if (window.api.platform === 'darwin') return;
  const map = { '⌘': 'Ctrl', '⇧': 'Shift', '⌥': 'Alt', '↵': 'Enter', '⌫': 'Backspace' };
  document.querySelectorAll('.shortcut-row .keys kbd').forEach((k) => {
    const t = k.textContent.trim();
    if (map[t]) k.textContent = map[t];
  });
}

async function init() {
  // macOS 隐藏标题栏后，红绿灯按钮叠在左上，给顶栏留出空间
  if (window.api.platform === 'darwin') document.body.classList.add('platform-darwin');
  localizeShortcutKeys();
  state.settings = await window.api.loadSettings();
  try {
    const p = JSON.parse(localStorage.getItem('prefs') || '{}');
    state.prefs = { autoSelect: p.autoSelect !== false, openFolder: !!p.openFolder };
  } catch (_) {}

  initTheme();
  updateSwitch('autoSelectSwitch', state.prefs.autoSelect);
  updateSwitch('openFolderSwitch', state.prefs.openFolder);

  const defDir = await window.api.defaultDownloadDir();
  state.saveDir = localStorage.getItem('saveDir') || defDir;
  $('dirPath').textContent = state.saveDir;

  fillSettingsForm(state.settings);
  bindEvents();
  bindSheet($('settingsOverlay'), $('settingsBtn'));
  bindSheet($('guideOverlay'), null);
  bindSheet($('shortcutOverlay'), null);
  bindContextMenu();

  window.api.onDownloadProgress(({ current, total, result }) => {
    $('downloadBtnText').textContent = `下载中 ${current}/${total}`;
    liveSaveProgress(current, total);
    if (!result.ok) toast(`第 ${current} 项失败：${result.error}`, true);
  });

  // 解析阶段：主进程真实上报（配置 → 请求 → 提取）
  window.api.onParseStage(({ jobId, stage, detail }) => liveStage(jobId, stage, detail));

  window.api.onMenuAction((action) => {
    if (action === 'parse') { switchView('workspace'); parseAll(); }
    else if (action === 'toggleTheme') toggleThemeByButton();
    else if (action === 'openSettings') openSheet($('settingsOverlay'), $('settingsBtn'));
    else if (action === 'chooseDirectory') chooseDir();
  });
}

// 内置默认接口地址。界面上不明文展示，只有用户自己改过才回显自己的地址。
const DEFAULT_DY_CONFIG = 'https://v4.gh-proxy.org/https://raw.githubusercontent.com/gzdx0615-cmd/DYX/main/douyin.json';
const DEFAULT_DY_CONFIG_FALLBACK = 'https://raw.githubusercontent.com/gzdx0615-cmd/DYX/main/douyin.json';

function fillSettingsForm(s) {
  $('setXApi').value = s.xApiTemplate || '';
  const dyCfg = s.douyinConfigUrl || '';
  $('setDyConfig').value = (dyCfg && dyCfg !== DEFAULT_DY_CONFIG) ? dyCfg : '';
  $('setDyParser').value = s.douyinParserOverride || '';
  $('setDyUa').value = s.douyinUserAgentOverride || '';
  $('setDyKey').value = s.douyinMediaKeyOverride || '';
  $('setTimeout').value = s.requestTimeoutMs || 30000;
}

// ---------------- 主题：浅 / 深 / 跟随系统 ----------------
function initTheme() {
  const saved = localStorage.getItem('themeChoice') || 'system';
  applyThemeChoice(saved, false);
  if (window.matchMedia) {
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
      if ((localStorage.getItem('themeChoice') || 'system') === 'system') {
        applyThemeChoice('system', true);
      }
    });
  }
}
function resolvedTheme(choice) {
  if (choice === 'system') {
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  return choice;
}
function applyThemeChoice(choice, animate) {
  const target = resolvedTheme(choice);
  const root = document.documentElement;
  const commit = () => {
    root.dataset.theme = target;
    document.querySelectorAll('.appearance-btn').forEach((b) => {
      b.setAttribute('aria-pressed', String(b.dataset.themeChoice === choice));
    });
  };
  if (!animate || root.dataset.theme === target) { commit(); return; }
  // 交叉淡化：中点切换颜色变量，避免亮度突变
  const veil = document.createElement('div');
  veil.className = 'theme-veil';
  document.body.appendChild(veil);
  requestAnimationFrame(() => {
    veil.classList.add('on');
    setTimeout(() => {
      commit();
      setTimeout(() => { veil.classList.remove('on'); setTimeout(() => veil.remove(), 220); }, 30);
    }, 110);
  });
}
function toggleThemeByButton() {
  const current = resolvedTheme(localStorage.getItem('themeChoice') || 'system');
  const next = current === 'dark' ? 'light' : 'dark';
  localStorage.setItem('themeChoice', next);
  applyThemeChoice(next, true);
}

// ---------------- 视图切换 ----------------
function switchView(view) {
  state.view = view;
  const map = { workspace: 'viewWorkspace', gallery: 'viewGallery', about: 'viewAbout' };
  const tabs = { workspace: 'tabWorkspace', gallery: 'tabGallery', about: 'tabAbout' };
  Object.entries(map).forEach(([key, id]) => {
    const el = $(id);
    el.hidden = key !== view;
    if (!el.hidden) { el.style.animation = 'none'; void el.offsetWidth; el.style.animation = ''; }
  });
  Object.entries(tabs).forEach(([key, id]) => {
    $(id).setAttribute('aria-selected', String(key === view));
  });
  if (view === 'gallery') renderGallery();
}

// ---------------- 事件绑定 ----------------
function bindEvents() {
  // 分段导航
  document.querySelectorAll('.seg[data-view]').forEach((b) => {
    b.onclick = () => switchView(b.dataset.view);
  });

  // 外观三态
  document.querySelectorAll('.appearance-btn').forEach((b) => {
    b.onclick = () => {
      const choice = b.dataset.themeChoice;
      localStorage.setItem('themeChoice', choice);
      applyThemeChoice(choice, true);
    };
  });

  // 解析
  $('parseBtn').onclick = parseAll;
  $('clearInputBtn').onclick = () => { $('inputText').value = ''; updateChips(''); $('inputText').focus(); };
  $('inputText').addEventListener('input', (e) => updateChips(e.target.value));
  $('inputText').addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') parseAll();
  });

  $('dirBtn').onclick = chooseDir;
  $('downloadBtn').onclick = downloadSelected;

  // 设置按钮 / sheet 内动作
  $('settingsBtn').onclick = () => openSheet($('settingsOverlay'), $('settingsBtn'));
  $('saveSettings').onclick = saveSettings;
  $('cancelSettings').onclick = () => closeSheet($('settingsOverlay'), $('settingsBtn'));
  $('resetSettings').onclick = resetSettings;
  $('autoSelectSwitch').onclick = () => toggleSwitch('autoSelectSwitch', 'autoSelect');
  $('openFolderSwitch').onclick = () => toggleSwitch('openFolderSwitch', 'openFolder');

  // 使用说明 / 快捷键（入口只在关于页，首页不再重复）
  $('guideBtn2').onclick = () => openSheet($('guideOverlay'));
  $('shortcutBtn').onclick = () => openSheet($('shortcutOverlay'));
  $('closeGuide').onclick = () => closeSheet($('guideOverlay'));
  $('closeShortcut').onclick = () => closeSheet($('shortcutOverlay'));
  $('guideDone').onclick = () => closeSheet($('guideOverlay'));
  $('shortcutDone').onclick = () => closeSheet($('shortcutOverlay'));

  // 关于页外链（GitHub 主页 / 问题反馈）交给系统浏览器
  document.querySelectorAll('[data-external]').forEach((el) => {
    el.onclick = () => window.api.openExternal(el.dataset.external);
  });

  // 图库
  $('goParseBtn').onclick = () => switchView('workspace');
  $('gallerySelectAllBtn').onclick = () => {
    const media = visibleMedia();
    const allOn = media.length > 0 && media.every((m) => state.selected.has(m.key));
    media.forEach((m) => { if (allOn) state.selected.delete(m.key); else state.selected.add(m.key); });
    renderGallery();
    updateSelection();
    if (!allOn && media.length) toast(`已选中 ${media.length} 项`);
  };
  $('galleryClearBtn').onclick = () => { if (allMedia().length) openAlert($('clearAlert')); else toast('图库已经是空的'); };
  document.querySelectorAll('.seg[data-filter]').forEach((b) => {
    b.onclick = () => {
      state.galleryFilter = b.dataset.filter;
      document.querySelectorAll('.seg[data-filter]').forEach((x) => {
        const on = x === b;
        x.classList.toggle('active', on);
        x.setAttribute('aria-pressed', String(on));
      });
      renderGallery();
    };
  });

  // 清空确认
  $('clearCancel').onclick = () => closeAlert($('clearAlert'));
  $('clearConfirm').onclick = () => {
    state.results = [];
    state.selected.clear();
    closeAlert($('clearAlert'));
    renderResults();
    updateSelection();
    renderGallery();
    liveReset();
    toast('已清空');
  };
}

function updateSwitch(id, on) { $(id).setAttribute('aria-checked', String(on)); }
function toggleSwitch(id, key) {
  const now = $(id).getAttribute('aria-checked') !== 'true';
  updateSwitch(id, now);
  state.prefs[key] = now;
  localStorage.setItem('prefs', JSON.stringify(state.prefs));
}

async function saveSettings() {
  const dyCfg = $('setDyConfig').value.trim();
  state.settings = {
    ...state.settings,
    xApiTemplate: $('setXApi').value.trim(),
    // 留空表示继续使用内置默认地址，避免把默认值清成空串导致回退链路失效
    douyinConfigUrl: dyCfg || DEFAULT_DY_CONFIG,
    douyinParserOverride: $('setDyParser').value.trim(),
    douyinUserAgentOverride: $('setDyUa').value.trim(),
    douyinMediaKeyOverride: $('setDyKey').value.trim(),
    requestTimeoutMs: Number($('setTimeout').value) || 30000,
  };
  await window.api.saveSettings(state.settings);
  closeSheet($('settingsOverlay'), $('settingsBtn'));
  toast('设置已保存');
}
function resetSettings() {
  const defaults = {
    xApiTemplate: 'https://api.fxtwitter.com/2/status/{id}',
    douyinConfigUrl: DEFAULT_DY_CONFIG,
    douyinConfigUrlFallback: DEFAULT_DY_CONFIG_FALLBACK,
    douyinParserOverride: '', douyinUserAgentOverride: '', douyinMediaKeyOverride: '', requestTimeoutMs: 30000,
  };
  state.settings = defaults;
  fillSettingsForm(defaults);
  window.api.saveSettings(defaults);
  toast('已恢复默认接口');
}

async function chooseDir() {
  const r = await window.api.chooseDirectory();
  if (!r.canceled) {
    state.saveDir = r.path;
    localStorage.setItem('saveDir', r.path);
    $('dirPath').textContent = r.path;
    toast('保存位置已更新');
  }
}

// ---------------- Sheet / Alert 通用模态管理 ----------------
const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), textarea, [tabindex]:not([tabindex="-1"])';

function bindSheet(overlay, trigger) {
  overlay.addEventListener('click', (e) => { if (e.target === overlay) closeSheet(overlay, trigger); });
}
function openSheet(overlay, trigger) {
  overlay.classList.add('open');
  overlay.setAttribute('aria-hidden', 'false');
  if (trigger) trigger.setAttribute('aria-expanded', 'true');
  setTimeout(() => { const f = overlay.querySelector(FOCUSABLE); if (f) f.focus(); }, 60);
}
function closeSheet(overlay, trigger) {
  if (!overlay.classList.contains('open')) return;
  overlay.classList.remove('open');
  overlay.setAttribute('aria-hidden', 'true');
  if (trigger) { trigger.setAttribute('aria-expanded', 'false'); trigger.focus(); }
}
function openAlert(overlay) {
  overlay.classList.add('open');
  overlay.setAttribute('aria-hidden', 'false');
  setTimeout(() => $('clearCancel').focus(), 60);
}
function closeAlert(overlay) {
  overlay.classList.remove('open');
  overlay.setAttribute('aria-hidden', 'true');
}

// Escape 关闭最上层面板 + 面板内 Tab 焦点循环
document.addEventListener('keydown', (e) => {
  const overlays = [$('clearAlert'), $('shortcutOverlay'), $('guideOverlay'), $('settingsOverlay')];
  const top = overlays.find((o) => o.classList.contains('open'));
  if (!top) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    if (top === $('clearAlert')) closeAlert(top);
    else closeSheet(top, top === $('settingsOverlay') ? $('settingsBtn') : null);
    return;
  }
  if (e.key === 'Tab') {
    const items = Array.from(top.querySelectorAll(FOCUSABLE));
    if (!items.length) return;
    const first = items[0], last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }
});

// ---------------- 链接 chip 预览 ----------------
let chipDetectTimer = null;
function updateChips(text) {
  clearTimeout(chipDetectTimer);
  chipDetectTimer = setTimeout(async () => {
    if (!text.trim()) { $('linkChips').innerHTML = '<span class="chip-hint">等待输入链接…</span>'; return; }
    try {
      const links = await window.api.detectLinks(text);
      if (!links.length) { $('linkChips').innerHTML = '<span class="chip-hint">未识别到链接</span>'; return; }
      const counts = { x: 0, douyin: 0 };
      links.forEach((l) => { counts[l.platform] = (counts[l.platform] || 0) + 1; });
      $('linkChips').innerHTML = Object.entries(counts).filter(([, n]) => n).map(([p, n]) =>
        `<span class="link-chip ${p}"><span class="dot"></span>${p === 'x' ? 'X' : '抖音'} × ${n}</span>`
      ).join('');
    } catch (_) {}
  }, 240);
}

// ---------------- Hero 实时状态面板 ----------------
// 这里显示的每一个数字都来自真实事件：解析阶段由主进程 parse-stage 上报，
// 保存进度由 download-progress 上报，计时由本地的 performance.now() 计算。
const live = {
  mode: 'idle',
  rows: [],
  total: 0,
  startedAt: 0,
  timer: null,
  resetTimer: null,
  saving: null,
};

// 阶段权重只用来把进度条推到「大致正确的位置」，文字始终显示真实阶段名，
// 所以不会出现「假进度条跑到 90% 卡住」那种骗人的观感。
const STAGE_WEIGHT = { config: 0.18, request: 0.55, retry: 0.55, extract: 0.82 };
const STAGE_TEXT = { config: '获取接口配置', request: '请求解析接口', retry: '网络抖动，重试中', extract: '提取媒体地址' };

function heroVisual() { return $('heroVisual'); }

function setLiveMode(mode) {
  live.mode = mode;
  heroVisual().dataset.mode = mode;
}

function stopLiveTimer() {
  if (live.timer) { clearInterval(live.timer); live.timer = null; }
}

function liveStartTimer() {
  stopLiveTimer();
  live.timer = setInterval(() => {
    if (live.mode === 'saving') return;
    $('lpTime').textContent = ((performance.now() - live.startedAt) / 1000).toFixed(1) + 's';
  }, 100);
}

function liveRefresh() {
  if (live.mode === 'saving' && live.saving) {
    const { current, total } = live.saving;
    $('lpFill').style.width = (total ? (current / total) * 100 : 0) + '%';
    $('lpCount').textContent = `${current} / ${total} 项`;
    return;
  }
  if (!live.total) { $('lpFill').style.width = '0%'; return; }
  let sum = 0;
  let done = 0;
  live.rows.forEach((r) => {
    const st = r.el.dataset.state;
    if (st === 'done' || st === 'error') { sum += 1; done += 1; }
    else sum += (r.weight || 0.06);
  });
  const pct = Math.min(100, (sum / live.total) * 100);
  $('lpFill').style.width = pct + '%';
  $('lpCount').textContent = `${done} / ${live.total} 条`;
}

function liveBuild(links) {
  clearTimeout(live.resetTimer);
  live.rows = [];
  live.total = links.length;
  live.startedAt = performance.now();
  live.saving = null;
  const box = $('lpRows');
  box.innerHTML = '';
  links.forEach((link, i) => {
    const isX = link.platform === 'x';
    const el = document.createElement('div');
    el.className = 'lp-row';
    el.dataset.state = 'queued';
    el.style.animationDelay = (i * 55) + 'ms';
    el.innerHTML =
      `<span class="lp-badge ${isX ? 'x' : 'douyin'}">${isX ? 'X' : '抖'}</span>
       <span class="lp-body">
         <span class="lp-url">${escapeHtml(shortUrl(link.url))}</span>
         <span class="lp-stage">排队中…</span>
       </span>
       <span class="lp-state"><span class="lp-dot"></span></span>`;
    box.appendChild(el);
    live.rows.push({
      el,
      stage: el.querySelector('.lp-stage'),
      stateEl: el.querySelector('.lp-state'),
      weight: 0.04,
    });
  });
  $('lpTitle').textContent = links.length > 1 ? `解析 ${links.length} 条链接` : '正在解析';
  $('lpCount').textContent = `0 / ${links.length} 项`;
  $('lpTime').textContent = '0.0s';
  $('lpFill').style.width = '0%';
  setLiveMode('parsing');
  liveStartTimer();
}

function liveActivate(idx) {
  const row = live.rows[idx];
  if (!row || row.el.dataset.state === 'done' || row.el.dataset.state === 'error') return;
  row.el.dataset.state = 'loading';
  row.stateEl.innerHTML = '<span class="lp-spin"></span>';
}

function liveStage(jobId, stage, detail) {
  const row = live.rows[Number(jobId)];
  if (!row || row.el.dataset.state === 'done' || row.el.dataset.state === 'error') return;
  if (row.el.dataset.state === 'queued') liveActivate(Number(jobId));
  const text = detail || STAGE_TEXT[stage] || '处理中…';
  row.stage.textContent = text;
  row.weight = STAGE_WEIGHT[stage] || 0.12;
  liveRefresh();
}

function liveRowDone(idx, ok, payload) {
  const row = live.rows[idx];
  if (!row) return;
  row.el.dataset.state = ok ? 'done' : 'error';
  if (ok) {
    row.stage.textContent = `${payload.count} 项媒体 · 用时 ${payload.secs}s`;
    row.stateEl.innerHTML = '<svg viewBox="0 0 24 24" fill="none"><path d="m5 13 4 4L19 7" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    row.weight = 1;
  } else {
    row.stage.textContent = payload.error || '解析失败';
    row.stateEl.innerHTML = '<svg viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="9" stroke="currentColor" stroke-width="1.8"/><path d="M12 7.6v5.2m0 3v.01" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
    row.weight = 1;
  }
  liveRefresh();
}

function liveEnd({ title, count }) {
  stopLiveTimer();
  setLiveMode('done');
  $('lpTitle').textContent = title;
  $('lpCount').textContent = count;
  // 每条的真实用时已经写在行内，这里不再重复一个总耗时（避免出现无意义的 0.0s）
  $('lpTime').textContent = '';
  $('lpFill').style.width = '100%';
}

function liveSaveBegin(total) {
  live.saving = { current: 0, total };
  setLiveMode('saving');
  $('lpTitle').textContent = '保存到本地';
  $('lpTime').textContent = '';
  liveRefresh();
}

function liveSaveProgress(current, total) {
  if (live.mode !== 'saving') return;
  live.saving = { current, total };
  liveRefresh();
}

function liveSaveEnd(ok, fail, total) {
  live.saving = null;
  setLiveMode('done');
  $('lpTitle').textContent = fail ? `已保存 ${ok} 项，失败 ${fail} 项` : `已保存 ${ok} 项`;
  $('lpCount').textContent = `${ok + fail} / ${total} 项`;
  $('lpFill').style.width = '100%';
}

// 回到空闲态：仅在结果被清空时调用。有结果时不自动收回，
// 否则面板会一边显示「等待粘贴链接」一边下面躺着解析结果，自相矛盾。
function liveReset() {
  stopLiveTimer();
  clearTimeout(live.resetTimer);
  live.rows = [];
  live.total = 0;
  live.saving = null;
  $('lpRows').innerHTML = '';
  $('lpFill').style.width = '0%';
  $('lpCount').textContent = '0 / 0';
  $('lpTime').textContent = '';
  setLiveMode('idle');
}

function shortUrl(u) {
  return String(u || '').replace(/^https?:\/\//, '').replace(/\/+$/, '');
}

// ---------------- 解析 ----------------
async function parseAll() {
  const text = $('inputText').value.trim();
  if (!text) { toast('请先粘贴分享文案或链接', true); return; }

  const btn = $('parseBtn');
  btn.disabled = true;
  const label = btn.querySelector('span');
  label.textContent = '解析中…';
  btn.querySelector('svg').classList.add('spinning');

  try {
    const links = await window.api.detectLinks(text);
    if (!links.length) {
      $('emptyState').hidden = false;
      $('resultList').innerHTML = '';
      state.results = [];
      $('resultSummary').textContent = '未识别到链接';
      updateSelection();
      liveReset();
      toast('未识别到支持平台的链接', true);
      return;
    }

    $('emptyState').hidden = true;
    state.results = links.map((link) => ({ link, loading: true }));
    state.selected.clear();
    renderResults();
    renderGallery();
    updateSelection();
    liveBuild(links);
    $('resultSummary').textContent = `解析 ${links.length} 条链接…`;

    // 串行解析：抖音与 X 同时打第三方接口时容易互相抢占连接或触发限流，
    // 一条条来还能让进度条和阶段文字真实反映当前进行到哪一条。
    let okCount = 0;
    for (let i = 0; i < links.length; i++) {
      liveActivate(i);
      state.activeIndex = i;
      renderResults();
      const t0 = Date.now();
      const r = await window.api.parseLink(links[i], state.settings, String(i));
      const secs = ((Date.now() - t0) / 1000).toFixed(1);

      if (r.ok) {
        state.results[i] = { link: links[i], data: r.data, loading: false };
        if (state.prefs.autoSelect) {
          (r.data.items || []).forEach((_, j) => state.selected.add(`${i}:${j}`));
        }
        const n = (r.data.items || []).length;
        liveRowDone(i, true, { count: n, secs });
        okCount++;
      } else {
        state.results[i] = { link: links[i], error: r.error, loading: false };
        liveRowDone(i, false, { error: r.error });
      }
      renderResults();
      renderGallery();
      updateSelection();
    }

    const total = allMedia().length;
    $('resultSummary').textContent = `${links.length} 条链接 · ${total} 项媒体`;
    liveEnd({
      title: okCount === links.length ? '解析完成' : `${okCount}/${links.length} 条成功`,
      count: `${total} 项媒体`,
    });
    if (okCount === links.length) toast(`解析完成，共 ${total} 项媒体`);
    else if (okCount === 0) toast('全部解析失败，详情见结果卡片', true);
    else toast(`部分完成：${okCount}/${links.length} 条成功`, true);
  } catch (e) {
    liveReset();
    toast('解析失败：' + e.message, true);
  } finally {
    state.activeIndex = -1;
    btn.disabled = false;
    label.textContent = '识别并解析';
    btn.querySelector('svg').classList.remove('spinning');
  }
}

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));
}

function renderResults() {
  const list = $('resultList');
  list.innerHTML = state.results.map((res, i) => {
    if (res.loading) {
      const active = i === state.activeIndex;
      return `<div class="result-card" role="status" aria-label="${active ? '正在解析' : '排队中'} ${escapeHtml(res.link.url)}">
        <div class="sk-head"><span class="skeleton sk-badge"></span><span class="skeleton sk-title"></span><span class="skeleton sk-meta"></span></div>
        <div class="sk-grid"><div class="skeleton sk-cell"></div><div class="skeleton sk-cell"></div><div class="skeleton sk-cell"></div><div class="skeleton sk-cell"></div></div>
        <div class="sk-progress"><span class="dot"></span>${active ? `正在解析 ${res.link.platform === 'x' ? 'X' : '抖音'} 链接…` : '排队中，等待上一条完成'}</div>
      </div>`;
    }
    if (res.error) {
      return `<div class="result-card"><div class="card-head">
        <span class="badge ${res.link.platform === 'x' ? 'badge-x' : 'badge-douyin'}">${res.link.platform === 'x' ? 'X' : '抖音'}</span>
        <span class="card-title">${escapeHtml(res.link.url)}</span></div>
        <div class="card-error">解析失败：${escapeHtml(res.error)}</div></div>`;
    }
    const d = res.data;
    const items = d.items || [];
    const note = d.platform === 'douyin' && d.hasLiveVideo
      ? `<div class="card-note"><svg viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="9" stroke="currentColor" stroke-width="1.8"/><path d="M12 8v5m0 3v.01" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>检测到实况素材：图片与动态片段将分别保存，不合成 Live Photo</div>`
      : '';
    let meta = `${items.length} 项媒体`;
    if (d.platform === 'x' && d.author) meta = `@${d.author} · ${meta}`;
    if (d.platform === 'douyin') meta = `${d.isGallery ? '图集' : '视频'} · ${meta}`;

    const grid = items.map((item, j) => {
      const key = `${i}:${j}`;
      const selected = state.selected.has(key);
      const isVideo = item.kind === 'video';
      return `<div class="media-item ${selected ? 'selected' : ''}" data-key="${key}"
        role="checkbox" aria-checked="${selected}" tabindex="0"
        aria-label="${isVideo ? '视频' : '图片'}，${selected ? '已选中' : '未选中'}"
        title="${escapeHtml(item.url)}">
        ${thumbMarkup(item, 'media')}
        <span class="kind-tag ${isVideo ? 'video' : ''}">${isVideo ? '视频' : '图片'}</span>
        <span class="check"><svg viewBox="0 0 24 24" fill="none"><path d="m5 13 4 4L19 7" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg></span>
      </div>`;
    }).join('');

    return `<div class="result-card">
      <div class="card-head">
        <span class="badge ${d.platform === 'x' ? 'badge-x' : 'badge-douyin'}">${d.platform === 'x' ? 'X' : '抖音'}</span>
        <span class="card-title">${escapeHtml(d.text || d.link?.url || '')}</span>
        <span class="card-meta">${escapeHtml(meta)}</span>
      </div>
      ${note}
      <div class="media-grid">${grid}</div>
    </div>`;
  }).join('');

  const toggleItem = (el) => toggleKey(el.dataset.key, el);
  list.querySelectorAll('.media-item').forEach((el) => {
    el.onclick = () => toggleItem(el);
    el.addEventListener('keydown', (e) => {
      if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); toggleItem(el); }
      if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
        e.preventDefault();
        const r = el.getBoundingClientRect();
        openContextMenu(r.left + 20, r.top + 20, el, toggleItem);
      }
    });
    el.oncontextmenu = (e) => {
      e.preventDefault();
      openContextMenu(e.clientX, e.clientY, el, toggleItem);
    };
  });
  hydrateThumbs(list);
}

// ---------------- 缩略图加载 ----------------
// 抖音 / X 的 CDN 会校验 Referer，渲染进程直连大概率 403。
// 抖音系图片统一走主进程代理（带 Referer + UA），其余直连以省内存。
const thumbResolved = new Map();
const thumbPending = new Map();

function thumbNeedsProxy(url) {
  return /douyinpic|byteimg|zjcdn|snssdk|douyin/i.test(url);
}

function fallbackTarget(prefix) {
  return `<div class="${prefix}-fallback" data-fallback hidden>${fallbackIcon()}</div>`;
}

/**
 * 生成缩略图占位标记：真实地址放在 data-src，交给 hydrateThumbs 异步填。
 * 视频没有封面时用 <video preload="metadata"> 取首帧——抖音直链支持 Range 分片，
 * Chromium 能解出第一帧，比灰块或假图标诚实得多。
 */
function thumbMarkup(item, prefix) {
  const isVideo = item.kind === 'video';
  const thumb = item.thumb || (isVideo ? '' : item.url);
  if (thumb) {
    return `<img class="thumb" data-src="${escapeHtml(thumb)}" alt="" loading="lazy">${fallbackTarget(prefix)}`;
  }
  if (isVideo) {
    return `<video class="thumb thumb-video" src="${escapeHtml(item.url)}#t=0.1" preload="metadata" muted playsinline aria-hidden="true"></video>${fallbackTarget(prefix)}`;
  }
  return fallbackTarget(prefix).replace(' data-fallback hidden', '');
}

async function hydrateThumbs(root) {
  const imgs = Array.from(root.querySelectorAll('img.thumb[data-src]'));
  await Promise.all(imgs.map(async (img) => {
    const url = img.dataset.src;
    if (!url) return;
    let src = url;
    if (thumbNeedsProxy(url)) {
      if (thumbResolved.has(url)) {
        src = thumbResolved.get(url);
      } else {
        if (!thumbPending.has(url)) {
          thumbPending.set(url, window.api.fetchThumb(url)
            .then((r) => (r.ok ? r.dataUrl : url))
            .catch(() => url));
        }
        src = await thumbPending.get(url);
        thumbResolved.set(url, src);
        thumbPending.delete(url);
      }
    }
    img.src = src;
    img.addEventListener('error', () => {
      img.style.display = 'none';
      const fb = img.nextElementSibling;
      if (fb && fb.dataset.fallback !== undefined) fb.hidden = false;
    });
  }));

  root.querySelectorAll('video.thumb-video').forEach((v) => {
    const fail = () => {
      v.style.display = 'none';
      const fb = v.nextElementSibling;
      if (fb && fb.dataset.fallback !== undefined) fb.hidden = false;
    };
    v.addEventListener('error', fail);
    v.addEventListener('loadeddata', () => { try { v.currentTime = 0.1; } catch (_) {} });
  });

  root.querySelectorAll('img.thumb:not([data-src])').forEach((img) => {
    img.addEventListener('error', () => {
      img.style.display = 'none';
      const fb = img.nextElementSibling;
      if (fb && fb.dataset.fallback !== undefined) fb.hidden = false;
    });
  });
}

function fallbackIcon() {
  return `<svg viewBox="0 0 24 24" fill="none"><rect x="3" y="4.5" width="18" height="15" rx="2.5" stroke="currentColor" stroke-width="1.5"/><circle cx="8.5" cy="9.5" r="1.5" fill="currentColor"/><path d="M4 18l5-5 3 3 3-3 5 5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}

// ---------------- 右键上下文菜单 ----------------
let ctxTarget = null;
let ctxToggleFn = null;
function openContextMenu(x, y, el, toggleFn) {
  const menu = $('contextMenu');
  ctxTarget = el;
  ctxToggleFn = toggleFn;
  const isSel = el.classList.contains('selected');
  $('ctxToggleLabel').textContent = isSel ? '取消选择' : '选中此项';
  menu.hidden = false;
  menu.setAttribute('aria-hidden', 'false');
  const mw = 196, mh = 130;
  const px = Math.min(x, window.innerWidth - mw - 8);
  const py = Math.min(y, window.innerHeight - mh - 8);
  menu.style.left = px + 'px';
  menu.style.top = py + 'px';
  setTimeout(() => $('ctxToggle').focus(), 20);
}
function closeContextMenu() {
  const menu = $('contextMenu');
  if (menu.hidden) return;
  menu.hidden = true;
  menu.setAttribute('aria-hidden', 'true');
  ctxTarget = null; ctxToggleFn = null;
}
function bindContextMenu() {
  $('contextMenu').addEventListener('click', async (e) => {
    const btn = e.target.closest('.ctx-item');
    if (!btn || !ctxTarget) return;
    const act = btn.dataset.ctx;
    const itemKey = ctxTarget.dataset.key;
    if (act === 'toggle') ctxToggleFn(ctxTarget);
    else if (act === 'copy') {
      const [ri, ji] = itemKey.split(':').map(Number);
      const url = state.results[ri]?.data?.items?.[ji]?.url || '';
      if (url) { try { await navigator.clipboard.writeText(url); toast('链接已复制'); } catch { toast('复制失败', true); } }
    } else if (act === 'download') {
      const [ri, ji] = itemKey.split(':').map(Number);
      const item = state.results[ri]?.data?.items?.[ji];
      if (item) downloadItems([item], state.results[ri].data.platform);
    }
    closeContextMenu();
  });
  document.addEventListener('mousedown', (e) => {
    if (!$('contextMenu').hidden && !e.target.closest('#contextMenu')) closeContextMenu();
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('contextMenu').hidden) { e.stopPropagation(); closeContextMenu(); } }, true);
  window.addEventListener('blur', closeContextMenu);
  window.addEventListener('resize', closeContextMenu);
}
function allMedia() {
  const out = [];
  state.results.forEach((res, i) => {
    (res.data?.items || []).forEach((item, j) => out.push({ item, key: `${i}:${j}`, platform: res.data.platform }));
  });
  return out;
}
function updateSelection() {
  const n = state.selected.size;
  $('selCount').textContent = `已选 ${n} 项`;
  $('downloadBtn').disabled = n === 0 || state.downloading || !state.results.length;
  const g = $('gallerySelCount');
  if (g) g.textContent = `已选 ${n} 项`;
}

// ---------------- 图库 ----------------
function visibleMedia() {
  let media = allMedia();
  if (state.galleryFilter !== 'all') {
    media = media.filter((m) => (m.item.kind === 'video' ? 'video' : 'image') === state.galleryFilter);
  }
  return media;
}

function renderGallery() {
  const grid = $('galleryGrid');
  const media = visibleMedia();
  syncGalleryTools(media);
  if (!media.length) {
    grid.innerHTML = `<div class="empty-state gallery-empty" id="galleryEmpty">
      <div class="empty-icon"><svg viewBox="0 0 24 24" fill="none"><rect x="3" y="3" width="7.5" height="7.5" rx="1.8" stroke="currentColor" stroke-width="1.6"/><rect x="13.5" y="3" width="7.5" height="7.5" rx="1.8" stroke="currentColor" stroke-width="1.6"/><rect x="3" y="13.5" width="7.5" height="7.5" rx="1.8" stroke="currentColor" stroke-width="1.6"/><rect x="13.5" y="13.5" width="7.5" height="7.5" rx="1.8" stroke="currentColor" stroke-width="1.6"/></svg></div>
      <h3>${state.galleryFilter === 'all' ? '图库是空的' : '没有匹配的项目'}</h3>
      <p>解析出的媒体会自动汇集到这里</p>
      <button class="btn btn-secondary" id="goParseBtn">前往工作台</button>
    </div>`;
    $('goParseBtn').onclick = () => switchView('workspace');
    return;
  }
  grid.innerHTML = media.map(({ item, key }) => {
    const isVideo = item.kind === 'video';
    const selected = state.selected.has(key);
    const play = isVideo
      ? `<span class="gk-play"><svg viewBox="0 0 24 24" fill="none"><path d="M8 5.5v13l10-6.5-10-6.5Z" fill="currentColor"/></svg></span>`
      : '';
    return `<div class="gallery-cell ${selected ? 'selected' : ''}" data-key="${key}"
      role="checkbox" aria-checked="${selected}" tabindex="0"
      aria-label="${isVideo ? '视频' : '图片'}，${selected ? '已选中' : '未选中'}"
      title="${escapeHtml(item.url)}">
      ${thumbMarkup(item, 'gk')}
      ${play}
      <span class="gk-tag">${isVideo ? '视频' : '图片'}</span>
      <span class="gk-check"><svg viewBox="0 0 24 24" fill="none"><path d="m5 13 4 4L19 7" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg></span>
    </div>`;
  }).join('');
  grid.querySelectorAll('.gallery-cell').forEach((el) => {
    el.onclick = () => { toggleKey(el.dataset.key, el); renderGallery(); };
    el.addEventListener('keydown', (e) => {
      if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault();
        toggleKey(el.dataset.key, el);
        renderGallery();
      }
    });
  });
  hydrateThumbs(grid);
}

function toggleKey(key, el) {
  const now = !state.selected.has(key);
  if (now) state.selected.add(key); else state.selected.delete(key);
  if (el) {
    el.classList.toggle('selected', now);
    el.setAttribute('aria-checked', String(now));
    el.setAttribute('aria-label', el.getAttribute('aria-label').replace(/，已选中$|，未选中$/, now ? '，已选中' : '，未选中'));
  }
  updateSelection();
}

function syncGalleryTools(media) {
  const sel = $('gallerySelCount');
  if (sel) sel.textContent = `已选 ${state.selected.size} 项`;
  const btn = $('gallerySelectAllBtn');
  if (!btn) return;
  const allOn = media.length > 0 && media.every((m) => state.selected.has(m.key));
  btn.textContent = allOn ? '取消全选' : '全选';
  btn.disabled = media.length === 0;
}

// ---------------- 下载 ----------------
async function downloadSelected() {
  if (!state.selected.size) return;
  const items = [];
  const prefixParts = [];
  for (const key of state.selected) {
    const [ri, ji] = key.split(':').map(Number);
    const res = state.results[ri];
    if (!res?.data?.items?.[ji]) continue;
    items.push(res.data.items[ji]);
    if (prefixParts.length < 2) prefixParts.push(res.data.platform === 'x' ? 'x' : 'douyin');
  }
  if (!items.length) return;
  await downloadItems(items, prefixParts.join('-'));
}

// 通用下载：给定 items 数组与平台前缀，执行保存
async function downloadItems(items, prefix) {
  if (!items.length) return;
  state.downloading = true;
  $('downloadBtn').disabled = true;
  $('downloadBtnText').textContent = '准备中…';
  liveSaveBegin(items.length);

  try {
    const r = await window.api.downloadMedia(items, state.saveDir, prefix || 'media', state.settings);
    const ok = r.results.filter((x) => x.ok).length;
    const fail = r.results.length - ok;
    toast(`完成：成功 ${ok} 项${fail ? `，失败 ${fail} 项` : ''}`, fail > 0);
    liveSaveEnd(ok, fail, items.length);
    if (state.prefs.openFolder && ok > 0) await window.api.openPath(state.saveDir);
  } catch (e) {
    toast('下载失败：' + e.message, true);
    liveSaveEnd(0, items.length, items.length);
  } finally {
    state.downloading = false;
    $('downloadBtnText').textContent = '下载所选';
    updateSelection();
  }
}

init();
