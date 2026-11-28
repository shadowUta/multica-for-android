# Multica Android 预览

版本 0.4.24（versionCode 41），应用 ID `io.github.shadowuta.multica.preview`，目标 Android 16（API 36）。构建包含 arm64-v8a 和 x86_64。预览采用测试签名，可离线启动。登录、项目与议题读取、创建、派发及状态同步需要能访问 Multica 服务。

评论、回复和状态工作流提供只读预览。固定 OSS 在提交时允许共享访客发评，尚无成员限定的写入契约。隔离验收构建使用 `EXPO_PUBLIC_AETHERA35_COMMENT_ORIGIN` 与 `EXPO_PUBLIC_AETHERA35_COMMENT_WORKSPACE` 绑定获准的 HTTPS 回环地址和工作区 ID，供原账号在同一议题核对 0.4.17 的待确认回执。

## 安装与测试

1. 下载 AETHERA-57 提供的 APK，核对该议题公布的 SHA-256。用 Android 16 手机打开 APK，按系统提示允许当前文件来源安装应用。已启用 USB 调试时也可运行 `adb install -r ./multica-android-preview-0.4.24.apk`。从使用相同测试证书的旧包升级时直接覆盖安装，以保留本机数据。
2. 打开「Multica Android 预览」。首次登录时输入获授权的 Multica 部署的 HTTPS API 源地址，例如 `https://multica.example.com`。使用该部署实际提供移动 API 的域名，填写协议、主机和可选端口。
3. 输入部署中的测试邮箱，点击「发送验证码」。如果发码响应丢失或限流，可点击「输入已收到的验证码」并使用该邮箱收到的 6 位验证码。修改邮箱后确认旧验证码输入已清空。登录成功后核对「你的账号」里的名称和邮箱。
4. 强制停止应用后重新打开，核对是否恢复同一账号。已登录时断网再强制停止并打开，确认看到连接失败，联网后点击「重试检查」。
5. 执行「退出登录」后重开，确认回到邮箱登录。通过「更改」切换到另一个已授权的 HTTPS 源后，确认旧账号消失，新服务需要独立登录。

登出删除此设备保存的 Bearer 凭据。服务端会话吊销取决于部署能力。使用不同证书构建的后续版本如需安装同一应用 ID，须先卸载旧预览，卸载会清除其本机数据。

## 跨网络真机验收

1. 在获授权的工作区准备一台已注册在线的电脑和一个验收期间保持固定绑定的专用智能体。手机关闭 Wi-Fi 使用蜂窝网络，电脑接入独立网络。覆盖安装后冷启动，确认旧版的账号仍能恢复。
2. 在「查看工作区」中选中目标工作区，在「运行设备」展开一行以核对目标 Runtime ID、在线状态、最近心跳和绑定智能体。从顶部菜单进入「议题」，打开一个未指派、无阻塞的测试议题，在确认区核对工作区、议题、智能体和设备后提交一次。
3. 对含唯一无害标识的议题分别执行成功与受控失败。观察排队、领取、运行、终态和输出，核对服务端 run 的 Runtime ID，并在目标电脑的 daemon 日志找到同一 run 的领取、启动、结束记录。记录 UTC 时间及 workspace、issue、agent、run、Runtime ID。若可用另一台在线设备，核对它没有领取该 run。
4. 分别模拟手机断网并恢复、电脑 daemon 离线、确认按钮双击、响应丢失后重开应用，以及服务端撤销工作区、Runtime 分享或智能体调用权限。检查恢复后是否出现重复 run、旧数据是否清除、未知关联或绑定变化是否标明。在隔离测试环境执行双端并发与改绑竞态，并保留脱敏的服务端任务计数。

## 状态流转与讨论预览

- 在议题详情点「预览状态流转」，选择工作区目录中的目标状态。交接接口返回是否交接与接手者。当前服务把运行预览和交接分开计算，未提供可核对的工作流版本，所以预计运行显示为暂不可用。若工作流拒绝了所选状态，可选择其他状态。
- 在讨论点「预览评论」，或从某条讨论点「预览回复」。输入内容后可查看服务预计唤起的智能体。回复预览绑定所选父评论。访客可继续阅读获分享项目的讨论，预览面板会说明角色限制。
- 预览请求前后核对议题修订。暂时断网时可在原面板重新核对访问。若新活动把父评论挤出当前页，客户端在同一议题按评论 ID 核对原线程或具体回复，再恢复原草稿。无法核实时暂停预览，关闭面板、退出应用进程、确认删除或失去权限、切换范围时清除草稿。状态提交、评论发送及回执恢复还需在获准的隔离服务验证。[线程读取](https://github.com/multica-ai/multica/blob/0c5ee1f07d87dc62cc9c6138cef7f7f44a74eb9f/server/internal/handler/comment.go#L337) · [评论预览](https://github.com/multica-ai/multica/blob/0c5ee1f07d87dc62cc9c6138cef7f7f44a74eb9f/server/internal/handler/comment.go#L1545)

## 派发与运行记录

- 在工作区议题页头点「新建议题」，填写标题和可选描述，核对后提交。当前版本支持无项目创建。创建成功后打开详情，符合条件的议题可按原有流程确认派发。项目创建需等服务端在创建时提供禁止自动指派的保证。 [上游创建接口](https://github.com/multica-ai/multica/blob/f66e0c5bec74e4aaeb948c65844c40444ba803af/server/internal/handler/issue.go#L3376)
- 创建结果未知时，重新打开新建页可分页查找该账号在当前工作区的候选议题，也可输入议题编号补查。候选描述可以与提交时不同，请按编号核对后确认。查询不完整时保留待核对记录。完整查询无候选且管理员确认旧请求已结束、未创建时，可以结束本机记录。

- 确认提交前会回读议题和运行历史，验证 Runtime 的所有权或分享状态、智能体调用权限、设备在线及绑定，调用服务端预检，并再次核对议题版本。写入携带 `expected_revision`，Android 禁止网络层重发派发请求。设备归属会随上游排队期间改绑而变化，需以运行记录和 daemon 日志核对。
- 单设备提交先写入按 HTTPS 源、账号、工作区和议题分隔的加密记录。结果未知时保留目标、修订号和运行历史基线，同一修订号暂停再次派发。原目标失效时，在电脑端核对议题指派、运行历史和候选 Runtime。请管理员确认旧请求已结束，或确认部署会原子拒绝旧修订号，再在网页或桌面端只改标题并保存。刷新后，若议题版本已推进、仍未指派、无活动任务且运行历史相符，可点「已核对，结束旧尝试」，再按当前版本选目标并确认。结束只更新本机记录，各次结果未知的目标会保留供后续核对。
- 旧请求仍无法核实时，请管理员继续检查该议题的运行记录。可返回议题列表，用新议题验证独立的测试任务。出现新运行或历史不完整时，应用会继续暂停对原议题的派发。
- 符合上游写入前拒绝契约的响应会显示可操作的原因，例如智能体已归档、已不在工作区或当前账号无调用权限，可重新选择目标。格式或归属不明的响应，以及 0.2.0 中仅凭 HTTP 状态记录的拒绝，按待核对处理。
- 在服务器未返回确定 run ID 的部署中，有唯一且匹配发起账号的新增记录时显示「可能关联」。结果页显示运行记录的独立 Runtime ID、状态、失败原因和输出。前台 WSS 事件触发 HTTP 回读，定时刷新在事件不可用时补充同步；回到前台立即重新同步。
- 本预览用固定上游源码及模拟响应验证。真实部署的 API 字段、角色权限和跨网络运行待联调，取消入口在确认部署和角色支持后开放。

## 构建与回归

- Node 24.19.0、npm 11.17.0、Expo 57.0.26、React Native 0.86.3。
- 使用 JDK 21、Android SDK Platform 36、Build Tools 35.0.0 和 36.0.0、NDK 27.1.12297006 与 CMake 3.22.1。Expo 生成的 Gradle wrapper 固定为 9.3.1。
- 将 `JAVA_HOME` 指向 JDK，将 `ANDROID_HOME` 指向 Android SDK。使用以下命令生成 APK。

```sh
npm ci
npm run typecheck
npm test
npm run test:ui
npm run prebuild:android
cd android
./gradlew :expo-secure-store:testReleaseUnitTest
./gradlew :app:assembleRelease
```

Windows 可在 `android` 中运行 `.\gradlew.bat :app:assembleRelease`。生成物在 `android/app/build/outputs/apk/release/app-release.apk`。Expo 模板为这一预览的 release 变体使用测试签名，并嵌入 Hermes JS bundle。

Windows 上如 Ninja 报文件路径超过 260 字符，将 `GRADLE_USER_HOME` 指向较短的缓存目录后重跑。

`npm ci` 会应用 Android SecureStore 补丁，Expo 从补丁源码构建这个模块。补丁保留 0.1.0 的存储键和加密格式，在确认本机磁盘写入后才允许界面报告登出或切换成功。

自动化测试覆盖 OTP、磁盘提交失败、重启和源地址隔离，也覆盖工作区撤销、派发权限、改绑、请求超时、重复确认和结果关联。把真实邮箱和 OTP 交给获授权的部署，在测试记录中省略凭据。

## Android 界面

登录后的账号、工作区选择和工作区页面共用左上角导航。首次通过「查看工作区」选择工作区，之后可从账号页返回当前工作区，或从侧栏进入任一工作区入口。用「切换工作区」打开选择器，返回时保留当前工作区。议题列表按工作区状态目录的顺序分组；工作区的自定义状态各自成组。选择「状态」可对服务端的所有匹配结果按状态筛选，筛选可和标题搜索一起使用。

导航和常用登录操作使用 Lucide React Native 1.82.0 的按图标导入，搭配 Expo 57 指定的 react-native-svg 15.15.4。图标随 APK 打包，运行时无需联网获取。APK 的 `assets/icon-notices/` 保留 Lucide ISC、Feather MIT、SVG MIT 及相关依赖声明。 [Lucide React Native](https://lucide.dev/guide/react-native)

项目测试预览跟随系统明暗模式。服务地址、验证码和会话恢复页面使用安全区与可滚动表单，窄屏和键盘压缩视口会减少外边距。系统返回可退出服务编辑或验证码步骤。

窄屏顶部菜单打开覆盖式抽屉。遮罩、关闭按钮和系统返回都可关闭抽屉。议题详情单独显示，返回后保留搜索、页码和列表位置。宽屏可常驻或收起侧栏。扣除侧栏和安全区后，空间足够时同时显示议题列表和详情，大字号会提高双栏所需宽度。调整窗口后继续显示已选议题或运行详情。新建议题后续接入议题页顶部的搜索操作区。 [Android 列表与详情布局](https://developer.android.com/develop/ui/views/layout/canonical-layouts#list-detail)

真机焦点验收可用物理键盘 Tab 将焦点放到「账号与设置」，然后缩窄窗口，确认顶部菜单接续焦点。恢复宽屏，在搜索框聚焦后重复，确认搜索框继续接收输入。开启 TalkBack 后对侧栏内外分别复测，并在放大系统字体触发侧栏收起时核对当前议题和运行详情。反复折叠、展开和切换工作区时也可核对焦点。

验证 Android 字号时，可在约 1040 dp 的可用宽度、100% 字号及默认侧栏状态下打开一条运行记录。直接拉下快捷设置，把字号升至 200% 再收起面板，检查侧栏收起、原运行仍显示。调回 100% 后检查侧栏恢复。也可在系统设置调整字号后返回、在同一进程重建 Activity，以及冷启动后重新进入工作区，确认布局采用当时的系统字号。同一登录会话内重建 Activity 会恢复当前工作区、议题及运行。 [Android 快捷设置中的字号](https://support.google.com/accessibility/android/answer/11183305)

独立实现的 React Native 界面参考 Multica Mobile 的中性色层级、反色主按钮、次级操作、输入框和错误状态。Android 控件尺寸、布局及交互按本项目调整。 [主题](https://github.com/multica-ai/multica/blob/aa1fa4ba08bb45d462d4b97b51345a930ac1168a/apps/mobile/global.css) · [按钮](https://github.com/multica-ai/multica/blob/aa1fa4ba08bb45d462d4b97b51345a930ac1168a/apps/mobile/components/ui/button.tsx) · [输入框](https://github.com/multica-ai/multica/blob/aa1fa4ba08bb45d462d4b97b51345a930ac1168a/apps/mobile/components/ui/input.tsx) · [上游许可](https://github.com/multica-ai/multica/blob/aa1fa4ba08bb45d462d4b97b51345a930ac1168a/LICENSE)

在竖屏打开一条带多行输出的运行，从 100% 切换到 200% 再切回，检查标题、状态、时间、输出和返回控件。在输出中段和末尾分别重复切换，确认中段保留正在阅读的段落，末尾保持可见。保持应用在前台以及从系统设置返回各复测一次，再以 200% 冷启动进入同一运行作对照。Android 使用系统的 SP 换算，输出可继续滚动和选择。 [Android 非线性字体缩放](https://developer.android.com/about/versions/14/features#non-linear-font-scaling)

## 协议参考

按固定上游提交对照 `POST /auth/send-code`、`POST /auth/verify-code`、`GET /api/me` 和 `POST /api/auth/refresh`。 [Multica 移动 API](https://github.com/multica-ai/multica/blob/f66e0c5bec74e4aaeb948c65844c40444ba803af/apps/mobile/data/api.ts#L388-L439) · [会话续签](https://github.com/multica-ai/multica/blob/f66e0c5bec74e4aaeb948c65844c40444ba803af/server/internal/handler/session.go)

工作区、设备、智能体、议题、派发和运行输出沿用该提交的用户 API，并用工作区 slug 限定作用域。WebSocket 在认证完成后处理刷新信号。Android 构建在原生层关闭 WebSocket 握手重定向以保持凭据源隔离。 [服务端路由](https://github.com/multica-ai/multica/blob/f66e0c5bec74e4aaeb948c65844c40444ba803af/server/cmd/server/router.go) · [派发预检](https://github.com/multica-ai/multica/blob/f66e0c5bec74e4aaeb948c65844c40444ba803af/server/internal/handler/issue_trigger.go) · [移动 WebSocket 协议](https://github.com/multica-ai/multica/blob/f66e0c5bec74e4aaeb948c65844c40444ba803af/apps/mobile/data/realtime/ws-client.ts)

派发拒绝按指派校验和修订冲突响应识别，运行核对使用活动任务和完整运行历史接口。固定上游会在更新锁定行时原子校验 `expected_revision`，具体部署能否提供此保证需由其管理员确认。 [指派校验](https://github.com/multica-ai/multica/blob/f66e0c5bec74e4aaeb948c65844c40444ba803af/server/internal/handler/issue.go#L4350-L4360) · [原子修订号校验](https://github.com/multica-ai/multica/blob/f66e0c5bec74e4aaeb948c65844c40444ba803af/server/pkg/db/queries/issue.sql#L282-L297) · [修订冲突响应](https://github.com/multica-ai/multica/blob/f66e0c5bec74e4aaeb948c65844c40444ba803af/server/internal/handler/handler.go#L653-L662)

按 HTTPS 源绑定请求和凭据，并在冷启动时从 SecureStore 读取凭据、向服务校验账号。客户端界面和协议适配均为独立实现。 [Mattermost 多服务端设计](https://github.com/mattermost/react-native-network-client/blob/master/README.md) · [Expo 登录示例](https://docs.expo.dev/router/advanced/authentication/) · [Expo SecureStore](https://github.com/expo/expo/tree/main/packages/expo-secure-store)
