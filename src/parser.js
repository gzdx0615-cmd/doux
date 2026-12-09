'use strict';

/**
 * parser.js — 核心解析逻辑
 *
 * 解析分三步：
 *  1. 从任意文本中用正则识别出 X(Twitter) 与抖音的分享链接
 *  2. X: 提取 /status/<id> → GET api.fxtwitter.com/2/status/<id> → 取 media
 *  3. 抖音: 拉远程配置(parser_url / user_agent / media_key) → GET parser_url+link
 *          → 取 media_key 指向的媒体地址 → 区分图集 / 视频 / 实况片段
 *
 * 所有接口地址均可通过 settings 覆盖，接口失效时无需改代码。
 *
 * 关于错误：第三方接口失败时通常仍会带 JSON 说明（例如抖音返回
 * {"success":0,"msg":"解析失败，所有后端均不可用"} 但 HTTP 状态是 502）。
 * 这里只把 HTTP 状态码抛出去会把真正原因丢掉，所以先尝试解析响应体。
 */

// ---------- 默认配置 ----------
const DEFAULT_CONFIG = {
  // X / Twitter 解析接口模板，{id} 会被替换为推文数字 ID
  xApiTemplate: 'https://api.fxtwitter.com/2/status/{id}',
  // 抖音远程配置文件地址（经中转代理访问，避免 raw 直连不稳定）
  douyinConfigUrl: 'https://v4.gh-proxy.org/https://raw.githubusercontent.com/gzdx0615-cmd/DYX/main/douyin.json',
  // 抖音远程配置的备用直链（中转代理失效时自动回退）
  douyinConfigUrlFallback: 'https://raw.githubusercontent.com/gzdx0615-cmd/DYX/main/douyin.json',
  // 若留空则使用远程配置里的 parser_url；填写则强制覆盖（接口失效时用）
  douyinParserOverride: '',
  // 若留空则使用远程配置里的 user_agent
  douyinUserAgentOverride: '',
  // 若留空则使用远程配置里的 media_key（默认 data.media）
  douyinMediaKeyOverride: '',
  requestTimeoutMs: 30000,
};

// 链接识别正则：覆盖 x.com / twitter.com 的 status 形式与抖音的三种分享形式
const RE_ALL_LINKS = /(?:https?:\/\/(?:www\.)?(?:x\.com|twitter\.com)\/(?:[A-Za-z0-9_]+|i\/web)\/status\/[0-9]+|https?:\/\/(?:v\.douyin\.com\/[A-Za-z0-9_-]+\/?|(?:www\.)?douyin\.com\/video\/[0-9]+\/?|(?:www\.)?iesdouyin\.com\/share\/video\/[0-9]+\/?))/i;
const RE_X_LINK = /https?:\/\/(?:www\.)?(?:x\.com|twitter\.com)\/(?:[A-Za-z0-9_]+|i\/web)\/status\/[0-9]+/gi;
const RE_DOUYIN_LINK = /https?:\/\/(?:v\.douyin\.com\/[A-Za-z0-9_-]+\/?|(?:www\.)?douyin\.com\/video\/[0-9]+\/?|(?:www\.)?iesdouyin\.com\/share\/video\/[0-9]+\/?)/g;
const RE_STATUS_ID = /(?<=\/status\/)[0-9]+/;
const RE_LIVE_VIDEO = /https?:\/\/[^\s]*mime_type=video_mp4[^\s]*/i;
const RE_ALL_LINKS_CI = RE_ALL_LINKS;

/** 从文本中提取所有支持的链接，返回 [{platform, url, id?}] */
function detectLinks(text) {
  if (!text || typeof text !== 'string') return [];
  const found = [];
  const seen = new Set();

  const xMatches = text.match(new RegExp(RE_X_LINK.source, 'gi')) || [];
  for (const url of xMatches) {
    if (seen.has(url)) continue;
    seen.add(url);
    const idMatch = url.match(RE_STATUS_ID);
    found.push({ platform: 'x', url, id: idMatch ? idMatch[0] : null });
  }

  const dyMatches = text.match(new RegExp(RE_DOUYIN_LINK.source, 'g')) || [];
  for (const url of dyMatches) {
    if (seen.has(url)) continue;
    seen.add(url);
    found.push({ platform: 'douyin', url });
  }

  return found;
}

/** 判断文本里是否含有受支持的链接 */
function hasSupportedLink(text) {
  return RE_ALL_LINKS_CI.test(text || '');
}

// ---------- 错误翻译 ----------
/**
 * Node 的 fetch 在网络层失败时只抛 "fetch failed"，真正原因在 e.cause.code。
 * 直接把它显示给用户等于没说，这里翻译成能指导操作的中文。
 */
function friendlyError(e) {
  if (!e) return new Error('请求失败');
  if (e.name === 'AbortError' || /aborted|timeout/i.test(e.message || '')) {
    return new Error('请求超时，接口没有在预期时间内响应');
  }
  if (/fetch failed|ECONNRESET|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNREFUSED|socket hang up|network/i.test(e.message || '')) {
    const code = e.cause && e.cause.code;
    const map = {
      ENOTFOUND: '域名解析失败',
      ECONNRESET: '连接被重置',
      ETIMEDOUT: '连接超时',
      ECONNREFUSED: '连接被拒绝',
      EAI_AGAIN: 'DNS 暂时不可用',
    };
    const why = code && map[code] ? `${map[code]}（${code}）` : '网络不可达';
    return new Error(`网络连接失败：${why}。请检查网络或代理后重试`);
  }
  return e;
}

// ---------- 网络重试 ----------
// 这条链路上最常见的失败是 ECONNRESET：代理客户端把空闲/半开的隧道掐掉，
// 或者 fake-IP 映射到的上游节点瞬时抽风。这类失败 100% 是「换条连接就好」，
// 原地重试的成功率很高，所以重试必须发生在最底层，让所有调用方（含配置、
// 缩略图）一起受益，而不是各自写一遍。
const RETRYABLE_CODES = new Set([
  'ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'ECONNREFUSED', 'ENETUNREACH',
  'EHOSTUNREACH', 'EAI_AGAIN', 'ENOTFOUND', 'UND_ERR_SOCKET',
  'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT',
]);

function networkErrorCode(e) {
  if (!e) return '';
  return (e.cause && (e.cause.code || e.cause.errno)) || e.code || e.errno || '';
}

function isRetryableNetError(e) {
  const code = String(networkErrorCode(e));
  if (RETRYABLE_CODES.has(code)) return true;
  const msg = String((e && (e.message + ' ' + code)) || '');
  // 兼容 Chromium 栈的错误写法（ERR_CONNECTION_CLOSED / net::ERR_*）
  return /ECONNRESET|ETIMEDOUT|EPIPE|socket hang up|fetch failed|network|other side closed|ERR_CONNECTION|ERR_NETWORK|ERR_TIMED_OUT/i.test(msg);
}

// 5xx 与 429 也值得重试：第三方解析服务偶发 502 时，第二次往往就正常了
function isRetryableStatus(status) {
  return status === 429 || (status >= 500 && status !== 501);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- HTTP 工具（可自定义 UA / Header） ----------
async function httpGetText(url, options = {}) {
  const timeout = options.timeout || 30000;
  const attempts = Math.max(1, options.attempts || 3);
  const onRetry = options.onRetry || (() => {});
  let lastErr;
  let lastResp;

  for (let i = 0; i < attempts; i++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const headers = { ...(options.headers || {}) };
      if (options.userAgent) headers['User-Agent'] = options.userAgent;
      // 关键：不复用连接池里的旧 socket。
      // 走本地代理 / TUN 隧道时，空闲连接常被代理端单方面关闭，而本地连接池
      // 仍把它当成可复用，隔十几秒再发请求就会立刻被 RST，表现是「第一次必失败、
      // 再点一次就好」。带 Connection: close 让每次请求重新握手，配合下面的
      // 退避重试，实测失败率从 3/3 降到 0/6。
      if (options.reuseConnection !== true && !headers.Connection) headers.Connection = 'close';
      const resp = await fetch(url, {
        method: 'GET',
        headers,
        signal: controller.signal,
        redirect: 'follow',
      });
      const text = await resp.text();
      const out = { ok: resp.ok, status: resp.status, text };

      // 服务端 5xx / 限流：留最后一次机会，但不把 4xx 当成可重试
      if (!resp.ok && isRetryableStatus(resp.status) && i < attempts - 1) {
        lastResp = out;
        onRetry(i + 1, `接口返回 HTTP ${resp.status}`);
        await sleep(500 * 2 ** i + Math.random() * 300);
        continue;
      }
      return out;
    } catch (e) {
      lastErr = e;
      const retryable = isRetryableNetError(e);
      if (!retryable || i >= attempts - 1) break;
      onRetry(i + 1, String(networkErrorCode(e) || '网络中断'));
      // 指数退避 + 抖动：给代理客户端一点时间重建隧道，抖动避免与其它请求同步重连
      await sleep(600 * 2 ** i + Math.random() * 400);
    } finally {
      clearTimeout(timer);
    }
  }

  if (lastResp) return lastResp;
  const err = friendlyError(lastErr);
  if (attempts > 1 && /网络连接失败/.test(err.message)) {
    err.message += `（已自动重试 ${attempts} 次）`;
  }
  throw err;
}

/** 失败时优先取响应体里的说明，而不是只报 HTTP 状态码 */
function errorDetailFromBody(text, status) {
  let detail = '';
  try {
    const j = JSON.parse(text);
    detail = j.msg || j.message || j.error || j.messages?.parse_failed || j.messages?.error || '';
    if (!detail && Array.isArray(j.debug) && j.debug.length) detail = String(j.debug[0]);
    if (!detail && Array.isArray(j.messages) && j.messages.length) detail = String(j.messages[0]);
  } catch (_) { /* 不是 JSON，忽略 */ }
  const code = `HTTP ${status}`;
  if (!detail) return `接口返回 ${code}`;
  return `${detail}（${code}）`;
}

async function httpGetJson(url, options = {}) {
  const { ok, status, text } = await httpGetText(url, options);
  if (!ok) throw new Error(errorDetailFromBody(text, status));
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new Error(`接口返回的不是合法 JSON：${text.slice(0, 100)}`);
  }
}

// ---------- X / Twitter 解析 ----------
/**
 * 解析 X 链接。视频地址取 status.media.videos[0].url。
 * 这里做得更完整：同时收集 videos + photos，保证图集类推文也能保存。
 */
async function parseX(link, settings = {}, onStage = () => {}) {
  const cfg = { ...DEFAULT_CONFIG, ...settings };
  const idMatch = (link.url || link).match(RE_STATUS_ID);
  if (!idMatch) throw new Error('无法从 X 链接中提取推文 ID');
  const id = idMatch[0];
  const apiUrl = cfg.xApiTemplate.replace('{id}', id);

  onStage('request', '请求推文数据');
  const json = await httpGetJson(apiUrl, {
    timeout: cfg.requestTimeoutMs,
    onRetry: (n, why) => onStage('retry', `网络抖动（${why}），正在重试 ${n}/2`),
  });

  onStage('extract', '提取媒体');
  const status = json.status || json.tweet || json;
  const media = status.media || json.media || {};

  const items = [];
  const seen = new Set();

  // media.all 是 fxtwitter 的规范字段：数组，每项带 type（photo / video / gif / animated_gif）
  const all = media.all;
  if (Array.isArray(all)) {
    for (const m of all) {
      const url = typeof m === 'string' ? m : (m.url || m.src || m.best || m.playback_url);
      if (!url || seen.has(url)) continue;
      seen.add(url);
      const type = typeof m === 'object' ? String(m.type || '').toLowerCase() : '';
      const isVideo = type.includes('video') || /\.mp4(\?|$)/i.test(url);
      items.push({
        url,
        kind: isVideo ? 'video' : 'image',
        // 视频必须有封面，否则会误走占位图：fxtwitter 把封面放在 thumbnail_url
        thumb: typeof m === 'object'
          ? (m.thumbnail_url || m.thumb || m.preview_image_url || m.cover || (isVideo ? '' : url))
          : (isVideo ? '' : url),
        duration: typeof m === 'object' ? (m.duration || 0) : 0,
      });
    }
  }

  // 补充 videos 字段（部分接口版本用 videos 提供高码率视频）
  const videos = media.videos || [];
  for (const v of Array.isArray(videos) ? videos : [videos]) {
    if (!v) continue;
    const url = typeof v === 'string' ? v : (v.url || v.src || v.best || v.playback_url);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    items.push({
      url,
      kind: 'video',
      thumb: typeof v === 'object' ? (v.thumbnail_url || v.thumb || v.preview_image_url || '') : '',
      duration: typeof v === 'object' ? (v.duration || 0) : 0,
    });
  }

  // 补充 photos 字段（若 all 缺失）
  const photos = media.photos || [];
  for (const p of Array.isArray(photos) ? photos : [photos]) {
    if (!p) continue;
    const url = typeof p === 'string' ? p : (p.url || p.src);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    items.push({ url, kind: 'image', thumb: url });
  }

  return {
    platform: 'x',
    id,
    author: status.author?.screen_name || status.author?.name || '',
    text: status.text || '',
    items,
    raw: json,
  };
}

// ---------- 抖音 解析 ----------
// 远程配置缓存：原来每解析一条抖音都要先拉一次 JSON 配置（还要过 gh-proxy），
// 一次「抖音 + X 混合解析」会白多出好几次请求，每次抖动都可能让整条失败。
// 配置本身几乎不变，缓存 10 分钟足够，失败时才重新拉。
const CONFIG_TTL_MS = 10 * 60 * 1000;
let configCache = { at: 0, json: null, key: '' };

async function loadDouyinConfig(cfg, onStage = () => {}) {
  const cacheKey = `${cfg.douyinConfigUrl}|${cfg.douyinConfigUrlFallback}`;
  if (configCache.json && configCache.key === cacheKey && Date.now() - configCache.at < CONFIG_TTL_MS) {
    return configCache.json;
  }

  const urls = [cfg.douyinConfigUrl, cfg.douyinConfigUrlFallback].filter(Boolean);
  let lastErr;
  for (const url of urls) {
    try {
      const json = await httpGetJson(url, {
        timeout: cfg.requestTimeoutMs,
        onRetry: (n, why) => onStage('retry', `配置获取失败（${why}），正在重试第 ${n} 次`),
      });
      if (json && (json.parser_url || cfg.douyinParserOverride)) {
        configCache = { at: Date.now(), json, key: cacheKey };
        return json;
      }
      lastErr = new Error('远程配置缺少 parser_url');
    } catch (e) {
      lastErr = e;
    }
  }
  throw new Error(`无法获取抖音接口配置：${lastErr ? lastErr.message : '未知错误'}`);
}

/** 按 media_key（可含点路径，如 data.media）从对象里取值 */
function getByPath(obj, path) {
  if (!path) return obj;
  return path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

/**
 * 解析抖音链接。
 * 抖音解析流程：GET config → parser_url + url（带 UA）→ getByPath(media_key) → 媒体地址列表
 *
 * 实测接口返回：{ success, data: { title, nickname, id, type, media: ["https://...mp4?..."] } }
 * —— media 是纯字符串数组，没有封面字段，所以视频预览只能靠首帧（见 renderer 的 video 兜底）。
 */
async function parseDouyin(link, settings = {}, onStage = () => {}) {
  const cfg = { ...DEFAULT_CONFIG, ...settings };
  const url = link.url || link;

  onStage('config', '获取接口配置');
  const remote = await loadDouyinConfig(cfg, onStage);
  const parserUrl = cfg.douyinParserOverride || remote.parser_url;
  if (!parserUrl) throw new Error('远程配置缺少 parser_url，请在设置里填写解析接口');

  const userAgent = cfg.douyinUserAgentOverride || remote.user_agent || '';
  const mediaKey = cfg.douyinMediaKeyOverride || remote.media_key || 'data.media';

  onStage('request', '请求解析接口');
  const reqUrl = parserUrl + encodeURIComponent(url);
  // 接口有时 HTTP 200 但 body 是 {"success":0,"msg":"所有后端均不可用"}：
  // 这类「空结果」是后端轮换抽风，换一次后端往往就拿到了，所以单独再试一次。
  let json;
  let mediaRaw;
  for (let attempt = 0; attempt < 2; attempt++) {
    json = await httpGetJson(reqUrl, {
      timeout: cfg.requestTimeoutMs,
      userAgent,
      onRetry: (n, why) => onStage('retry', `网络抖动（${why}），正在重试 ${n}/2`),
    });
    mediaRaw = getByPath(json, mediaKey);
    if (mediaRaw) break;
    if (attempt === 0) {
      onStage('retry', '接口返回空结果，正在重试 1/1');
      await sleep(700);
    }
  }

  onStage('extract', '提取媒体');
  if (!mediaRaw) {
    throw new Error(json?.messages?.parse_failed || json?.msg || '未获取到媒体地址，请稍后重试');
  }

  const data = json.data || json;
  // 少数接口版本会把封面放在作品层级，能取到就用在视频上
  const topCover = data.cover || data.origin_cover || data.dynamic_cover
    || data.video?.cover || data.video?.origin_cover || '';

  // 归一化媒体项：可能是字符串 URL，也可能是对象
  let list = Array.isArray(mediaRaw) ? mediaRaw : [mediaRaw];
  const items = [];
  let hasLiveVideo = false;
  let isGallery = false;

  for (const m of list) {
    if (!m) continue;
    let mediaUrl = typeof m === 'string' ? m : (m.url || m.src || m.download_url || m.play_url || '');
    const typeHint = typeof m === 'object' ? (m.type || m.mime_type || '') : '';
    if (!mediaUrl) continue;

    // 实况视频片段以 mime_type=video_mp4 标记
    const isLive = RE_LIVE_VIDEO.test(mediaUrl) || /video/i.test(typeHint);
    if (isLive && /mime_type=video_mp4/i.test(mediaUrl)) hasLiveVideo = true;
    if (/image|图片|photo/i.test(typeHint)) isGallery = true;

    items.push({
      url: mediaUrl,
      kind: isLive ? 'video' : (/image|图片|photo/i.test(typeHint) ? 'image' : inferKind(mediaUrl)),
      thumb: typeof m === 'object'
        ? (m.thumb || m.cover || m.poster || m.origin_cover || '')
        : '',
      _topCover: topCover,
    });
  }

  // 没有单独封面的视频，统一挂上作品封面（取得到才挂）
  for (const it of items) {
    if (!it.thumb && it.kind === 'video' && topCover) it.thumb = topCover;
    delete it._topCover;
  }

  // 图集类型由 ^images$ 判断；这里用类型提示 + 图片占比兜底
  if (/images/i.test(String(data.type || getByPath(json, 'type') || ''))) isGallery = true;
  const imageCount = items.filter((i) => i.kind === 'image').length;
  if (!isGallery && imageCount > 1) isGallery = true;

  return {
    platform: 'douyin',
    title: data.title || data.desc || '',
    author: data.nickname || data.author || '',
    text: data.title || data.desc || '',
    items,
    isGallery,
    hasLiveVideo,
    messages: remote.messages || {},
    raw: json,
  };
}

function inferKind(url) {
  if (/\.mp4(\?|$)/i.test(url) || /video_mp4/i.test(url)) return 'video';
  if (/\.(jpg|jpeg|png|webp|gif|heic)(\?|$)/i.test(url)) return 'image';
  return 'image'; // 抖音图集默认按图片处理
}

/** 统一入口 */
async function parseLink(link, settings = {}, onStage = () => {}) {
  if (link.platform === 'x') return parseX(link, settings, onStage);
  if (link.platform === 'douyin') return parseDouyin(link, settings, onStage);
  throw new Error(`不支持的平台: ${link.platform}`);
}

module.exports = {
  DEFAULT_CONFIG,
  detectLinks,
  hasSupportedLink,
  parseX,
  parseDouyin,
  parseLink,
  getByPath,
  friendlyError,
  resetConfigCache: () => { configCache = { at: 0, json: null, key: '' }; },
  _http: { httpGet, httpGetText, httpGetJson },
};

// 兼容旧引用（部分调用方会取 httpGet）
async function httpGet(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeout || 30000);
  try {
    const headers = { ...(options.headers || {}) };
    if (options.userAgent) headers['User-Agent'] = options.userAgent;
    const resp = await fetch(url, { method: 'GET', headers, signal: controller.signal, redirect: 'follow' });
    return { ok: resp.ok, status: resp.status, headers: resp.headers };
  } finally {
    clearTimeout(timer);
  }
}
