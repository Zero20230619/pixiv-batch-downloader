'use strict';

/**
 * Pixiv 批量下载器 - 后台 Service Worker
 *
 * 流程：
 *   1. 内容脚本读取作品页的页数及图片 URL；
 *   2. 后台通过 offscreen 页面抓取图片（DNR 临时规则补上 Referer 与 CORS 响应头）；
 *   3. 使用 chrome.downloads 把 Blob 保存到「下载/作品ID/」目录。
 *
 * 这样既保留了 Pixiv 的 Referer 防盗链校验，也能可靠地指定子文件夹。
 */

const PIXIV_REFERER = 'https://www.pixiv.net/';
const MAX_PAGES = 500;
const DOWNLOAD_TIMEOUT_MS = 180_000;
const DOWNLOAD_CONCURRENCY = 6;
const RULE_ID = 1;

/** @type {Map<number, Job>} tabId -> 当前任务 */
const jobsByTab = new Map();

/** @type {Promise<void> | null} */
let networkRulesPromise = null;
/** @type {Promise<void> | null} */
let offscreenPromise = null;

/* ------------------------------------------------------------------ */
/* 网络规则                                                            */
/* ------------------------------------------------------------------ */

/**
 * 只对「不属于任何标签页」的请求（即扩展后台 / offscreen 的 fetch）生效：
 *   - 补上 Pixiv 要求的 Referer；
 *   - 补上 CORS 响应头，让扩展能读取图片内容。
 * tabIds: [-1] 是 session 规则的专属能力，因此这里使用动态会话规则。
 */
function ensureNetworkRules() {
  if (!networkRulesPromise) {
    networkRulesPromise = chrome.declarativeNetRequest
      .updateSessionRules({
        removeRuleIds: [RULE_ID],
        addRules: [
          {
            id: RULE_ID,
            priority: 1,
            action: {
              type: 'modifyHeaders',
              requestHeaders: [
                {
                  header: 'Referer',
                  operation: 'set',
                  value: PIXIV_REFERER
                }
              ],
              responseHeaders: [
                {
                  header: 'Access-Control-Allow-Origin',
                  operation: 'set',
                  value: '*'
                },
                {
                  header: 'Cross-Origin-Resource-Policy',
                  operation: 'set',
                  value: 'cross-origin'
                }
              ]
            },
            condition: {
              urlFilter: '||i.pximg.net/',
              resourceTypes: ['xmlhttprequest'],
              tabIds: [-1]
            }
          }
        ]
      })
      .then(() => undefined)
      .catch((error) => {
        networkRulesPromise = null;
        throw error;
      });
  }
  return networkRulesPromise;
}

// 浏览器启动后尽早安装规则，减少第一次下载的等待。
ensureNetworkRules().catch((error) => {
  console.warn('[Pixiv 批量下载] 安装网络规则失败：', error);
});

/* ------------------------------------------------------------------ */
/* Offscreen 文档                                                      */
/* ------------------------------------------------------------------ */

function ensureOffscreen() {
  if (!offscreenPromise) {
    offscreenPromise = (async () => {
      if (await chrome.offscreen.hasDocument()) return;
      await chrome.offscreen.createDocument({
        url: 'offscreen.html',
        reasons: ['BLOBS'],
        justification: '抓取 Pixiv 图片并生成 Blob URL，交给下载 API 保存。'
      });
    })().catch((error) => {
      offscreenPromise = null;
      throw error;
    });
  }
  return offscreenPromise;
}

async function fetchImageViaOffscreen(url) {
  await ensureOffscreen();
  const result = await chrome.runtime.sendMessage({
    target: 'offscreen',
    type: 'fetch-image',
    url
  });
  if (!result) throw new Error('下载组件没有响应');
  if (!result.ok) throw new Error(result.error || '图片抓取失败');
  return result;
}

function revokeBlobUrl(url) {
  if (!url) return;
  chrome.runtime
    .sendMessage({ target: 'offscreen', type: 'revoke-url', url })
    .catch(() => {
      /* offscreen 已关闭时无需处理 */
    });
}

/* ------------------------------------------------------------------ */
/* 工具函数                                                            */
/* ------------------------------------------------------------------ */

function sanitizeFilename(name) {
  return String(name)
    .replace(/[<>:"/\\|?*\u0000-\u001F]/g, '_')
    .replace(/[. ]+$/g, '')
    .slice(0, 180);
}

function buildFilename(url, artworkId, pageIndex) {
  let basename = '';
  try {
    const pathname = new URL(url).pathname;
    basename = decodeURIComponent(pathname.slice(pathname.lastIndexOf('/') + 1));
  } catch {
    basename = '';
  }

  const safe = sanitizeFilename(basename);
  if (!safe || safe === '.' || safe === '..' || !/\.[a-z0-9]{2,5}$/i.test(safe)) {
    return `${artworkId}_p${pageIndex}.jpg`;
  }
  return safe;
}

function mapDownloadError(code) {
  const messages = {
    FILE_NO_SPACE: '磁盘空间不足',
    FILE_ACCESS_DENIED: '无法写入下载目录',
    FILE_NAME_TOO_LONG: '文件名过长',
    FILE_TOO_LARGE: '文件过大',
    FILE_BLOCKED: '文件被安全策略拦截',
    FILE_SECURITY_CHECK_FAILED: '文件安全检查失败',
    FILE_SYSTEM_UNAVAILABLE: '文件系统不可用',
    FILE_TRANSIENT_ERROR: '文件写入出现临时错误',
    NETWORK_FAILED: '网络错误',
    NETWORK_TIMEOUT: '网络超时',
    SERVER_BAD_CONTENT: '图片服务器返回异常内容',
    SERVER_UNAUTHORIZED: '图片服务器拒绝访问',
    USER_CANCELED: '下载被取消',
    CRASH: '下载进程崩溃',
    TIMEOUT: '等待下载完成超时',
    NOT_FOUND: '找不到下载任务'
  };
  return messages[code] || code || '未知错误';
}

function describeError(error) {
  const text = String(error?.message || error || '未知错误');
  if (text.includes('HTTP 403')) return '图片服务器返回 403（Referer 校验失败）';
  if (text.includes('HTTP 404')) return '图片不存在（HTTP 404）';
  if (/timed? ?out|abort/i.test(text)) return '请求超时';
  if (/Failed to fetch|NetworkError/i.test(text)) return '网络请求失败';
  return text;
}

/* ------------------------------------------------------------------ */
/* 下载等待                                                            */
/* ------------------------------------------------------------------ */

async function readDownload(downloadId) {
  try {
    const items = await chrome.downloads.search({ id: downloadId });
    return items && items[0] ? items[0] : null;
  } catch {
    return null;
  }
}

function waitForDownload(downloadId, timeoutMs) {
  return new Promise((resolve) => {
    let settled = false;
    let timer = null;

    const cleanup = () => {
      chrome.downloads.onChanged.removeListener(onChanged);
      if (timer) clearTimeout(timer);
    };

    const finish = (result) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };

    function onChanged(delta) {
      if (delta.id !== downloadId) return;
      if (delta.state?.current === 'complete') {
        finish({ ok: true });
      } else if (delta.state?.current === 'interrupted') {
        readDownload(downloadId).then((item) => {
          finish({ ok: false, error: item?.error || 'INTERRUPTED' });
        });
      }
    }

    chrome.downloads.onChanged.addListener(onChanged);
    timer = setTimeout(() => finish({ ok: false, error: 'TIMEOUT' }), timeoutMs);

    // 事件可能比监听器更早发生，主动查询一次当前状态。
    readDownload(downloadId).then((item) => {
      if (!item) {
        finish({ ok: false, error: 'NOT_FOUND' });
      } else if (item.state === 'complete') {
        finish({ ok: true });
      } else if (item.state === 'interrupted') {
        finish({ ok: false, error: item.error || 'INTERRUPTED' });
      }
    });
  });
}

/* ------------------------------------------------------------------ */
/* 任务执行                                                            */
/* ------------------------------------------------------------------ */

function notify(tabId, payload) {
  chrome.tabs.sendMessage(tabId, payload).catch(() => {
    /* 页面可能已关闭或跳转，忽略即可 */
  });
}

function sendProgress(job, extra) {
  notify(job.tabId, {
    type: 'PIXIV_DL_PROGRESS',
    artworkId: job.artworkId,
    total: job.urls.length,
    ...extra
  });
}

function sendDone(job, extra) {
  notify(job.tabId, {
    type: 'PIXIV_DL_DONE',
    artworkId: job.artworkId,
    total: job.urls.length,
    ...extra
  });
}

async function runJob(job) {
  let completed = 0;
  let failed = 0;
  let active = 0;
  let nextIndex = 0;
  const failures = [];

  try {
    await ensureNetworkRules();

    const workerCount = Math.min(DOWNLOAD_CONCURRENCY, job.urls.length);

    // 先告诉页面会并行下载多少张，避免第一张原图较大时界面长时间没有反馈。
    sendProgress(job, {
      phase: 'downloading',
      completed: 0,
      failed: 0,
      active: workerCount,
      filename: ''
    });

    const worker = async () => {
      while (!job.cancelled) {
        const index = nextIndex;
        nextIndex += 1;
        if (index >= job.urls.length) return;

        const url = job.urls[index];
        const filename = buildFilename(url, job.artworkId, index);
        let blobUrl = '';
        active += 1;

        try {
          const fetched = await fetchImageViaOffscreen(url);
          blobUrl = fetched.blobUrl;

          const downloadId = await chrome.downloads.download({
            url: blobUrl,
            filename: `${job.artworkId}/${filename}`,
            conflictAction: 'overwrite',
            saveAs: false
          });

          const outcome = await waitForDownload(downloadId, DOWNLOAD_TIMEOUT_MS);
          if (!outcome.ok) {
            throw new Error(mapDownloadError(outcome.error));
          }
          completed += 1;
        } catch (error) {
          failed += 1;
          failures.push({
            filename,
            error: describeError(error)
          });
        } finally {
          active -= 1;
          revokeBlobUrl(blobUrl);
        }

        sendProgress(job, {
          phase: 'downloading',
          completed,
          failed,
          active,
          filename
        });
      }
    };

    await Promise.all(
      Array.from({ length: workerCount }, () => worker())
    );

    sendDone(job, {
      cancelled: Boolean(job.cancelled),
      completed,
      failed,
      failures: failures.slice(0, 20)
    });
  } catch (error) {
    sendDone(job, {
      cancelled: Boolean(job.cancelled),
      completed,
      failed: Math.max(failed, job.urls.length - completed),
      failures: [
        ...failures.slice(0, 19),
        { filename: '任务初始化', error: describeError(error) }
      ],
      fatal: true
    });
  } finally {
    jobsByTab.delete(job.tabId);
  }
}

function validateStartMessage(message) {
  const artworkId = String(message?.artworkId || '');
  if (!/^\d{1,20}$/.test(artworkId)) {
    throw new Error('作品 ID 不正确');
  }

  if (!Array.isArray(message.pages) || message.pages.length === 0) {
    throw new Error('没有找到可下载的图片');
  }
  if (message.pages.length > MAX_PAGES) {
    throw new Error(`单次最多下载 ${MAX_PAGES} 张图片`);
  }

  const urls = message.pages.map((rawUrl) => {
    let parsed;
    try {
      parsed = new URL(rawUrl);
    } catch {
      throw new Error('图片地址不正确');
    }
    if (parsed.protocol !== 'https:' || parsed.hostname !== 'i.pximg.net') {
      throw new Error('图片地址不属于 Pixiv 图片服务器');
    }
    return parsed.href;
  });

  return { artworkId, urls };
}

function startDownload(message, sender) {
  const tabId = sender.tab?.id;
  if (typeof tabId !== 'number') {
    return { ok: false, error: '无法确定当前标签页' };
  }

  if (jobsByTab.has(tabId)) {
    return { ok: false, error: '当前标签页已有下载任务，请等待完成后再试' };
  }

  let normalized;
  try {
    normalized = validateStartMessage(message);
  } catch (error) {
    return { ok: false, error: describeError(error) };
  }

  const job = {
    tabId,
    artworkId: normalized.artworkId,
    urls: normalized.urls,
    cancelled: false
  };
  jobsByTab.set(tabId, job);
  void runJob(job);

  return { ok: true, total: job.urls.length };
}

/* ------------------------------------------------------------------ */
/* 消息与图标点击                                                      */
/* ------------------------------------------------------------------ */

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // 发给 offscreen 的消息不在这里处理。
  if (message?.target === 'offscreen') return;

  switch (message?.type) {
    case 'START_DOWNLOAD':
      sendResponse(startDownload(message, sender));
      return;

    case 'CANCEL_JOB': {
      const tabId = sender.tab?.id;
      const job = typeof tabId === 'number' ? jobsByTab.get(tabId) : null;
      if (job) job.cancelled = true;
      sendResponse({ ok: Boolean(job) });
      return;
    }

    case 'OPEN_DOWNLOADS_FOLDER':
      try {
        chrome.downloads.showDefaultFolder();
        sendResponse({ ok: true });
      } catch (error) {
        sendResponse({ ok: false, error: describeError(error) });
      }
      return;

    default:
      return;
  }
});

async function flashActionBadge(tabId) {
  try {
    await chrome.action.setBadgeBackgroundColor({ tabId, color: '#E5484D' });
    await chrome.action.setBadgeText({ tabId, text: '!' });
    setTimeout(() => {
      chrome.action.setBadgeText({ tabId, text: '' }).catch(() => {});
    }, 2500);
  } catch {
    /* 标签页可能已关闭 */
  }
}

chrome.action.onClicked.addListener(async (tab) => {
  if (typeof tab.id !== 'number') return;

  const isArtwork =
    typeof tab.url === 'string' &&
    /^https:\/\/www\.pixiv\.net\/(?:[a-z]{2}(?:-[A-Za-z]{2})?\/)?artworks\/\d+/.test(
      tab.url
    );

  if (!isArtwork) {
    // 内容脚本会在 Pixiv 站内给出提示；非 Pixiv 页面只闪一下徽标。
    try {
      await chrome.tabs.sendMessage(tab.id, { type: 'PIXIV_DL_ACTION' });
    } catch {
      await flashActionBadge(tab.id);
    }
    return;
  }

  try {
    await chrome.tabs.sendMessage(tab.id, { type: 'PIXIV_DL_ACTION' });
  } catch {
    // 扩展刚安装 / 重新加载后，旧页面里可能还没有内容脚本。
    try {
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: ['content.js']
      });
      await chrome.tabs.sendMessage(tab.id, { type: 'PIXIV_DL_ACTION' });
    } catch {
      await flashActionBadge(tab.id);
    }
  }
});
