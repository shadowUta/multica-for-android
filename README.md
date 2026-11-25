# Multica Android 登录预览

版本 0.1.0（versionCode 1），应用 ID `io.github.shadowuta.multica.preview`，目标 Android 16（API 36）。构建包含 arm64-v8a 和 x86_64。预览采用测试签名，可离线启动，发码、验码和账号查询需要联网。

## 安装与测试

1. 下载 AETHERA-14 提供的 APK，核对该议题公布的 SHA-256。用 Android 16 手机打开 APK，按系统提示允许当前文件来源安装应用。已启用 USB 调试时也可运行 `adb install ./multica-android-preview-0.1.0.apk`。
2. 打开「Multica 登录预览」，输入获授权的 Multica 部署的 HTTPS API 源地址，例如 `https://multica.example.com`。使用该部署实际提供移动 API 的域名，填写协议、主机和可选端口。
3. 输入部署中的测试邮箱，点击「发送验证码」。先验证无效码反馈，再输入实际收到的 6 位验证码。登录成功后核对「你的账号」里的名称和邮箱。
4. 强制停止应用后重新打开，核对是否恢复同一账号。已登录时断网再强制停止并打开，确认看到连接失败，联网后点击「重试检查」。
5. 执行「退出登录」后重开，确认回到邮箱登录。通过「更改」切换到另一个已授权的 HTTPS 源后，确认旧账号消失，新服务需要独立登录。

登出删除此设备保存的 Bearer 凭据。服务端会话吊销取决于部署能力。使用不同证书构建的后续版本如需安装同一应用 ID，须先卸载旧预览，卸载会清除其本机数据。

## 构建与回归

- Node 24.19.0、npm 11.17.0、Expo 57.0.26、React Native 0.86.3。
- 使用 JDK 21、Android SDK Platform 36、Build Tools 35.0.0 和 36.0.0、NDK 27.1.12297006 与 CMake 3.22.1。Expo 生成的 Gradle wrapper 固定为 9.3.1。
- 将 `JAVA_HOME` 指向 JDK，将 `ANDROID_HOME` 指向 Android SDK。使用以下命令生成 APK。

```sh
npm ci
npm run typecheck
npm test
npm run prebuild:android
cd android
./gradlew :app:assembleRelease
```

Windows 可在 `android` 中运行 `.\gradlew.bat :app:assembleRelease`。生成物在 `android/app/build/outputs/apk/release/app-release.apk`。Expo 模板为这一预览的 release 变体使用测试签名，并嵌入 Hermes JS bundle。

Windows 上如 Ninja 报文件路径超过 260 字符，将 `GRADLE_USER_HOME` 指向较短的缓存目录后重跑。

自动化测试通过注入 mock transport 和内存存储核对 OTP 请求、失效凭据、网络重试、续签、登出、重定向和源地址隔离。验收记录在 AETHERA-14。把真实邮箱和 OTP 交给获授权的测试部署，在测试记录中省略凭据。

## 协议参考

按固定上游提交对照 `POST /auth/send-code`、`POST /auth/verify-code`、`GET /api/me` 和 `POST /api/auth/refresh`。 [Multica 移动 API](https://github.com/multica-ai/multica/blob/f66e0c5bec74e4aaeb948c65844c40444ba803af/apps/mobile/data/api.ts#L388-L439) · [会话续签](https://github.com/multica-ai/multica/blob/f66e0c5bec74e4aaeb948c65844c40444ba803af/server/internal/handler/session.go)

按 HTTPS 源绑定请求和凭据，并在冷启动时从 SecureStore 读取凭据、向服务校验账号。客户端界面和协议适配均为独立实现。 [Mattermost 多服务端设计](https://github.com/mattermost/react-native-network-client/blob/master/README.md) · [Expo 登录示例](https://docs.expo.dev/router/advanced/authentication/) · [Expo SecureStore](https://github.com/expo/expo/tree/main/packages/expo-secure-store)
