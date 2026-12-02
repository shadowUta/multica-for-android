# Multica Android 预览

当前私有预览版为 **0.4.51（versionCode 68）**，应用 ID 为 `io.github.shadowuta.multica.preview`，面向 Android 16（API 36），包含 arm64-v8a 和 x86_64。APK 沿用预览签名，可从 0.4.50 覆盖安装。成员私信与群聊使用配套自托管服务，真机验收暂缓。[下载与验收材料](https://github.com/shadowUta/multica-for-android/releases/tag/android-preview-0.4.51)

## 成员聊天服务端扩展

要在 Android 预览版中启用「成员聊天」，工作区管理员需要给自托管 Multica OSS 安装配套扩展。它提供双人私信、群成员管理、消息历史和附件收发。服务端在每次读取消息、预览或下载附件时检查会话成员身份，未加入会话的工作区管理员也无法查看内容。Android 0.4.51 继续使用 0.4.47 的服务端扩展。

部署使用固定上游源码构建服务，运行 PostgreSQL 迁移 757，再更新 API 服务。具体命令和双账号验收步骤见安装指南。[下载 0.4.47 服务端扩展](https://github.com/shadowUta/multica-for-android/releases/download/android-preview-0.4.47/member-chat-server-0.4.47.zip) · [安装指南](dev/member-chat/README.md) · [Go 与 SQL 源码](dev/member-chat/overlay/server)

## 新电脑开发

先按指南安装 JDK 21 和 Android SDK 36 工具并设置环境变量。使用已有 GitHub 私库权限克隆，使用 Node 24.19.0 和 npm 11.17.0 从锁文件安装。以下安装命令假设仅连接一台干净的 Android 16 AVD 或测试手机。[Windows 新电脑开发指南](docs/windows-development.md)

```powershell
git -c core.longpaths=true clone https://github.com/shadowUta/multica-for-android.git multica
Set-Location .\multica
git config core.longpaths true
npm.cmd ci
npm.cmd run prebuild:android
.\android\gradlew.bat -p android :app:assembleRelease
adb install .\android\app\build\outputs\apk\release\app-release.apk
adb shell am start -n io.github.shadowuta.multica.preview/.MainActivity
```

## 安装与测试

1. 下载 0.4.51 APK，核对 SHA-256 为 `ee087c07dba24d9cf9a5347a491038b8ffaadf4c5fddeebc9e9f50aba1724e16`。使用 Android 文件管理器打开 APK，或执行 `adb install -r ./multica-android-preview-0.4.51.apk` 覆盖安装。[下载私有预览 APK](https://github.com/shadowUta/multica-for-android/releases/download/android-preview-0.4.51/multica-android-preview-0.4.51.apk)
2. 打开「Multica Android 预览」。首次登录时输入获授权的 Multica 部署的 HTTPS API 源地址，例如 `https://multica.example.com`。使用该部署实际提供移动 API 的域名，填写协议、主机和可选端口。
3. 输入部署中的测试邮箱，点击「发送验证码」。如果发码响应丢失或限流，可点击「输入已收到的验证码」并使用该邮箱收到的 6 位验证码。修改邮箱后确认旧验证码输入已清空。登录成功后核对「你的账号」里的名称和邮箱。
4. 强制停止应用后重新打开，核对是否恢复同一账号。已登录时断网再强制停止并打开，确认看到连接失败，联网后点击「重试检查」。
5. 执行「退出登录」后重开，确认回到邮箱登录。通过「更改」切换到另一个已授权的 HTTPS 源后，确认旧账号消失，新服务需要独立登录。

登出删除此设备保存的 Bearer 凭据。服务端会话吊销取决于部署能力。使用不同证书构建的后续版本如需安装同一应用 ID，须先卸载旧预览，卸载会清除其本机数据。

## 跨网络真机验收

1. 在获授权的工作区准备一台已注册在线的电脑和一个验收期间保持固定绑定的专用智能体。手机关闭 Wi-Fi 使用蜂窝网络，电脑接入独立网络。覆盖安装后冷启动，确认旧版的账号仍能恢复。
2. 在「工作区管理 → 切换工作区」选中目标工作区，在「运行设备」展开一行以核对目标 Runtime ID、在线状态、最近心跳和绑定智能体。从顶部菜单进入「议题」，打开一个未指派、无阻塞的测试议题，在确认区核对工作区、议题、智能体和设备后提交一次。
3. 对含唯一无害标识的议题分别执行成功与受控失败。观察排队、领取、运行、终态和输出，核对服务端 run 的 Runtime ID，并在目标电脑的 daemon 日志找到同一 run 的领取、启动、结束记录。记录 UTC 时间及 workspace、issue、agent、run、Runtime ID。若可用另一台在线设备，核对它没有领取该 run。
4. 分别模拟手机断网并恢复、电脑 daemon 离线、确认按钮双击、响应丢失后重开应用，以及服务端撤销工作区、Runtime 分享或智能体调用权限。检查恢复后是否出现重复 run、旧数据是否清除、未知关联或绑定变化是否标明。在隔离测试环境执行双端并发与改绑竞态，并保留脱敏的服务端任务计数。

## 项目管理

从侧栏进入「项目」。目录可以按名称搜索，也可以在「当前项目」与「已归档」之间切换。有创建权限的成员可点「新建项目」，填写名称、说明、负责人、状态、优先级和日期，并选择可见范围。打开项目后，「项目设置」可修改这些字段，「项目成员」可查看授权名单。私有项目仅对获授权的成员可见，有管理权限的人可以添加或移除成员。部署需要开放相应的私有项目能力。

离开表单后，在同一账号和工作区重新打开可继续编辑。保存时如果项目已被其他人修改，先核对服务端的新值和自己的草稿。创建时若连接中断，可核对已有项目再决定下一步。归档会将项目移出当前目录并保留已有议题。要重新使用它，在「已归档」打开项目，进入「项目设置」并确认恢复。归档时暂停的自动化需手动启用。

## 议题、讨论与聊天

在工作区或项目内新建议题，或在议题详情选择「编辑议题」修改标题、描述、优先级、项目和负责人。切换页面后可继续编辑本机草稿。如果其他人同时修改了议题，可逐字段对照最新内容，保留、采用或手动合并后再提交。「更改议题状态」会显示目标状态及交接信息。

在讨论中点「写评论」或某条评论的「回复」，输入正文后预览将回复的对象及可能被唤起的智能体，再确认发送。离线或丢失响应时可以在原讨论中按原编号查回执。草稿和发送记录按服务、账号、工作区和议题隔离。

从侧栏进入「成员聊天」可以向其他工作区成员发私信，或建群讨论。文字和附件按会话成员关系授权。群主可以增减成员，离群后会话及其附件停止对该成员开放。[成员聊天使用说明](docs/member-chat.md) · [配套服务端安装说明](dev/member-chat/README.md)

从侧栏进入「智能体聊天」选择自己的会话，或点「新建会话」选择可调用的智能体。会话支持发送文字、多个附件，以及结果不明时按原消息编号核对或重试。[聊天回执说明](docs/chat-delivery.md)

## 附件收发、预览与下载

在「附件与关联」中选择议题文件，或在聊天输入框右侧点「＋」，再从下方工具栏选择「附件」。一次最多选择 16 个文件，单文件上限为 100 MiB。发送后，收件人在议题或消息中点文件名即可预览，点「下载」可通过 Android 系统文件选择器保存独立副本。

点消息里的文件名可直接查看 JPEG、PNG、GIF 动图，或播放 Android 能解码的 MP4 视频。扩展名为 `.img` 的附件如果包含可解码的图片，也能直接查看。图片与 GIF 在全屏页中打开，可双指缩放、双击放大、拖动或一键复位。视频支持暂停、跳转和 0.5× 到 2× 倍速。系统返回会回到之前的消息或议题。预览时先将文件读入应用专用的临时空间，关闭预览后清理。只有点「下载」并选好位置才会保存独立副本。

应用内还可阅读文本、JSON 和分页 PDF。DOCX 按段落显示，XLSX 可切换工作表，PPTX 按幻灯片阅读文字。

固定 OSS 版本的私聊文件和私聊会话原有不同的服务端访问控制。自托管部署需采用私聊文件授权修复。连接到尚未声明修复的服务时，应用在上传前提示文件可能被工作区其他成员读取，并让发送者确认文件适合工作区共享。[自托管修复与部署说明](dev/server-patches/README.md)

## 文档、自动化和管理

在「团队」点「新建智能体」，选择运行设备，填写名称、描述和工作指令。从所选运行设备提供的下拉选项中选择模型，再选择该模型支持的思考深度。也可按提供商支持的方式使用默认值，旧智能体仅编辑其他配置时保留原值。并发任务上限可设为 1 到 50。[设备模型目录与验收](dev/agent-model-catalog.md)Qoder Cloud 需要在桌面端完成专属绑定，模型由绑定的智能体管理。新建智能体的调用范围默认为私有。打开已有智能体的「智能体配置」，可以查看当前调用范围。智能体所有者、工作区所有者和管理员可以编辑常规配置，保存后应用会回读服务上的实际值。[智能体配置验收记录](dev/agent-settings-evidence.json)

固定版本的自托管 OSS 需在 API 服务设置 `FF_DOCS_V1=true` 并重启以启用文档。侧栏「文档」按文件夹和文档分行显示。点文件夹进入，点上方路径可回到任意上级。在当前目录可新建文档或文件夹，点条目右侧的「⋮」可改名、移动，或在具备权限时删除。删除文档会一并删除版本历史，文件夹清空后可删除。打开文档可以编辑正文或按原文局部替换。支持协作的部署通过短期票据连接文档服务；服务使用修订保存时，客户端保留冲突草稿供对照合并。

议题详情的「议题工具」展示关联 PR 与检查结果、快捷操作及议题唤醒。侧栏「自动化」支持建立、编辑、暂停和运行 Autopilot，查阅运行历史及重放投递。「工作区管理」以两列图标卡片显示成员与角色、小队、Skill、代码集成，以及切换和添加工作区的入口。打开小队后，点成员卡可查看分工；有管理权限的账号可修改分工或确认移出成员。[隔离服务验收](dev/advanced-oss.md)

在收件箱中可按议题或全部标记已读。要在后台接收提醒，请选择「开启后台通知」并允许 Android 通知权限。已开启的工作区会显示连接通知。锁屏提醒隐藏正文，强制停止或重启后可重新打开工作区恢复接收。

## 派发与运行记录

- 创建时可选项目；确认页会提示项目工作流可能自动指派或启动任务。创建成功后进入新议题。
- 创建结果未知时，重新打开新建页可分页查找该账号在当前工作区的候选议题，也可输入议题编号补查。候选描述可以与提交时不同，请按编号核对后确认。查询不完整时保留待核对记录。完整查询无候选且管理员确认旧请求已结束、未创建时，可以结束本机记录。

- 确认提交前会回读议题和运行历史，验证 Runtime 的所有权或分享状态、智能体调用权限、设备在线及绑定，调用服务端预检，并再次核对议题版本。写入携带 `expected_revision`，Android 禁止网络层重发派发请求。设备归属会随上游排队期间改绑而变化，需以运行记录和 daemon 日志核对。
- 单设备提交先写入按 HTTPS 源、账号、工作区和议题分隔的加密记录。结果未知时保留目标、修订号和运行历史基线，同一修订号暂停再次派发。原目标失效时，在电脑端核对议题指派、运行历史和候选 Runtime。请管理员确认旧请求已结束，或确认部署会原子拒绝旧修订号，再在网页或桌面端只改标题并保存。刷新后，若议题版本已推进、仍未指派、无活动任务且运行历史相符，可点「已核对，结束旧尝试」，再按当前版本选目标并确认。结束只更新本机记录，各次结果未知的目标会保留供后续核对。
- 旧请求仍无法核实时，请管理员继续检查该议题的运行记录。可返回议题列表，用新议题验证独立的测试任务。出现新运行或历史不完整时，应用会继续暂停对原议题的派发。
- 符合上游写入前拒绝契约的响应会显示可操作的原因，例如智能体已归档、已不在工作区或当前账号无调用权限，可重新选择目标。格式或归属不明的响应，以及 0.2.0 中仅凭 HTTP 状态记录的拒绝，按待核对处理。
- 在服务器未返回确定 run ID 的部署中，有唯一且匹配发起账号的新增记录时显示「可能关联」。结果页显示运行记录的独立 Runtime ID、状态、失败原因和输出。前台 WSS 事件触发 HTTP 回读，定时刷新在事件不可用时补充同步；回到前台立即重新同步。
- 在运行详情可以取消或重新运行。提交前会显示操作影响，结果可在运行历史核对。取消、重跑及重复提交已连接隔离的 OSS 服务和 PostgreSQL 验证。手机蜂窝网络到另一网络上真实设备的派发留待真机验收。[运行与收件箱联调记录](dev/advanced-oss.md)

## Android 界面

团队、项目、搜索结果和成员会话使用图标卡片。标题下方显示设备状态、项目说明或会话人数等信息。成员会话支持按成员名或群名搜索。聊天记录按本地日期显示时间，每天第一条可见消息保留完整日期，当天后续消息仅显示时分。

登录后进入主页，查看当前工作区的最近收件和未读数。点「编辑快捷卡片」，拖动右侧把手调整顺序，点红色减号移除入口，也可以从下方添加入口。TalkBack 用户可通过「前移」「后移」调整位置。顺序按账号和工作区保存在本机。从其他页面逐级返回会回到主页，账号设置可从侧栏进入。打开「工作区管理」即可切换或创建工作区。议题列表按工作区状态目录的顺序分组；工作区的自定义状态各自成组。选择「状态」可对服务端的所有匹配结果按状态筛选，筛选可和标题搜索一起使用。

导航和常用登录操作使用 Lucide React Native 1.82.0 的按图标导入，搭配 Expo 57 指定的 react-native-svg 15.15.4。图标随 APK 打包，运行时无需联网获取。APK 的 `assets/icon-notices/` 保留 Lucide ISC、Feather MIT、SVG MIT 及相关依赖声明。 [Lucide React Native](https://lucide.dev/guide/react-native)

项目测试预览跟随系统明暗模式。服务地址、验证码和会话恢复页面使用安全区与可滚动表单，窄屏和键盘压缩视口会减少外边距。系统返回可退出服务编辑或验证码步骤。

窄屏上从左边缘向右滑，或点顶部菜单，都可展开侧栏。Android 使用系统手势导航时，可以从左边缘中段起滑。遮罩、关闭按钮和系统返回都可关闭抽屉。议题详情单独显示，返回后保留搜索、页码和列表位置。宽屏可常驻或收起侧栏。扣除侧栏和安全区后，空间足够时同时显示议题列表和详情，大字号会提高双栏所需宽度。调整窗口后继续显示已选议题或运行详情。[Android 列表与详情布局](https://developer.android.com/develop/ui/views/layout/canonical-layouts#list-detail)

真机焦点验收可用物理键盘 Tab 将焦点放到「账号与设置」，然后缩窄窗口，确认顶部菜单接续焦点。恢复宽屏，在搜索框聚焦后重复，确认搜索框继续接收输入。开启 TalkBack 后对侧栏内外分别复测，并在放大系统字体触发侧栏收起时核对当前议题和运行详情。反复折叠、展开和切换工作区时也可核对焦点。

验证 Android 字号时，可在约 1040 dp 的可用宽度、100% 字号及默认侧栏状态下打开一条运行记录。直接拉下快捷设置，把字号升至 200% 再收起面板，检查侧栏收起、原运行仍显示。调回 100% 后检查侧栏恢复。也可在系统设置调整字号后返回、在同一进程重建 Activity，以及冷启动后重新进入工作区，确认布局采用当时的系统字号。同一登录会话内重建 Activity 会恢复当前工作区、议题及运行。 [Android 快捷设置中的字号](https://support.google.com/accessibility/android/answer/11183305)

独立实现的 React Native 界面参考 Multica Mobile 的中性色层级、反色主按钮、次级操作、输入框和错误状态。Android 控件尺寸、布局及交互按本项目调整。 [主题](https://github.com/multica-ai/multica/blob/aa1fa4ba08bb45d462d4b97b51345a930ac1168a/apps/mobile/global.css) · [按钮](https://github.com/multica-ai/multica/blob/aa1fa4ba08bb45d462d4b97b51345a930ac1168a/apps/mobile/components/ui/button.tsx) · [输入框](https://github.com/multica-ai/multica/blob/aa1fa4ba08bb45d462d4b97b51345a930ac1168a/apps/mobile/components/ui/input.tsx) · [上游许可](https://github.com/multica-ai/multica/blob/aa1fa4ba08bb45d462d4b97b51345a930ac1168a/LICENSE)

在竖屏打开一条带多行输出的运行，从 100% 切换到 200% 再切回，检查标题、状态、时间、输出和返回控件。在输出中段和末尾分别重复切换，确认中段保留正在阅读的段落，末尾保持可见。保持应用在前台以及从系统设置返回各复测一次，再以 200% 冷启动进入同一运行作对照。Android 使用系统的 SP 换算，输出可继续滚动和选择。 [Android 非线性字体缩放](https://developer.android.com/about/versions/14/features#non-linear-font-scaling)

## 协议参考

按固定上游提交对照 `POST /auth/send-code`、`POST /auth/verify-code`、`GET /api/me` 和 `POST /api/auth/refresh`。 [Multica 移动 API](https://github.com/multica-ai/multica/blob/f66e0c5bec74e4aaeb948c65844c40444ba803af/apps/mobile/data/api.ts#L388-L439) · [会话续签](https://github.com/multica-ai/multica/blob/f66e0c5bec74e4aaeb948c65844c40444ba803af/server/internal/handler/session.go)

工作区、设备、智能体、议题、派发和运行输出沿用该提交的用户 API，并用工作区 slug 限定作用域。WebSocket 在认证完成后处理刷新信号。Android 构建在原生层关闭 WebSocket 握手重定向以保持凭据源隔离。 [服务端路由](https://github.com/multica-ai/multica/blob/f66e0c5bec74e4aaeb948c65844c40444ba803af/server/cmd/server/router.go) · [派发预检](https://github.com/multica-ai/multica/blob/f66e0c5bec74e4aaeb948c65844c40444ba803af/server/internal/handler/issue_trigger.go) · [移动 WebSocket 协议](https://github.com/multica-ai/multica/blob/f66e0c5bec74e4aaeb948c65844c40444ba803af/apps/mobile/data/realtime/ws-client.ts)

派发拒绝按指派校验和修订冲突响应识别，运行核对使用活动任务和完整运行历史接口。固定上游会在更新锁定行时原子校验 `expected_revision`，具体部署能否提供此保证需由其管理员确认。 [指派校验](https://github.com/multica-ai/multica/blob/f66e0c5bec74e4aaeb948c65844c40444ba803af/server/internal/handler/issue.go#L4350-L4360) · [原子修订号校验](https://github.com/multica-ai/multica/blob/f66e0c5bec74e4aaeb948c65844c40444ba803af/server/pkg/db/queries/issue.sql#L282-L297) · [修订冲突响应](https://github.com/multica-ai/multica/blob/f66e0c5bec74e4aaeb948c65844c40444ba803af/server/internal/handler/handler.go#L653-L662)

按 HTTPS 源绑定请求和凭据，并在冷启动时从 SecureStore 读取凭据、向服务校验账号。客户端界面和协议适配均为独立实现。 [Mattermost 多服务端设计](https://github.com/mattermost/react-native-network-client/blob/master/README.md) · [Expo 登录示例](https://docs.expo.dev/router/advanced/authentication/) · [Expo SecureStore](https://github.com/expo/expo/tree/main/packages/expo-secure-store)
