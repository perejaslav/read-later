# Roadmap

后续想法，记录于 2026-11-09，尚未开始实现。

## 1. 本地归档：把读过的网页（含视频）存到自己电脑上

方向：Read Later 从“稍后读的链接列表”扩展为“个人本地网页存档”。

- 网页存哪种格式，待定：
  - 原样式：单文件 HTML（参考 SingleFile，内联 CSS、图片、字体）。还原度高，但体积大，广告、弹窗、侧栏也一起存下来。
  - 仅 Markdown：用 Mozilla Readability 提取正文，再用 Turndown 转成 Markdown，图片存为本地文件。体积小，便于搜索、同步、用其他工具打开，但会丢掉表格、公式、代码高亮、嵌入内容等部分排版。
  - 倾向：以 Markdown 为主，阅读时用扩展自带的阅读样式渲染，参考 Safari 阅读器（正文限宽约 65–75 字符、衬线/无衬线可选、行高宽松、浅色/深色/护眼主题、图片居中自适应）。原样式 HTML 作为可选项，用于提取效果差的页面。
  - 提取失败的判断：正文过短，或丢图比例过高时，提示改存原样式。
- 视频：`<video>` 直链可以直接下载；YouTube、Bilibili 等流媒体（HLS/DASH、加密、分片）扩展内很难可靠下载，需要借助本地程序（Native Messaging 调用 `yt-dlp`）。
- 存在哪里、怎么存、怎么访问，待定：
  - 本地文件夹（倾向）：扩展只能直接写入下载目录或浏览器私有存储（OPFS）；要写入任意文件夹，用 File System Access API 在扩展页面授权一次目录，或交给本地程序（Native Messaging）。若选中的文件夹在 iCloud Drive 或 Dropbox 里，同步交给它们，占用的是自己的网盘空间，不需要服务器。
  - 目录结构：每篇一个文件夹，如 `2026/11/<标题>-<短 id>/index.md` 加 `images/`，另有一个索引文件（JSON 或 SQLite）记录 URL、标题、标签、保存时间、阅读位置。纯文件便于长期保存，不依赖本扩展。
  - 访问：桌面端在 Archive 页里读取授权目录，用阅读样式渲染；iOS 端通过“文件”App、Obsidian 等直接打开 Markdown。以后如做 iOS App，可直接读同一个 iCloud Drive 文件夹。
  - 自建服务器或对象存储（如 Cloudflare R2、S3）：可做网页端访问和全文搜索，但需要账号、费用和维护，放到以后。
  - CloudKit：所谓“开发者 1PB”是公共数据库的总上限，按活跃用户数逐步增加，而且公共数据库对 App 的所有用户可读，不适合存私人内容；私有数据库占用的是每个用户自己的 iCloud 空间，不占开发者的。Chrome 扩展里要用 CloudKit JS 并登录 Apple ID，不如直接写 iCloud Drive 文件夹简单。
- 风险：页面体积大、视频占空间、站点版权与服务条款；建议默认只存网页，视频按需手动开启。

## 2. Vimium C 集成：用 `S` 作为保存快捷键

- Vimium C 支持通过 `map` 把按键映射到向其他扩展发送消息（`sendToExtension` 命令，需填写本扩展 ID）；本扩展需在 `chrome.runtime.onMessageExternal` 中接收并执行保存当前标签页。
- 在 Options 中给出可复制的 Vimium C 映射配置。
- 同时保留 Chrome 自带的 `commands` 快捷键，作为未安装 Vimium C 时的入口。

## 3. 视频播放位置的精准记录和复位

参考 [igrigorik/videospeed](https://github.com/igrigorik/videospeed)。现状：`content/pagePosition.js` 只取页面第一个 `<video>`，恢复时直接设置 `currentTime`，对以下情况不可靠：

- 多个视频、Shadow DOM 中的视频、iframe 内的视频（videospeed 会遍历 shadow root 并用 `MutationObserver` 监听后续插入的视频）。
- 视频尚未加载元数据时设置 `currentTime` 会失效：应等待 `loadedmetadata` / `canplay` 后再跳转，并在站点播放器重置进度后再次校正。
- 播放器在 SPA 中被替换（YouTube 切换视频）：需按 URL 或视频 `src` 匹配，只恢复同一个视频。
- 选取“主视频”：优先正在播放、尺寸最大或时长最长的那个。
- 同时恢复倍速，并防止站点把倍速改回 1x（videospeed 的做法）。

## 4. 网页滚动位置：随窗口大小动态校准

现状：按 `top / 文档总高度` 的比例换算。窗口宽度变化会导致重排，正文前后内容（头图、侧栏、评论、懒加载）高度变化不成比例，比例换算会偏离读者保存时的位置。

思路：

- 保存时记录“锚点”：视口顶部附近的元素（CSS 选择器或文本片段，可参考 Chrome 的 Scroll to Text Fragment `#:~:text=`），以及该元素相对视口顶部的偏移。
- 恢复时优先滚动到锚点元素，再加偏移；找不到锚点时退回比例换算。
- 等待页面稳定（图片、懒加载、字体）后再定位，并在短时间内 `ResizeObserver` 监听文档高度变化做二次校正；用户主动滚动后停止校正。
- 同时记录保存时的窗口宽高，便于判断是否需要校准。
