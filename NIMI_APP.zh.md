# asbplayer 字幕精听工坊

asbplayer 是一款面向 Nimi 桌面端与 Hosted Web 的本地优先音视频字幕精听与生词采句工坊。你可以完全离线打开本地音视频与 `.srt`、`.ass`、`.vtt` 或内嵌字幕，逐句精听跳转、结合上下文采句，使用 Nimi AI 字幕精讲深入解析语法、习语与语境，按需为本地音视频生成带时间轴的 AI 字幕，并将精选生词卡组持久化到你的 Nimi PC。

## 快速上手

1. 将本地音视频文件与 `.srt`、`.ass` 或 `.vtt` 字幕文件直接拖入窗口，或点击首页链接选择本地文件。
2. 无需登录、无需启动 AnkiConnect，在**访客预览模式**下即可完整使用本地播放、字幕跳转、采句历史、本地音视频切片与 `.srt` 导出。
3. 点击顶栏的 **Nimi AI 精听工坊** 按钮（或字幕行旁的 AI 精讲操作），即可对当前/选中字幕进行语法、习语、语气与文化背景解析并生成结构化双语学习卡片、调用可选 AI 语音转写生成时间轴字幕，或将生词卡组同步至 Nimi PC；仅在需要时才会滑出 Nimi Center 引导连接与选模。

## 模型配置

所有模型路由与凭据均由你 Nimi PC 上的 Nimi Center 托管，本应用不会收集或保存任何第三方模型 API Key：

- **AI 字幕精讲（`tutor`，AI 精讲必选）：** 结合前后字幕上下文解析当前/选中台词的语法、习语、语域/声调与文化 nuance，并生成双语学习笔记与生词卡片字段。
- **AI 语音转写字幕（`transcribe`，可选）：** 调用 Nimi Runtime 语音转写能力，直接将本地音频或视频转写为带时间戳的 `.srt` 字幕并自动载入播放器。未配置时不影响本地字幕播放与 AI 精讲。
- **可选 AnkiConnect：** 完整保留上游设置中的 AnkiConnect 导出能力，离线或未运行 Anki 时保持安静不报错。

## 数据处理与存储

- **访客预览模式（未连接 Nimi）：** 采句卡片与 AI 精讲笔记保存在隔离的浏览器本地访客区（`asbplayer-nimi-guest-cards-v1`），**不会同步到 Nimi PC**；本地音视频播放与浏览器采句历史均留在本地。
- **已连接 Nimi PC 模式：** 精选生词卡片与卡组保存在 Nimi PC Runtime 托管存储（`asbplayer/v1/mined-cards.json`），可选的卡片音频/截图附件保存在托管资源分区（`asbplayer/v1/assets/...`）。
- **显式导入访客卡片：** 登录连接 Nimi PC 时，若检测到非空访客卡片，应用会显式询问一次**导入到当前 Nimi 卡组**或**丢弃访客草稿**，绝不静默合并。
- **退出、撤权与切换账号：** 立即中止在途的 AI 精讲流与语音转写任务，并清空已登录的内存卡片缓存。

## 已知限制

- **本地视频不会上传至云端或托管存储：** 仅采句文本、AI 笔记与你显式附带的卡片切片/截图会写入 Nimi PC 托管存储，原始音视频文件始终保留在本地磁盘。
- **AI 转写文件格式与体积：** 可选 AI 语音转写需使用 Nimi Runtime 支持的音视频 MIME 类型且在单个 Artifact 大小限制内；超长高清视频建议先提取音轨后转写。
- **桌面端与网页端存储分区独立：** Desktop（`managed-web`）与 Hosted Web（`web`）在 Runtime 中拥有独立存储分区，跨端迁移可通过卡组 JSON / TSV / SRT 显式导出导入。
- **断线状态透明：** 若会话中途与 Nimi PC 断开，未确认写入的卡片更改会保留并明确标注为未同步，不会误报已保存到 Nimi PC。

## 帮助与源码

- Nimi 适配仓库：https://github.com/nimiplatform/asbplayer
- 上游开源项目：https://github.com/asbplayer/asbplayer
- 问题反馈与支持：https://github.com/nimiplatform/asbplayer/issues
