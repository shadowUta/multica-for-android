# Multica for Android

在 Android 手机上使用 Multica 工作区。可以从主页查看收件，进入项目看板处理议题，把任务派给在线电脑上的智能体，也可以和工作区成员私聊或建群。使用前需要一个可从手机访问的 Multica HTTPS 服务地址，以及该工作区的账号。

**公开下载版 0.4.51**　[下载 Android APK](https://github.com/shadowUta/multica-for-android/releases/download/android-preview-0.4.51/multica-android-preview-0.4.51.apk) · [版本说明与验收记录](https://github.com/shadowUta/multica-for-android/releases/tag/android-preview-0.4.51)

**源码预览版 0.4.53** 新增 AI 辅助创建智能体、工作区用量看板、MCP 配置和个人 API Token 管理。文档历史、议题交付文件、工作区插件和运行设备管理也可以在手机上操作。[功能入口与服务要求](docs/desktop-parity.md)

## 安装与登录

1. 在手机上下载并打开 APK。已安装 0.4.50 预览版的用户可直接覆盖安装，保留登录状态。
2. 打开「Multica Android 预览」，输入管理员提供的 HTTPS API 地址，例如 `https://multica.example.com`。
3. 输入工作区账号的邮箱并填写收到的 6 位验证码。0.4.53 也可以打开服务的登录网页，按网页提示完成登录。登录后从主页进入收件箱或项目。要添加或切换工作区，打开侧栏中的「工作区管理」。

安装包最低要求 Android 7.0（API 24），目标为 Android 16（API 36），支持 `arm64-v8a` 和 `x86_64`。本版在 Android 16 模拟器上验证了覆盖安装、项目授权、归档恢复和深色大字号界面。旧版 Android 兼容性与跨网络真机派发仍待实测。

<details>
<summary>校验安装包</summary>

公开下载的 0.4.51 包名为 `io.github.shadowuta.multica.preview`，版本码为 `68`。可在 Windows PowerShell 中核对文件的 SHA-256，预期值为 `ee087c07dba24d9cf9a5347a491038b8ffaadf4c5fddeebc9e9f50aba1724e16`。

```powershell
Get-FileHash .\multica-android-preview-0.4.51.apk -Algorithm SHA256
```

</details>

## 界面预览

| 主页与快捷卡片 | 项目目录 | 项目设置 · 深色大字号 |
| --- | --- | --- |
| <img src="docs/screenshots/home.png" width="210" alt="主页显示未读数、收件箱入口和自定义快捷卡片"> | <img src="docs/screenshots/projects.png" width="210" alt="按名称搜索项目，切换当前项目与归档列表"> | <img src="docs/screenshots/project-settings-dark.png" width="210" alt="深色模式下使用 1.5 倍系统字号编辑项目设置"> |

## 工作区功能

| 入口 | 可以做什么 |
| --- | --- |
| 主页与收件箱 | 查看未读提醒，按议题或全部标为已读。主页快捷卡片支持添加、拖动排序和移除。 |
| 项目与议题 | 新建项目，设置负责人、日期和可见范围，管理项目成员。用列表或看板跟进议题，编辑、评论或回复。项目可归档，恢复后保留原有议题。 |
| 团队与运行 | 配置智能体，从设备提供的选项中选择模型和思考深度。派发前核对目标设备，运行后查看状态、输出和失败原因。 |
| 聊天与附件 | 与智能体对话，或通过成员聊天扩展发私信、建群。点输入框旁的「＋」发送附件，点文件名全屏预览，点「下载」选择保存位置。 |
| 文档与工作区管理 | 按文件夹浏览、创建、编辑、移动和删除文档。管理成员、小队分工、Skill 和代码集成。 |
| 自动化 | 创建、编辑、暂停或运行 Autopilot，查看运行历史。 |

图片和 GIF 可双指缩放，MP4 视频支持暂停、跳转和 0.5× 至 2× 播放。文本、JSON、PDF 和常见 Office 文档也可在应用内阅读。单条聊天消息最多附 16 个文件，每个文件上限为 100 MiB。[成员聊天使用说明](docs/member-chat.md)

## 自托管服务配置

| 功能 | 管理员需要准备什么 |
| --- | --- |
| 成员私信与群聊 | Android 0.4.51 使用 0.4.47 成员聊天扩展。按指南在适配的 Multica OSS 提交上应用补丁，执行 PostgreSQL 迁移 757，再更新所有 API 副本。服务端在读取消息、预览和下载附件时核对会话成员身份。[下载扩展](https://github.com/shadowUta/multica-for-android/releases/download/android-preview-0.4.47/member-chat-server-0.4.47.zip) · [部署步骤](dev/member-chat/README.md) |
| 智能体私聊附件 | 在适配的 OSS 版本上应用会话文件授权补丁，并使用私有文件存储。服务未声明此权限保护时，应用会在上传前提示文件可能被工作区其他成员读取。[补丁与部署说明](dev/server-patches/README.md) |
| 工作区文档 | 在适配的 OSS 版本上设置 `FF_DOCS_V1=true` 并重启 API 服务。实时协作还需要部署文档协作服务。[文档与协作验证](dev/advanced-oss.md) |

## 从源码运行

项目使用 React Native 和 Expo。以下命令适用于 Windows PowerShell。先准备 Node.js 24.19.0、npm 11.17.0、JDK 21 和 Android SDK 36，设置好 `JAVA_HOME` 与 `ANDROID_HOME`。[Windows 工具链与模拟器配置](docs/windows-development.md)

```powershell
git -c core.longpaths=true clone https://github.com/shadowUta/multica-for-android.git multica
Set-Location .\multica
git config core.longpaths true
npm.cmd ci
npm.cmd run prebuild:android
.\android\gradlew.bat -p android :app:assembleRelease
```

构建产物位于 `android/app/build/outputs/apk/release/app-release.apk`。连接一台模拟器后可用 `adb install .\android\app\build\outputs\apk\release\app-release.apk` 安装。本地构建默认使用测试签名，覆盖安装需要与已有安装包使用相同的签名证书。

运行 `npm.cmd run typecheck`、`npm.cmd test` 和 `npm.cmd run test:ui`，可分别执行类型检查、逻辑测试和界面测试。关于运行记录、聊天发送回执和设备模型选择，可查阅对应文档。[运行记录](docs/team-runs.md) · [聊天回执](docs/chat-delivery.md) · [模型目录](dev/agent-model-catalog.md)

## 上游与第三方声明

本客户端独立实现 Android 界面和协议适配，界面设计参考 Multica Mobile。APK 的 `assets/icon-notices/` 和 `assets/markdown-notices/` 随包保留 Lucide、Feather、React Native SVG 及 Markdown 相关依赖的许可声明。[Multica 上游项目](https://github.com/multica-ai/multica) · [参考版本的上游许可](https://github.com/multica-ai/multica/blob/aa1fa4ba08bb45d462d4b97b51345a930ac1168a/LICENSE) · [第三方声明打包配置](plugins/withIconNotices.cjs)
