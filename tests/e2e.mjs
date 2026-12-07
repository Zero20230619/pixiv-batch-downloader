/**
 * 端到端测试：用本地 HTTPS 服务器模拟 Pixiv，加载真实扩展并验证：
 *   - 作品页自动注入面板并读取页数；
 *   - 点击下载后，21 张原图全部保存到「下载/作品ID/」；
 *   - 图片请求带有正确的 Referer（通过 DNR 注入）；
 *   - 原图请求确实走 /img-original/，且能并行下载；
 *   - Pixiv SPA 切换作品时面板能自动更新。
 *
 * 运行：node tests/e2e.mjs
 * 需要 Windows 上的 Microsoft Edge；不依赖任何 npm 包。
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');
const EDGE_PATH =
  process.env.EDGE_PATH ||
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';

const HTTP_PORT = 37892;
const DEBUG_PORT = 9224;
const PFX_PATH = path.join(__dirname, 'fixtures', 'localhost-pixiv.pfx');
const PFX_PASSPHRASE = 'pixiv-batch-downloader-test';

const ARTWORKS = {
  150315639: 21,
  150315640: 3,
  150315641: 10
};

const jpeg = Buffer.from(
  'ffd8ffe000104a46494600010100000100010000ffdb0043000302020302020303030304030304050805050404050a070706080c0a0c0c0b0a0b0b0d0e12100d0e110e0b0b1016101113141515150c0f171816141812141514ffc0000b080001000101011100ffc40014000100000000000000000000000000000009ffc40014100100000000000000000000000000000000ffda0008010100003f00d2cf20ffd9',
  'hex'
);

const requests = [];
let activeImageRequests = 0;
let maxActiveImageRequests = 0;
let maxActiveNormalImageRequests = 0;

function masterImageUrl(artworkId, pageIndex) {
  return `https://i.pximg.net/img-master/img/2025/12/07/00/00/00/${artworkId}_p${pageIndex}_master1200.jpg`;
}

function originalImageUrl(artworkId, pageIndex) {
  return `https://i.pximg.net/img-original/img/2025/12/07/00/00/00/${artworkId}_p${pageIndex}.jpg`;
}

function pageHtml(artworkId) {
  return `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8" />
    <title>作品 ${artworkId} - Pixiv 模拟页</title>
  </head>
  <body>
    <h1>作品 ${artworkId}</h1>
    <p>本地端到端测试页面</p>
  </body>
</html>`;
}

const server = https.createServer(
  {
    pfx: await fs.readFile(PFX_PATH),
    passphrase: PFX_PASSPHRASE
  },
  async (req, res) => {
    const url = new URL(req.url, `https://${req.headers.host}`);
    const record = {
      method: req.method,
      path: url.pathname,
      referer: req.headers.referer || null,
      origin: req.headers.origin || null
    };
    requests.push(record);

    const pageMatch = url.pathname.match(/^\/artworks\/(\d+)$/);
    if (pageMatch && ARTWORKS[pageMatch[1]]) {
      const id = pageMatch[1];
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        // 模拟 Pixiv 一类站点的严格 CSP，验证扩展注入的面板样式不受影响。
        'content-security-policy':
          "default-src 'self'; style-src 'none'; script-src 'none'; img-src 'self' data:; connect-src 'self'"
      });
      res.end(pageHtml(id));
      return;
    }

    const apiMatch = url.pathname.match(/^\/ajax\/illust\/(\d+)\/pages$/);
    if (apiMatch) {
      const id = apiMatch[1];
      const count = ARTWORKS[id];
      if (!count) {
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: true, message: 'not found' }));
        return;
      }
      const body = Array.from({ length: count }, (_, index) => ({
        urls: {
          regular: masterImageUrl(id, index),
          original: originalImageUrl(id, index),
          small: masterImageUrl(id, index)
        },
        width: 1200,
        height: 1200
      }));
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: false, message: '', body }));
      return;
    }

    if (url.pathname.startsWith('/img-original/')) {
      activeImageRequests += 1;
      maxActiveImageRequests = Math.max(maxActiveImageRequests, activeImageRequests);
      if (!url.pathname.includes('150315641')) {
        maxActiveNormalImageRequests = Math.max(
          maxActiveNormalImageRequests,
          activeImageRequests
        );
      }
      try {
        // 给取消测试留出足够时间；其他图片延迟一小段，便于验证并行请求。
        await delay(url.pathname.includes('150315641') ? 1500 : 150);

        if (req.headers.referer !== 'https://www.pixiv.net/') {
          res.writeHead(403, { 'content-type': 'text/plain' });
          res.end('bad referer');
          return;
        }
        res.writeHead(200, {
          'content-type': 'image/jpeg',
          'content-length': jpeg.length,
          'cache-control': 'no-store'
        });
        res.end(jpeg);
      } finally {
        activeImageRequests -= 1;
      }
      return;
    }

    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('not found');
  }
);

await new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(HTTP_PORT, '127.0.0.1', resolve);
});

const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'pixiv-e2e-'));
const profileDir = path.join(tmpRoot, 'profile');
const downloadsDir = path.join(tmpRoot, 'downloads');
await fs.mkdir(path.join(profileDir, 'Default'), { recursive: true });
await fs.mkdir(downloadsDir, { recursive: true });
await fs.writeFile(
  path.join(profileDir, 'Default', 'Preferences'),
  JSON.stringify({
    download: {
      default_directory: downloadsDir,
      prompt_for_download: false,
      directory_upgrade: true
    },
    savefile: { default_directory: downloadsDir },
    profile: { default_content_setting_values: { automatic_downloads: 1 } }
  })
);

const edge = spawn(
  EDGE_PATH,
  [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-sync',
    // 测试必须绕过系统代理，否则 host-resolver-rules 不会生效。
    '--no-proxy-server',
    `--remote-debugging-port=${DEBUG_PORT}`,
    `--user-data-dir=${profileDir}`,
    `--load-extension=${projectRoot}`,
    `--disable-extensions-except=${projectRoot}`,
    '--ignore-certificate-errors',
    `--host-resolver-rules=MAP www.pixiv.net:443 127.0.0.1:${HTTP_PORT}, MAP i.pximg.net:443 127.0.0.1:${HTTP_PORT}`,
    'about:blank'
  ],
  { stdio: ['ignore', 'ignore', 'ignore'], windowsHide: true }
);

let edgeExit = null;
edge.once('exit', (code, signal) => {
  edgeExit = { code, signal };
});

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function assert(condition, message) {
  if (!condition) throw new Error(`断言失败：${message}`);
}

async function waitFor(check, message, timeoutMs = 25_000, intervalMs = 200) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const value = await check();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await delay(intervalMs);
  }
  throw new Error(
    `等待超时：${message}${lastError ? `（最后一次错误：${lastError.message}）` : ''}`
  );
}

async function getJson(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

async function findPageTarget() {
  return waitFor(async () => {
    const targets = await getJson(`http://127.0.0.1:${DEBUG_PORT}/json/list`);
    return targets.find(
      (target) =>
        target.type === 'page' &&
        (target.url === 'about:blank' || target.url.startsWith('https://www.pixiv.net/'))
    );
  }, 'Edge 启动并创建页面', 30_000);
}

function connectCdp(wsUrl) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(wsUrl);
    let nextId = 0;
    const pending = new Map();
    const events = [];

    socket.addEventListener('open', () => {
      resolve({
        send(method, params = {}) {
          const id = ++nextId;
          return new Promise((resolveSend, rejectSend) => {
            pending.set(id, { resolve: resolveSend, reject: rejectSend });
            socket.send(JSON.stringify({ id, method, params }));
          });
        },
        events,
        close() {
          socket.close();
        }
      });
    });

    socket.addEventListener('message', (event) => {
      const message = JSON.parse(event.data);
      if (message.id && pending.has(message.id)) {
        const { resolve: resolveSend, reject: rejectSend } = pending.get(message.id);
        pending.delete(message.id);
        if (message.error) rejectSend(new Error(message.error.message));
        else resolveSend(message.result);
      } else if (message.method) {
        events.push(message);
      }
    });

    socket.addEventListener('error', reject);
  });
}

async function evaluate(cdp, expression) {
  const result = await cdp.send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
    userGesture: true
  });
  if (result.exceptionDetails) {
    throw new Error(
      result.exceptionDetails.exception?.description ||
        result.exceptionDetails.text ||
        '页面脚本执行失败'
    );
  }
  return result.result?.value;
}

const PANEL_STATE_EXPRESSION = `(() => {
  const host = document.getElementById('pixiv-batch-downloader-host');
  if (!host || !host.shadowRoot) return null;
  const root = host.shadowRoot;
  const badge = root.getElementById('count-badge');
  const primary = root.getElementById('primary');
  const status = root.getElementById('status');
  const failures = root.getElementById('failures');
  return {
    badge: badge ? badge.textContent : '',
    primary: primary ? primary.textContent : '',
    primaryDisabled: primary ? primary.disabled : null,
    status: status ? status.textContent : '',
    failures: failures && !failures.hidden ? failures.innerText : ''
  };
})()`;

async function readPanel(cdp) {
  return evaluate(cdp, PANEL_STATE_EXPRESSION);
}

async function downloadArtwork(cdp, artworkId, count) {
  const ready = await waitFor(async () => {
    const panel = await readPanel(cdp);
    if (!panel) return null;
    return panel.badge === `${count} 页` && panel.primary.includes(`下载全部 ${count} 张`)
      ? panel
      : null;
  }, `作品 ${artworkId} 面板显示 ${count} 页`);

  assert(ready.primaryDisabled === false, '下载按钮应当可用');

  if (process.env.E2E_SCREENSHOT && artworkId === '150315639') {
    const screenshotDir = path.join(projectRoot, 'tests', 'screenshots');
    await fs.mkdir(screenshotDir, { recursive: true });

    const capture = async (name) => {
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
      await fs.writeFile(path.join(screenshotDir, name), Buffer.from(shot.data, 'base64'));
    };

    await capture('panel-light.png');
    await cdp.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-color-scheme', value: 'dark' }]
    });
    await delay(200);
    await capture('panel-dark.png');
    await cdp.send('Emulation.setEmulatedMedia', { features: [] });
    console.log('✓ 面板截图已保存到 tests/screenshots');
  }

  await evaluate(
    cdp,
    `document.getElementById('pixiv-batch-downloader-host').shadowRoot.getElementById('primary').click()`
  );

  const done = await waitFor(async () => {
    const panel = await readPanel(cdp);
    if (!panel) return null;
    return /全部完成|下载结束|无法开始下载|扩展后台没有响应|已取消/.test(panel.status)
      ? panel
      : null;
  }, `作品 ${artworkId} 下载完成`, 60_000);

  assert(done.status.includes('全部完成'), `下载应当成功，实际状态：${done.status}`);
  assert(done.badge === `${count} 张完成`, `完成徽标应为 ${count} 张完成，实际：${done.badge}`);
  assert(!done.failures, `不应存在失败项：${done.failures}`);
  return done;
}

async function startAndCancel(cdp, artworkId, count) {
  await waitFor(async () => {
    const panel = await readPanel(cdp);
    return panel?.badge === `${count} 页` ? panel : null;
  }, `作品 ${artworkId} 面板显示 ${count} 页`);

  await evaluate(
    cdp,
    `document.getElementById('pixiv-batch-downloader-host').shadowRoot.getElementById('primary').click()`
  );

  await waitFor(async () => {
    const panel = await readPanel(cdp);
    return panel &&
      (panel.status.includes('正在并行下载') || panel.status.includes('正在下载'))
      ? panel
      : null;
  }, '下载开始后出现进度');

  await delay(250);

  const cancelClicked = await evaluate(
    cdp,
    `(() => {
      const root = document.getElementById('pixiv-batch-downloader-host').shadowRoot;
      const button = root.getElementById('cancel');
      if (!button || button.hidden) return false;
      button.click();
      return true;
    })()`
  );
  assert(cancelClicked, '取消按钮应当可见且可点击');

  const cancelled = await waitFor(async () => {
    const panel = await readPanel(cdp);
    return panel?.status.includes('已取消下载') ? panel : null;
  }, '取消后显示取消状态', 30_000);

  assert(cancelled.badge === '已取消', `取消徽标应为“已取消”，实际：${cancelled.badge}`);
  assert(
    cancelled.primary === '重新下载全部',
    `取消后按钮应为“重新下载全部”，实际：${cancelled.primary}`
  );

  const folder = path.join(downloadsDir, artworkId);
  const names = await fs.readdir(folder).catch(() => []);
  assert(
    names.length < count,
    `取消后不应下载完全部 ${count} 张，实际 ${names.length} 张`
  );
  return { status: cancelled.status, files: names.length };
}

async function verifyFiles(artworkId, count) {
  const folder = path.join(downloadsDir, artworkId);
  await waitFor(async () => {
    try {
      const names = await fs.readdir(folder);
      return names.length === count;
    } catch {
      return false;
    }
  }, `下载目录 ${artworkId} 包含 ${count} 个文件`);

  const names = (await fs.readdir(folder)).sort();
  const expected = Array.from(
    { length: count },
    (_, index) => `${artworkId}_p${index}.jpg`
  ).sort();
  assert(
    JSON.stringify(names) === JSON.stringify(expected),
    `文件名不匹配：期望 ${expected.join(', ')}，实际 ${names.join(', ')}`
  );

  for (const name of names) {
    const stat = await fs.stat(path.join(folder, name));
    assert(stat.size === jpeg.length, `${name} 的大小应为 ${jpeg.length} 字节`);
  }
}

let cdp = null;
let exitCode = 0;

try {
  const target = await findPageTarget();
  cdp = await connectCdp(target.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 1280,
    height: 820,
    deviceScaleFactor: 1.5,
    mobile: false
  });
  await cdp.send('Page.navigate', {
    url: 'https://www.pixiv.net/artworks/150315639'
  });

  await waitFor(async () => {
    const title = await evaluate(cdp, 'document.title');
    return typeof title === 'string' && title.includes('150315639');
  }, '作品页面加载完成');

  console.log('✓ 模拟 Pixiv 页面已加载');

  await waitFor(async () => Boolean(await readPanel(cdp)), '扩展面板注入');
  console.log('✓ 扩展面板已注入');

  const firstDone = await downloadArtwork(cdp, '150315639', 21);
  console.log(`✓ 21 页下载完成：${firstDone.status}`);
  await verifyFiles('150315639', 21);
  console.log('✓ 21 个文件已按 150315639_p0…p20 保存到 150315639 文件夹');

  // 模拟 Pixiv 的 SPA 导航（history.pushState）。
  await evaluate(cdp, `history.pushState({}, '', '/artworks/150315640')`);
  const switched = await waitFor(async () => {
    const panel = await readPanel(cdp);
    if (!panel) return null;
    return panel.badge === '3 页' && panel.status.includes('已读取 3 页') ? panel : null;
  }, 'SPA 切换到作品 150315640');
  assert(switched.primary.includes('下载全部 3 张'), '新作品按钮应更新为 3 张');
  console.log('✓ SPA 切换作品后面板自动更新');

  const secondDone = await downloadArtwork(cdp, '150315640', 3);
  console.log(`✓ 3 页下载完成：${secondDone.status}`);
  await verifyFiles('150315640', 3);
  console.log('✓ 新作品文件保存到独立文件夹');

  // 再切到一个 10 页作品，开始下载后立即取消。
  await evaluate(cdp, `history.pushState({}, '', '/artworks/150315641')`);
  await waitFor(async () => {
    const panel = await readPanel(cdp);
    return panel?.badge === '10 页' ? panel : null;
  }, 'SPA 切换到取消测试作品');
  const cancelResult = await startAndCancel(cdp, '150315641', 10);
  console.log(`✓ 取消下载生效（当前已保存 ${cancelResult.files} 张）：${cancelResult.status}`);

  const imageRequests = requests.filter(
    (request) =>
      request.path.startsWith('/img-original/') && !request.path.includes('150315641')
  );
  assert(imageRequests.length === 24, `完整下载的原图请求数应为 24，实际 ${imageRequests.length}`);
  const badReferers = imageRequests.filter(
    (request) => request.referer !== 'https://www.pixiv.net/'
  );
  assert(badReferers.length === 0, `有 ${badReferers.length} 个图片请求的 Referer 不正确`);
  console.log('✓ 24 个原图请求均携带正确的 Pixiv Referer');

  const masterRequests = requests.filter((request) =>
    request.path.startsWith('/img-master/')
  );
  assert(masterRequests.length === 0, '不应下载 master1200 图片');
  console.log('✓ 下载的是 /img-original/ 原图，而非 master1200');

  assert(
    maxActiveNormalImageRequests >= 3,
    `应当并行下载，实际最大并发只有 ${maxActiveNormalImageRequests}`
  );
  console.log(
    `✓ 原图并行下载生效（最大并发 ${maxActiveImageRequests}，普通下载 ${maxActiveNormalImageRequests}）`
  );

  const apiRequests = requests.filter((request) => request.path.includes('/ajax/illust/'));
  assert(apiRequests.length >= 2, `作品接口至少应请求 2 次，实际 ${apiRequests.length}`);
  console.log('✓ 通过作品接口自动读取页数');

  console.log('\nE2E 测试全部通过 🎉');
  console.log(`测试临时目录：${tmpRoot}`);
} catch (error) {
  exitCode = 1;
  console.error('\nE2E 测试失败：');
  console.error(error.stack || error);
  if (cdp) {
    try {
      const pageState = await evaluate(
        cdp,
        `({ url: location.href, title: document.title, body: (document.body?.innerText || '').slice(0, 500) })`
      );
      console.error('页面状态：', pageState);
    } catch (stateError) {
      console.error('无法读取页面状态：', stateError.message);
    }
  }
  console.error('收到的请求：', requests);
  console.error(`\n测试临时目录（保留供排查）：${tmpRoot}`);
} finally {
  if (cdp) cdp.close();
  try {
    server.closeAllConnections();
  } catch {
    /* ignore */
  }
  await new Promise((resolve) => server.close(resolve));

  if (!edgeExit) {
    await new Promise((resolve) => {
      const killer = spawn('taskkill', ['/PID', String(edge.pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true
      });
      killer.once('exit', resolve);
      killer.once('error', resolve);
    });
    await delay(500);
  }

  if (exitCode === 0) {
    await fs.rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
  }
  process.exitCode = exitCode;
}
