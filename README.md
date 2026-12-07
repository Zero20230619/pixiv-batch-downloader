# Pixiv 批量下载器（Microsoft Edge 扩展）

在 Pixiv 作品页一键下载**全部原图**，自动读取页数，并按作品 ID 创建文件夹保存到浏览器默认下载目录。

例如打开 <https://www.pixiv.net/artworks/150315639>（21 页），点击下载后会得到：

```text
下载目录/
└─ 150315639/
   ├─ 150315639_p0.png
   ├─ 150315639_p1.png
   ├─ ...
   └─ 150315639_p20.png
```

> v1.1.0 起默认下载 **Pixiv 原图**（`urls.original`），不再使用 `master1200` 压缩图。文件扩展名取决于作者上传的格式，可能是 `.jpg`、`.png` 等。

![扩展面板预览](docs/panel-preview.png)

## 功能

- 自动读取当前作品的总页数和每一页原图地址；
- 一次下载全部页面，无需逐张右键另存；
- 自动创建以作品 ID 命名的子文件夹；
- 下载 `urls.original` 原图，保留作者上传的格式和文件名；
- **最多 6 张并发下载**，不再一张一张排队；
- 显示下载进度，支持取消，失败时会列出原因；
- 支持 Pixiv 的单页应用（SPA）切换作品后自动更新面板；
- 支持浅色 / 深色模式；
- 所有处理都在本机完成，不向任何第三方服务器发送数据。

## 安装

1. 下载并解压本项目（如果拿到的是 ZIP）。
2. 确认 `manifest.json` 位于你将要选择的文件夹根目录。
3. 在 Edge 地址栏打开 `edge://extensions/`。
4. 打开左下角的 **开发人员模式**。
5. 点击 **加载解压缩的扩展**，选择本项目的 `pixiv-batch-downloader` 文件夹。
6. 建议点击工具栏的拼图图标，把 **Pixiv 批量下载器** 固定到工具栏。
7. 刷新已经打开的 Pixiv 页面。

> 扩展更新后，需要在 `edge://extensions/` 中点击扩展卡片上的“重新加载”，并刷新 Pixiv 页面。

## 使用

1. 打开任意 Pixiv 作品页，例如 `https://www.pixiv.net/artworks/150315639`。
2. 等待右下角出现下载面板，面板会显示读取到的页数。
3. 点击 **下载全部 N 张原图**。
4. 下载完成后，文件位于浏览器默认下载目录下的 `作品ID` 文件夹中。

也可以直接点击工具栏上的扩展图标：它会自动展开面板并开始下载当前作品。

### 保存位置

扩展不会改变浏览器的下载目录，而是保存到：

```text
<Edge 设置中的默认下载位置>/<作品ID>/
```

默认通常是 `C:\Users\<用户名>\Downloads\150315639\`。想换位置，只需修改 Edge 的默认下载目录：

`edge://settings/downloads` → **位置**。

### 文件覆盖

如果目标文件夹中已有同名文件，扩展会直接覆盖它。再次点击“再次下载全部”也会重新下载并覆盖。

## 工作原理

这个扩展没有模拟“右键 → V → Alt+S”这组操作，而是直接读取 Pixiv 作品接口，拿到整页所有图片地址后并行下载，效果相同但更稳定，也不会弹出逐张保存对话框。

1. 内容脚本在作品页请求：
   `https://www.pixiv.net/ajax/illust/<作品ID>/pages?lang=zh`
2. 接口返回每一页的图片地址，扩展使用其中的 `urls.original` 原图地址。
3. 后台通过一个 offscreen 文档抓取图片。因为 `i.pximg.net` 会校验 `Referer`，扩展使用会话级 `declarativeNetRequest` 规则，为**扩展自己发起的请求**补上：
   - `Referer: https://www.pixiv.net/`
   - 允许扩展读取响应内容的 CORS 头
4. 下载任务使用最多 6 个并发 worker，一张完成后立即补上下一个任务；图片转换为 Blob URL 后交给 `chrome.downloads` 保存为
   `<作品ID>/<原图文件名>`，浏览器会自动创建子文件夹。

会话规则只对不属于任何标签页的请求（`tabIds: [-1]`）生效，不会修改普通网页发出的请求。

### 关于下载速度

- v1.0.0 是严格串行下载；v1.1.0 改成最多 6 张并发，能明显减少等待。
- 原图比 `master1200` 大得多。以作品 `150315639` 为例，21 张原图约 **47 MB**，而压缩图约 17 MB，因此总耗时会更长。
- 如果你的网络本身已经跑满带宽，继续提高并发数不会更快。可以修改 `background.js` 中的 `DOWNLOAD_CONCURRENCY` 调整并发数，默认是 `6`。
- 下载速度最终取决于你的网络到 `i.pximg.net` 的速度，以及代理 / 加速器是否限速。

## 权限说明

| 权限 | 用途 |
| --- | --- |
| `downloads` | 把图片保存到下载目录并创建作品子文件夹 |
| `declarativeNetRequest` | 为扩展的图片请求补上 Pixiv 要求的 Referer / CORS 响应头 |
| `offscreen` | 在后台抓取图片并生成 Blob URL |
| `scripting` | 扩展重新加载后，向已打开的 Pixiv 页面补注入面板 |
| `https://www.pixiv.net/*` | 读取作品页和作品接口 |
| `https://i.pximg.net/*` | 下载 Pixiv 图片 |

扩展不包含统计、远程配置或数据上传代码。

## 常见问题

**面板没有出现？**

- 确认当前 URL 是 `https://www.pixiv.net/artworks/<数字>`；
- 在 `edge://extensions/` 确认扩展已启用；
- 刷新页面；如果刚刚重新加载过扩展，必须刷新。

**提示“读取失败”或 HTTP 403？**

- 部分作品需要登录后才能查看，请先在 Pixiv 登录，再刷新页面；
- 如果 Pixiv 要求人机验证，先完成验证；
- 其他修改 `i.pximg.net` 请求头的扩展（例如某些 Pixiv 下载/看图扩展）可能与本扩展冲突，可暂时只保留一个再试。

**提示“当前标签页已有下载任务”？**

同一个标签页同一时间只运行一个下载任务。等待当前任务完成，或先取消。

**下载失败，提示 403 / Referer 校验失败？**

通常是网络环境或代理拦截了图片请求。确认浏览器能正常显示 Pixiv 图片后重试；如果使用了会改写请求头的代理或扩展，请先关闭它们。

**为什么原图文件这么大、下载时间更长？**

原图是作者上传的原始分辨率文件，可能比右键另存为得到的 `master1200` 大很多。例如 `150315639` 的 21 张原图合计约 47 MB。扩展已经使用 6 张并发，但总时间仍受带宽限制。

**想改回较小的 `master1200` 怎么办？**

把 `content.js` 中的 `page?.urls?.original || page?.urls?.regular` 改成 `page?.urls?.regular || page?.urls?.original`，然后重新加载扩展。一般不需要这样做。

**支持动图（うごイラ）吗？**

暂不支持。当前版本面向普通插画/漫画作品，动图作品通常只会得到封面图。

## 文件结构

```text
pixiv-batch-downloader/
├─ manifest.json          # Edge 扩展清单（Manifest V3）
├─ background.js          # 下载队列、网络规则、工具栏图标逻辑
├─ content.js             # 作品页识别、页数读取、浮动面板
├─ offscreen.html/js      # 后台抓图并生成 Blob URL
├─ icons/                 # 扩展图标
├─ docs/                  # 预览图
└─ tests/                 # 本地端到端测试
```

## 开发与测试

本地端到端测试需要 Windows、Microsoft Edge 和 Node.js 18+，不依赖 npm 包：

```powershell
node tests/e2e.mjs
# 或
npm test
```

测试会：

- 用本地 HTTPS 服务器模拟 Pixiv 页面、作品接口和图片服务器；
- 校验图片请求必须携带 `Referer: https://www.pixiv.net/`；
- 加载真实扩展，下载 21 页并检查 `150315639_p0...p20.jpg` 全部生成；
- 验证请求的是 `/img-original/` 原图，而不是 `/img-master/` 压缩图；
- 验证多个原图请求确实并发执行；
- 模拟 Pixiv 的 SPA 切换作品，验证面板和页数自动更新；
- 验证取消下载后任务能及时停止；
- 使用严格 CSP 页面验证面板样式正常。

生成截图：

```powershell
$env:E2E_SCREENSHOT='1'
node tests/e2e.mjs
```

测试使用 `tests/fixtures/localhost-pixiv.pfx` 自签名证书，仅用于本地 `www.pixiv.net` / `i.pximg.net` 的 HTTPS 模拟，不包含任何线上服务密钥。

本版本已在 Microsoft Edge 158 上，对真实的 `https://www.pixiv.net/artworks/150315639` 实测：21 张原图全部下载成功，文件名为 `150315639_p0.png` 至 `150315639_p20.png`，合计约 47.2 MB。

## 免责声明

请仅下载你有权保存的内容，并遵守 Pixiv 的服务条款及当地法律。请尊重画师，不要将下载内容用于未经授权的传播或商业用途。
