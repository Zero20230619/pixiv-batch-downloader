'use strict';

(() => {
  if (window.__pixivBatchDownloaderLoaded) return;
  try {
    Object.defineProperty(window, '__pixivBatchDownloaderLoaded', {
      value: true,
      configurable: false,
      enumerable: false
    });
  } catch {
    window.__pixivBatchDownloaderLoaded = true;
  }

  /* ------------------------------------------------------------------ */
  /* 常量与状态                                                          */
  /* ------------------------------------------------------------------ */

  const HOST_ID = 'pixiv-batch-downloader-host';
  const TOAST_ID = 'pixiv-batch-downloader-toast';
  const COLLAPSED_KEY = 'pixiv-batch-downloader:collapsed';
  const INFO_CACHE_TTL = 5 * 60 * 1000;
  const INFO_CACHE_LIMIT = 20;

  const state = {
    artworkId: null,
    info: null,
    phase: 'idle', // idle | loading | ready | downloading | done | error
    pendingStart: false,
    cancelling: false,
    collapsed: loadCollapsedPreference()
  };

  /** @type {Map<string, {info: {id: string, urls: string[]}, at: number}>} */
  const infoCache = new Map();

  let host = null;
  let shadow = null;
  let card = null;
  const els = {};

  let loadToken = 0;
  let routeTimer = null;
  let toastTimer = null;

  /* ------------------------------------------------------------------ */
  /* 工具函数                                                            */
  /* ------------------------------------------------------------------ */

  const PANEL_HTML = `
    <style>
      :host { all: initial; }
      *, *::before, *::after { box-sizing: border-box; }
      [hidden] { display: none !important; }

      .card {
        width: 324px;
        overflow: hidden;
        pointer-events: auto;
        color: #1b2333;
        background: #ffffff;
        border: 1px solid rgba(15, 23, 42, 0.08);
        border-radius: 16px;
        box-shadow:
          0 18px 48px -12px rgba(15, 23, 42, 0.28),
          0 4px 12px rgba(15, 23, 42, 0.08);
        font: 13px/1.5 "Segoe UI", "Microsoft YaHei UI", "Microsoft YaHei", system-ui, sans-serif;
        animation: pbd-pop 0.22s ease-out both;
      }

      .topline {
        height: 3px;
        background: linear-gradient(90deg, #0096fa 0%, #8ed8ff 45%, #0096fa 100%);
        background-size: 200% 100%;
      }
      .card.is-busy .topline { animation: pbd-flow 1.6s linear infinite; }

      .header {
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: 10px;
        padding: 14px 14px 10px;
      }
      .brand { display: flex; gap: 10px; min-width: 0; }
      .logo {
        display: grid;
        flex: none;
        place-items: center;
        width: 34px;
        height: 34px;
        color: #fff;
        background: linear-gradient(135deg, #0096fa, #46c2ff);
        border-radius: 10px;
        box-shadow: 0 4px 10px rgba(0, 150, 250, 0.3);
      }
      .brand-text { min-width: 0; }
      .title {
        font-size: 14px;
        font-weight: 700;
        line-height: 1.25;
        letter-spacing: 0.01em;
      }
      .subtitle {
        margin-top: 2px;
        overflow: hidden;
        color: #7b8495;
        font-size: 11.5px;
        white-space: nowrap;
        text-overflow: ellipsis;
      }
      .collapse {
        display: grid;
        flex: none;
        place-items: center;
        width: 28px;
        height: 28px;
        padding: 0;
        color: #8a93a5;
        background: transparent;
        border: 0;
        border-radius: 8px;
        cursor: pointer;
        transition: color 0.15s, background 0.15s;
      }
      .collapse:hover { color: #1b2333; background: #f1f4f9; }
      .collapse svg { transition: transform 0.2s ease; }
      .card.is-collapsed .collapse svg { transform: rotate(180deg); }
      .card.is-collapsed .header { padding-bottom: 14px; }

      .body { padding: 0 14px 13px; }
      .card.is-collapsed .body { display: none; }

      .summary {
        display: flex;
        align-items: center;
        gap: 8px;
        margin: 2px 0 9px;
      }
      .badge {
        display: inline-flex;
        flex: none;
        align-items: center;
        min-height: 21px;
        padding: 1px 8px;
        color: #64748b;
        background: #f1f4f9;
        border-radius: 999px;
        font-size: 10.5px;
        font-weight: 650;
        letter-spacing: 0.02em;
      }
      .badge[data-tone="loading"] { color: #0077cc; background: #e8f5ff; }
      .badge[data-tone="ready"] { color: #0077cc; background: #e8f5ff; }
      .badge[data-tone="active"] { color: #0077cc; background: #e8f5ff; }
      .badge[data-tone="success"] { color: #0f7b4f; background: #e7f8ef; }
      .badge[data-tone="error"] { color: #b42318; background: #fff0ef; }
      .folder {
        margin-left: auto;
        overflow: hidden;
        color: #7b8495;
        font-size: 11.5px;
        white-space: nowrap;
        text-overflow: ellipsis;
      }

      .status {
        min-height: 19px;
        margin: 0 0 11px;
        color: #5c6678;
        font-size: 12.5px;
        line-height: 1.55;
        overflow-wrap: anywhere;
      }
      .status[data-tone="error"] { color: #c53030; }
      .status[data-tone="success"] { color: #0f7b4f; }

      .progress {
        height: 5px;
        margin: 0 0 10px;
        overflow: hidden;
        background: #edf1f7;
        border-radius: 99px;
      }
      .progress-fill {
        width: 0;
        height: 100%;
        background: linear-gradient(90deg, #0096fa, #54c7ff);
        border-radius: inherit;
        transition: width 0.25s ease;
      }

      .failures {
        max-height: 108px;
        margin: 0 0 10px;
        padding: 8px 10px;
        overflow: auto;
        color: #b42318;
        background: #fff5f5;
        border: 1px solid #fed7d7;
        border-radius: 9px;
        font-size: 11px;
        line-height: 1.5;
      }
      .failures div + div { margin-top: 3px; }

      .actions { display: flex; gap: 8px; }
      .primary {
        flex: 1;
        height: 40px;
        padding: 0 12px;
        color: #fff;
        background: linear-gradient(135deg, #0096fa, #0080e0);
        border: 0;
        border-radius: 10px;
        box-shadow: 0 6px 16px -6px rgba(0, 150, 250, 0.65);
        font: inherit;
        font-size: 13px;
        font-weight: 650;
        cursor: pointer;
        transition: transform 0.15s, box-shadow 0.15s, opacity 0.15s;
      }
      .primary:hover:not(:disabled) {
        transform: translateY(-1px);
        box-shadow: 0 8px 20px -6px rgba(0, 150, 250, 0.75);
      }
      .primary:active:not(:disabled) { transform: translateY(0); }
      .primary:disabled {
        color: #8a94a6;
        background: #dbe3ee;
        box-shadow: none;
        cursor: default;
      }
      .cancel {
        height: 40px;
        padding: 0 14px;
        color: #667085;
        background: #fff;
        border: 1px solid #e3e8f0;
        border-radius: 10px;
        font: inherit;
        font-size: 12.5px;
        cursor: pointer;
      }
      .cancel:hover:not(:disabled) { background: #f7f9fc; }
      .cancel:disabled { color: #a0a8b8; cursor: default; }

      .footer {
        display: flex;
        align-items: center;
        gap: 8px;
        margin-top: 10px;
      }
      .link {
        padding: 0;
        color: #0080e0;
        background: none;
        border: 0;
        font: inherit;
        font-size: 11.5px;
        cursor: pointer;
      }
      .link:hover { text-decoration: underline; }
      .note { margin-left: auto; color: #98a1b2; font-size: 10.5px; }

      button:focus-visible {
        outline: 2px solid #0096fa;
        outline-offset: 2px;
      }

      @media (prefers-color-scheme: dark) {
        .card {
          color: #eef2f8;
          background: #1e222b;
          border-color: rgba(255, 255, 255, 0.08);
          box-shadow:
            0 18px 48px -12px rgba(0, 0, 0, 0.7),
            0 4px 12px rgba(0, 0, 0, 0.35);
        }
        .subtitle, .folder, .note { color: #98a2b3; }
        .collapse { color: #98a2b3; }
        .collapse:hover { color: #fff; background: #2a303c; }
        .badge { color: #aab4c5; background: #2a303c; }
        .badge[data-tone="loading"],
        .badge[data-tone="ready"],
        .badge[data-tone="active"] { color: #6cc7ff; background: rgba(0, 150, 250, 0.16); }
        .badge[data-tone="success"] { color: #7ee2b0; background: rgba(16, 185, 129, 0.16); }
        .badge[data-tone="error"] { color: #ff9b9b; background: rgba(229, 72, 77, 0.14); }
        .status { color: #b6c0d0; }
        .status[data-tone="error"] { color: #ff9b9b; }
        .status[data-tone="success"] { color: #7ee2b0; }
        .progress { background: #2c323e; }
        .failures {
          color: #ff9b9b;
          background: rgba(229, 72, 77, 0.1);
          border-color: rgba(229, 72, 77, 0.35);
        }
        .primary:disabled { color: #7e8797; background: #343b48; }
        .cancel { color: #cbd3e1; background: #252b36; border-color: #333b49; }
        .cancel:hover:not(:disabled) { background: #2b323e; }
        .link { color: #6cc7ff; }
      }

      @media (prefers-reduced-motion: reduce) {
        .card { animation: none; }
        .card.is-busy .topline { animation: none; }
        .progress-fill, .collapse svg, .primary { transition: none; }
      }

      @keyframes pbd-pop {
        from { opacity: 0; transform: translateY(10px) scale(0.98); }
        to { opacity: 1; transform: translateY(0) scale(1); }
      }
      @keyframes pbd-flow {
        to { background-position: -200% 0; }
      }
    </style>

    <div class="card" id="card" role="region" aria-label="Pixiv 批量下载">
      <div class="topline"></div>
      <header class="header">
        <div class="brand">
          <div class="logo" aria-hidden="true">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
              <path d="M12 3v11m0 0 4-4m-4 4-4-4M5 17v2a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-2"
                stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </div>
          <div class="brand-text">
            <div class="title">Pixiv 批量下载</div>
            <div class="subtitle" id="subtitle">正在识别作品…</div>
          </div>
        </div>
        <button class="collapse" id="collapse" type="button" aria-label="收起面板" title="收起面板">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path d="m6 9 6 6 6-6" stroke="currentColor" stroke-width="2"
              stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </button>
      </header>

      <div class="body">
        <div class="summary">
          <span class="badge" id="count-badge" data-tone="loading">读取中</span>
          <span class="folder" id="folder-label">下载 / —</span>
        </div>
        <div class="progress" id="progress" hidden>
          <div class="progress-fill" id="progress-fill"></div>
        </div>
        <p class="status" id="status">正在读取作品信息…</p>
        <div class="failures" id="failures" hidden></div>
        <div class="actions">
          <button class="primary" id="primary" type="button" disabled>正在读取…</button>
          <button class="cancel" id="cancel" type="button" hidden>取消</button>
        </div>
        <div class="footer">
          <button class="link" id="open-folder" type="button">打开下载文件夹</button>
          <span class="note">按作品 ID 自动建文件夹</span>
        </div>
      </div>
    </div>
  `;

  const TOAST_HTML = `
    <style>
      :host { all: initial; }
      .toast {
        max-width: 320px;
        padding: 10px 16px;
        color: #fff;
        background: #1b2333;
        border-radius: 999px;
        box-shadow: 0 10px 30px rgba(15, 23, 42, 0.3);
        font: 13px/1.4 "Segoe UI", "Microsoft YaHei UI", "Microsoft YaHei", system-ui, sans-serif;
        text-align: center;
        animation: toast-in 0.2s ease-out both;
      }
      @keyframes toast-in {
        from { opacity: 0; transform: translateY(8px); }
        to { opacity: 1; transform: translateY(0); }
      }
    </style>
    <div class="toast"></div>
  `;

  function loadCollapsedPreference() {
    try {
      return localStorage.getItem(COLLAPSED_KEY) === '1';
    } catch {
      return false;
    }
  }

  function saveCollapsedPreference(value) {
    try {
      localStorage.setItem(COLLAPSED_KEY, value ? '1' : '0');
    } catch {
      /* 忽略隐私模式等场景下的存储异常 */
    }
  }

  function currentArtworkId() {
    const match = location.pathname.match(
      /^\/(?:[a-z]{2}(?:-[A-Za-z]{2})?\/)?artworks\/(\d+)(?:\/|$)/
    );
    return match ? match[1] : null;
  }

  function truncate(text, maxLength) {
    const value = String(text || '');
    return value.length > maxLength ? `${value.slice(0, maxLength - 1)}…` : value;
  }

  function getCachedInfo(id) {
    const hit = infoCache.get(id);
    if (!hit) return null;
    if (Date.now() - hit.at > INFO_CACHE_TTL) {
      infoCache.delete(id);
      return null;
    }
    // 命中后移到末尾，保持简单的 LRU 顺序。
    infoCache.delete(id);
    infoCache.set(id, hit);
    return hit.info;
  }

  function setCachedInfo(id, info) {
    if (infoCache.size >= INFO_CACHE_LIMIT) {
      const oldestKey = infoCache.keys().next().value;
      infoCache.delete(oldestKey);
    }
    infoCache.set(id, { info, at: Date.now() });
  }

  /* ------------------------------------------------------------------ */
  /* 面板创建与基础渲染                                                  */
  /* ------------------------------------------------------------------ */

  function ensurePanel() {
    const stale = document.getElementById(HOST_ID);
    if (stale) stale.remove();

    host = document.createElement('div');
    host.id = HOST_ID;
    host.style.cssText =
      'all: initial; position: fixed; right: 20px; bottom: 20px; z-index: 2147483647; pointer-events: none;';
    shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = PANEL_HTML;
    document.documentElement.appendChild(host);

    card = shadow.getElementById('card');
    els.subtitle = shadow.getElementById('subtitle');
    els.countBadge = shadow.getElementById('count-badge');
    els.folderLabel = shadow.getElementById('folder-label');
    els.progress = shadow.getElementById('progress');
    els.progressFill = shadow.getElementById('progress-fill');
    els.status = shadow.getElementById('status');
    els.failures = shadow.getElementById('failures');
    els.primary = shadow.getElementById('primary');
    els.cancel = shadow.getElementById('cancel');
    els.collapse = shadow.getElementById('collapse');
    els.openFolder = shadow.getElementById('open-folder');

    els.collapse.addEventListener('click', () => {
      setCollapsed(!state.collapsed);
    });

    els.primary.addEventListener('click', () => {
      if (state.phase === 'downloading') return;
      if (state.phase === 'error' && !state.info) {
        loadInfo(state.artworkId);
        return;
      }
      startDownload();
    });

    els.cancel.addEventListener('click', cancelDownload);

    els.openFolder.addEventListener('click', async () => {
      try {
        const result = await chrome.runtime.sendMessage({ type: 'OPEN_DOWNLOADS_FOLDER' });
        if (!result?.ok) {
          setStatus(`无法打开下载文件夹：${result?.error || '未知错误'}`, 'error');
        }
      } catch {
        setStatus('无法打开下载文件夹，请手动打开浏览器的下载目录。', 'error');
      }
    });

    setCollapsed(state.collapsed, { persist: false });
  }

  function removePanel() {
    if (host) host.remove();
    host = null;
    shadow = null;
    card = null;
    for (const key of Object.keys(els)) delete els[key];
  }

  function setCollapsed(collapsed, options = {}) {
    state.collapsed = Boolean(collapsed);
    if (card) card.classList.toggle('is-collapsed', state.collapsed);
    if (els.collapse) {
      els.collapse.setAttribute('aria-expanded', String(!state.collapsed));
      const label = state.collapsed ? '展开面板' : '收起面板';
      els.collapse.setAttribute('aria-label', label);
      els.collapse.title = label;
    }
    if (options.persist !== false) saveCollapsedPreference(state.collapsed);
  }

  function setBusy(busy) {
    if (card) card.classList.toggle('is-busy', Boolean(busy));
  }

  function setBadge(text, tone) {
    if (!els.countBadge) return;
    els.countBadge.textContent = text;
    els.countBadge.dataset.tone = tone;
  }

  function setStatus(text, tone = 'normal') {
    if (!els.status) return;
    els.status.textContent = text;
    els.status.dataset.tone = tone;
  }

  function setPrimary(text, disabled) {
    if (!els.primary) return;
    els.primary.textContent = text;
    els.primary.disabled = Boolean(disabled);
  }

  function setProgress(done, total) {
    if (!els.progress || !els.progressFill) return;
    const safeTotal = Math.max(0, total || 0);
    const safeDone = Math.max(0, Math.min(done || 0, safeTotal));
    els.progress.hidden = false;
    els.progressFill.style.width = safeTotal
      ? `${Math.round((safeDone / safeTotal) * 100)}%`
      : '0%';
  }

  function hideProgress() {
    if (!els.progress) return;
    els.progress.hidden = true;
    els.progressFill.style.width = '0%';
  }

  function showCancel(show, disabled = false) {
    if (!els.cancel) return;
    els.cancel.hidden = !show;
    els.cancel.disabled = Boolean(disabled);
    els.cancel.textContent = disabled ? '正在取消…' : '取消';
  }

  function renderFailures(failures, failedCount) {
    if (!els.failures) return;
    els.failures.replaceChildren();

    if (!failures?.length) {
      els.failures.hidden = true;
      return;
    }

    const shown = failures.slice(0, 6);
    for (const failure of shown) {
      const row = document.createElement('div');
      row.textContent = `${failure.filename}：${failure.error}`;
      els.failures.appendChild(row);
    }

    if (failedCount > shown.length) {
      const more = document.createElement('div');
      more.textContent = `另有 ${failedCount - shown.length} 个失败未显示`;
      els.failures.appendChild(more);
    }

    els.failures.hidden = false;
  }

  function updateRouteLabels() {
    if (!els.subtitle || !els.folderLabel) return;
    const id = state.artworkId;
    if (!id) return;
    els.subtitle.textContent = `作品 ${id} · 原图`;
    els.folderLabel.textContent = `下载 / ${id}`;
  }

  function renderLoading(autoStart) {
    if (!host) return;
    state.cancelling = false;
    updateRouteLabels();
    setBusy(false);
    hideProgress();
    showCancel(false);
    renderFailures([], 0);
    setBadge('读取中', 'loading');
    setPrimary('正在读取…', true);
    setStatus(
      autoStart
        ? '正在读取作品信息，随后自动开始下载…'
        : '正在读取作品信息…',
      'normal'
    );
  }

  function renderReady() {
    const count = state.info?.urls.length || 0;
    state.cancelling = false;
    setBusy(false);
    hideProgress();
    showCancel(false);
    renderFailures([], 0);
    setBadge(`${count} 页`, 'ready');
    setPrimary(`下载全部 ${count} 张原图`, false);
    setStatus(`已读取 ${count} 页原图，点击下方按钮开始下载。`, 'normal');
    updateRouteLabels();
  }

  function renderStarting() {
    const count = state.info?.urls.length || 0;
    state.cancelling = false;
    setBusy(true);
    setBadge(`0/${count}`, 'active');
    setPrimary('下载中…', true);
    showCancel(true);
    setProgress(0, count);
    renderFailures([], 0);
    setStatus('正在准备并行下载原图…', 'normal');
  }

  function renderProgress(message) {
    const total = message.total || state.info?.urls.length || 0;
    const completed = message.completed || 0;
    const failed = message.failed || 0;
    const done = completed + failed;
    const active = Number.isFinite(message.active) ? message.active : 0;

    state.phase = 'downloading';
    setBusy(true);
    setBadge(`${done}/${total}`, 'active');
    setPrimary('下载中…', true);
    showCancel(true, state.cancelling);
    setProgress(done, total);

    if (done >= total) {
      setStatus(`已完成 ${total}/${total}，正在收尾…`, 'normal');
    } else if (active > 0) {
      const latest = message.filename
        ? `，最近完成：${truncate(message.filename, 26)}`
        : '';
      setStatus(
        `已完成 ${done}/${total}，正在并行下载 ${active} 张原图${latest}`,
        'normal'
      );
    } else if (message.current) {
      const current = Math.min(message.current, total);
      const filename = message.filename ? `：${truncate(message.filename, 30)}` : '';
      setStatus(`正在下载 ${current}/${total}${filename}`, 'normal');
    } else {
      setStatus(`已完成 ${done}/${total}，继续下载…`, 'normal');
    }
  }

  function renderDone(message) {
    const total = message.total || state.info?.urls.length || 0;
    const completed = message.completed || 0;
    const failed = message.failed || 0;
    const done = completed + failed;

    state.phase = 'done';
    state.cancelling = false;
    setBusy(false);
    showCancel(false);
    setProgress(done, total);
    updateRouteLabels();

    if (message.cancelled) {
      setBadge('已取消', 'error');
      setStatus(`已取消下载：已成功保存 ${completed} 个文件。`, 'normal');
      setPrimary('重新下载全部', false);
      renderFailures(message.failures || [], failed);
      return;
    }

    if (failed > 0) {
      setBadge(`${completed}/${total} 完成`, 'error');
      setStatus(`下载结束：成功 ${completed} 个，失败 ${failed} 个。`, 'error');
      setPrimary('重试全部', false);
      renderFailures(message.failures || [], failed);
      return;
    }

    setBadge(`${total} 张完成`, 'success');
    setStatus(
      `全部完成：${total} 张原图已保存到「下载 / ${state.artworkId}」。`,
      'success'
    );
    setPrimary('再次下载全部', false);
    renderFailures([], 0);
  }

  function renderError(errorText) {
    state.phase = 'error';
    state.cancelling = false;
    setBusy(false);
    hideProgress();
    showCancel(false);
    setBadge('出错了', 'error');
    setStatus(errorText, 'error');
    renderFailures([], 0);
    setPrimary(state.info ? '重试下载' : '重新读取', false);
    updateRouteLabels();
  }

  /* ------------------------------------------------------------------ */
  /* 读取作品信息                                                        */
  /* ------------------------------------------------------------------ */

  async function fetchArtworkInfo(id) {
    const response = await fetch(
      `/ajax/illust/${encodeURIComponent(id)}/pages?lang=zh`,
      {
        credentials: 'include',
        cache: 'no-store',
        headers: { Accept: 'application/json' }
      }
    );

    if (response.status === 403) {
      throw new Error('没有权限读取作品，请先登录 Pixiv 并刷新页面');
    }
    if (response.status === 404) {
      throw new Error('作品不存在或已被删除');
    }
    if (!response.ok) {
      throw new Error(`作品接口返回 HTTP ${response.status}`);
    }

    let data;
    try {
      data = await response.json();
    } catch {
      throw new Error('作品接口返回了无法解析的内容');
    }

    if (data?.error) {
      const detail = typeof data.message === 'string' ? data.message : '';
      throw new Error(detail ? `作品信息读取失败：${detail}` : '作品信息读取失败');
    }

    const pages = Array.isArray(data?.body) ? data.body : [];
    if (!pages.length) {
      throw new Error('没有找到插画页面，作品可能已删除或需要登录');
    }

    const urls = pages.map((page, index) => {
      // v1.1.0 起默认下载原图；极少数作品没有 original 时回退到 1200px。
      const url = page?.urls?.original || page?.urls?.regular;
      if (typeof url !== 'string' || !url) {
        throw new Error(`作品信息不完整：第 ${index + 1} 页缺少图片地址`);
      }
      return url;
    });

    return { id, urls };
  }

  async function loadInfo(id, options = {}) {
    if (!id) return;
    const token = ++loadToken;
    const autoStart = Boolean(options.autoStart);

    state.phase = 'loading';
    state.info = null;
    renderLoading(autoStart || state.pendingStart);

    try {
      let info = getCachedInfo(id);
      if (!info) {
        info = await fetchArtworkInfo(id);
        setCachedInfo(id, info);
      }

      if (token !== loadToken || state.artworkId !== id) return;

      state.info = info;
      state.phase = 'ready';
      renderReady();

      if (autoStart || state.pendingStart) {
        state.pendingStart = false;
        startDownload();
      }
    } catch (error) {
      if (token !== loadToken || state.artworkId !== id) return;
      state.pendingStart = false;
      state.info = null;
      const message = String(error?.message || error || '未知错误');
      renderError(
        message.startsWith('作品信息读取失败') || message.includes('Pixiv')
          ? message
          : `读取失败：${message}`
      );
    }
  }

  /* ------------------------------------------------------------------ */
  /* 下载                                                                */
  /* ------------------------------------------------------------------ */

  async function startDownload() {
    const id = state.artworkId;
    const info = state.info;
    if (!id || !info || state.phase === 'downloading') return;

    state.phase = 'downloading';
    renderStarting();

    try {
      const result = await chrome.runtime.sendMessage({
        type: 'START_DOWNLOAD',
        artworkId: id,
        pages: info.urls
      });

      if (state.artworkId !== id) return;

      if (!result?.ok) {
        renderError(`无法开始下载：${result?.error || '未知错误'}`);
      }
    } catch {
      if (state.artworkId !== id) return;
      renderError('扩展后台没有响应，请刷新页面后再试。');
    }
  }

  async function cancelDownload() {
    if (state.phase !== 'downloading' || state.cancelling) return;
    state.cancelling = true;
    showCancel(true, true);
    setStatus('正在取消，请稍候…', 'normal');
    try {
      await chrome.runtime.sendMessage({ type: 'CANCEL_JOB' });
    } catch {
      /* 后台可能已结束，等待完成消息即可 */
    }
  }

  /* ------------------------------------------------------------------ */
  /* 路由与消息                                                          */
  /* ------------------------------------------------------------------ */

  function syncRoute() {
    const id = currentArtworkId();

    if (!id) {
      if (host) removePanel();
      if (state.artworkId !== null) {
        state.artworkId = null;
        state.info = null;
        state.phase = 'idle';
        state.pendingStart = false;
        loadToken += 1;
      }
      return;
    }

    if (state.artworkId === id && host) return;

    const isNewArtwork = state.artworkId !== id;
    if (isNewArtwork) {
      state.artworkId = id;
      state.info = null;
      state.phase = 'loading';
      state.pendingStart = false;
      loadToken += 1;
    }

    if (!host) ensurePanel();
    updateRouteLabels();
    renderLoading(false);
    loadInfo(id);
  }

  function handleAction() {
    const id = currentArtworkId();
    if (!id) {
      showToast('请先打开 Pixiv 的作品页面');
      return;
    }

    if (!host || state.artworkId !== id) syncRoute();
    if (!host) return;

    setCollapsed(false);

    if (state.phase === 'downloading') {
      setStatus('当前作品正在下载中…', 'normal');
      return;
    }

    if (state.phase === 'done') {
      startDownload();
      return;
    }

    if (state.phase === 'error') {
      if (state.info) {
        startDownload();
      } else {
        state.pendingStart = true;
        loadInfo(id, { autoStart: true });
      }
      return;
    }

    if (state.phase === 'ready') {
      startDownload();
      return;
    }

    // 仍在读取作品信息：读完后自动开始。
    state.pendingStart = true;
    setStatus('正在读取作品信息，随后自动开始下载…', 'normal');
  }

  function handleProgress(message) {
    if (message.artworkId !== state.artworkId) return;
    if (!state.info) return;
    renderProgress(message);
  }

  function handleDone(message) {
    if (message.artworkId !== state.artworkId) return;
    renderDone(message);
  }

  chrome.runtime.onMessage.addListener((message) => {
    if (!message || typeof message.type !== 'string') return;

    if (message.type === 'PIXIV_DL_ACTION') {
      handleAction();
    } else if (message.type === 'PIXIV_DL_PROGRESS') {
      handleProgress(message);
    } else if (message.type === 'PIXIV_DL_DONE') {
      handleDone(message);
    }
  });

  /* ------------------------------------------------------------------ */
  /* 轻提示                                                              */
  /* ------------------------------------------------------------------ */

  function showToast(text) {
    const existing = document.getElementById(TOAST_ID);
    if (existing) existing.remove();
    if (toastTimer) clearTimeout(toastTimer);

    const toastHost = document.createElement('div');
    toastHost.id = TOAST_ID;
    toastHost.style.cssText =
      'all: initial; position: fixed; left: 50%; bottom: 28px; transform: translateX(-50%); z-index: 2147483647; pointer-events: none;';
    const toastShadow = toastHost.attachShadow({ mode: 'open' });
    toastShadow.innerHTML = TOAST_HTML;
    const toast = toastShadow.querySelector('.toast');
    toast.textContent = text;
    document.documentElement.appendChild(toastHost);

    toastTimer = setTimeout(() => {
      toastHost.remove();
      toastTimer = null;
    }, 3000);
  }

  /* ------------------------------------------------------------------ */
  /* 启动                                                                */
  /* ------------------------------------------------------------------ */

  function start() {
    syncRoute();

    routeTimer = setInterval(syncRoute, 700);
    window.addEventListener('popstate', syncRoute);
    window.addEventListener('hashchange', syncRoute);
    window.addEventListener(
      'pagehide',
      () => {
        if (routeTimer) clearInterval(routeTimer);
      },
      { once: true }
    );
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start, { once: true });
  } else {
    start();
  }
})();
