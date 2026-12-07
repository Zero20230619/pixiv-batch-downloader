'use strict';

/**
 * Offscreen 文档：负责 fetch 图片并生成 Blob URL。
 * Service Worker 本身没有 DOM / URL.createObjectURL，因此需要这个页面。
 */

const FETCH_TIMEOUT_MS = 120_000;
const ALLOWED_HOSTS = new Set(['i.pximg.net']);

function validateImageUrl(rawUrl) {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'https:' || !ALLOWED_HOSTS.has(parsed.hostname)) {
    throw new Error('不是允许的 Pixiv 图片地址');
  }
  return parsed.href;
}

async function fetchImage(rawUrl) {
  const url = validateImageUrl(rawUrl);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  try {
    const response = await fetch(url, {
      credentials: 'omit',
      cache: 'no-store',
      signal: controller.signal
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    const blob = await response.blob();
    if (!blob.size) {
      throw new Error('图片内容为空');
    }

    return {
      ok: true,
      blobUrl: URL.createObjectURL(blob),
      bytes: blob.size,
      contentType: blob.type || 'application/octet-stream'
    };
  } finally {
    clearTimeout(timer);
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.target !== 'offscreen') return;

  if (message.type === 'fetch-image') {
    fetchImage(message.url)
      .then(sendResponse)
      .catch((error) => {
        const text = String(error?.message || error);
        sendResponse({
          ok: false,
          error: /abort/i.test(text) ? '请求超时' : text
        });
      });
    return true;
  }

  if (message.type === 'revoke-url') {
    try {
      URL.revokeObjectURL(message.url);
      sendResponse({ ok: true });
    } catch {
      sendResponse({ ok: false });
    }
    return;
  }
});
