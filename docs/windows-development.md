# Windows 新电脑开发指南

应用基线为 Android 0.4.41（versionCode 58，目标 API 36）。私有仓库的默认分支为 `main`。日常改动从当前 `main` 建独立分支，提交到同一个私库并以 `main` 为 PR 目标。历史试装包的源码基线见 [0.4.41 合入提交](https://github.com/shadowUta/multica-for-android/commit/98d36872a4f85f8e1b3b1a10e9e61deb6bbbc6c5)。

## 安装工具

| 用途 | 工具与版本 |
| --- | --- |
| 克隆与开发 | Git for Windows、PowerShell、已有私库权限的 GitHub 账号。HTTPS 可用 Git Credential Manager 或 GitHub CLI 登录。 |
| TypeScript、测试、生成原生工程 | Node **24.19.0**、npm **11.17.0**（见 `.node-version` 和 `package.json`）。锁文件固定 Expo **57.0.26**、React Native **0.86.3**、React **19.2.3**。 |
| 原生构建 | **JDK 21**（0.4.41 验收用 Temurin 21.0.12）、SDK Platform **36**、Build Tools **35.0.0** 和 **36.0.0**、NDK **27.1.12297006**、CMake **3.22.1**。Expo prebuild 生成 Gradle **9.3.1** wrapper，首次构建由 wrapper 下载。SDK 组件可用 Android Studio SDK Manager 安装。 |
| 设备验收 | Platform Tools（ADB 参考版本 **37.0.3**）。模拟器另装 Android Emulator（参考版本 **37.3.10.0**）及 Android 16 / API 36 镜像。Windows x64 选 x86_64 镜像。真机直装只需 ADB 和启用 USB 调试的 Android 设备。 |
| 本地 HTTPS 评论专项 | Python **3.11+**（只用标准库，含 SQLite）和 OpenSSL **1.1.1+**。仅手机专项需要可执行 `adb root` 的独立 AVD，例如 API 36 AOSP x86_64 镜像。 |

新机用已有 GitHub 权限登录。如果采用 GitHub CLI，先运行 `gh auth login --hostname github.com --git-protocol https`、`gh auth setup-git`，再用 `git ls-remote https://github.com/shadowUta/multica-for-android.git refs/heads/main` 验证访问。凭据由系统凭据管理保存。

安装 Node 24.19.0 后，若随附的 npm 版本不同，运行 `npm.cmd install --global npm@11.17.0`，重新打开 PowerShell 再检查版本。

## 克隆与检查

从较短的本机父目录开始，例如 `D:\dev`。首次安装需要能访问 npm registry、Gradle 分发站、Maven 和 Android SDK 下载站。

```powershell
git -c core.longpaths=true clone https://github.com/shadowUta/multica-for-android.git multica
Set-Location .\multica
git config core.longpaths true
git rev-parse HEAD
node --version
npm.cmd --version
npm.cmd ci
npm.cmd run typecheck
npm.cmd test
npm.cmd run test:ui
```

`npm ci` 应按锁文件安装并成功应用 Expo 和 SecureStore 补丁。类型检查退出码应为 0。基线计数为 **59 项逻辑测试、119 项 UI 测试**，Jest 可能输出已有的 React `act` 提示。请提交配套的锁文件变更，保留 `postinstall` 补丁步骤。

## 生成工程、构建和启动

在 PowerShell 设置当前终端的环境。下列三个目录是新机示例，请改为实际的 JDK 安装、SDK 安装与短 Gradle 缓存路径。保留一个 SDK 根目录，如已设置 `ANDROID_SDK_ROOT`，令它与 `ANDROID_HOME` 一致。可通过系统环境变量持久化路径。

```powershell
$env:JAVA_HOME = 'C:\Java\jdk-21'
$env:ANDROID_HOME = 'D:\Android\Sdk'
$env:GRADLE_USER_HOME = 'D:\g'
$env:Path = "$env:JAVA_HOME\bin;$env:ANDROID_HOME\platform-tools;$env:Path"
& "$env:JAVA_HOME\bin\java.exe" -version
```

如果使用命令行安装，在上面 SDK 根目录中先安装 Android SDK Command-Line Tools，以下示例按 `latest` 目录布局。SDK 许可由当前用户逐项审核并接受。[Android SDK Manager](https://developer.android.com/tools/sdkmanager)

```powershell
$sdkManager = "$env:ANDROID_HOME\cmdline-tools\latest\bin\sdkmanager.bat"
& $sdkManager --licenses
& $sdkManager --install 'platforms;android-36' 'build-tools;35.0.0' 'build-tools;36.0.0' 'ndk;27.1.12297006' 'cmake;3.22.1' 'platform-tools'
```

从仓库根目录生成原生工程并构建。常规开发使用默认功能配置，无需 `.env`。运行 prebuild 会重新生成 `android/`，需要持久化的原生改动放进配置插件或仓库中的本地模块。

```powershell
npm.cmd run prebuild:android
.\android\gradlew.bat -p android :sidebar-focus:testReleaseUnitTest :expo-secure-store:testReleaseUnitTest :app:assembleRelease
```

预期 `BUILD SUCCESSFUL`，基线有 16 项原生测试。APK 位于 `android/app/build/outputs/apk/release/app-release.apk`，含 Hermes JS bundle、arm64-v8a 和 x86_64，启动时无需 Metro。Ninja 遇到路径过长时，缩短仓库、SDK、Gradle 缓存和临时目录。临时映射盘可进一步缩短当前路径。Windows 上请使用 `npm.cmd` 和 `gradlew.bat`，并在同一终端核对实际 JDK。

在 Android Studio Device Manager 创建并启动名为 `Multica_API36` 的 Pixel 7 / API 36 AVD。Windows x64 上也可用命令行安装 Emulator 和 Google APIs x86_64 镜像，再创建 AVD。[AVD 命令](https://developer.android.com/tools/avdmanager)

```powershell
& $sdkManager --install 'emulator' 'system-images;android-36;google_apis;x86_64'
$avdManager = "$env:ANDROID_HOME\cmdline-tools\latest\bin\avdmanager.bat"
'no' | & $avdManager create avd -n Multica_API36 -k 'system-images;android-36;google_apis;x86_64' --device pixel_7
```

Windows 需启用 CPU 虚拟化和 Windows Hypervisor Platform。用第一条命令检查加速。第二条在独立终端无头启动 AVD。默认 ADB 端口供单机开发使用，并行测试请分配专用 AVD、ADB server 及模拟器端口。[Windows 虚拟化](https://developer.android.com/studio/run/emulator-acceleration)

```powershell
& "$env:ANDROID_HOME\emulator\emulator.exe" -accel-check
& "$env:ANDROID_HOME\emulator\emulator.exe" -avd Multica_API36 -no-window -no-snapshot -no-audio -gpu swiftshader
```

从仓库根目录执行下列命令。用 `adb devices -l` 查找模拟器或真机序列号，改掉示例值。待 `sys.boot_completed` 为 `1` 后安装并启动，预期安装输出 `Success`，Activity 启动输出 `Status: ok`，屏幕显示服务选择或登录。使用用户获授权的 Multica HTTPS API 源登录，地址在应用中设置。

```powershell
adb devices -l
$serial = 'emulator-5554'
adb -s $serial shell getprop sys.boot_completed
adb -s $serial install .\android\app\build\outputs\apk\release\app-release.apk
adb -s $serial shell am force-stop io.github.shadowuta.multica.preview
adb -s $serial shell am start -W -n io.github.shadowuta.multica.preview/.MainActivity
```

### 本机测试签名

Expo 生成的 release 变体默认引用 `android/app/debug.keystore`。快速开发可直接使用模板测试签名。需要独立的新机测试签名时，在仓库外生成专用 keystore，保存原件供下次 prebuild 后复制：

```powershell
$testKey = Join-Path (Split-Path -Parent (Get-Location).Path) 'multica-local-test.keystore'
& "$env:JAVA_HOME\bin\keytool.exe" -genkeypair -keystore $testKey -storetype JKS -alias androiddebugkey -keyalg RSA -keysize 2048 -validity 10000 -dname 'CN=Multica Local Android Test'
Copy-Item -LiteralPath $testKey -Destination .\android\app\debug.keystore
```

首次生成时，按 `android/app/build.gradle` 的 `signingConfigs.debug` 输入模板要求的测试口令。每次重新生成工程后复制同一份本机测试签名，再执行 Gradle。新签名可安装到干净设备。如果需要覆盖历史试装包并保留其本机数据，须通过另行授权的安全渠道取得原测试签名并核对证书。不同签名的同包名应用需先卸载旧应用，卸载会清除本机数据。正式签名由既有发布流程管理。[Android 应用签名](https://developer.android.com/studio/publish/app-signing)

## 合成回环评论专项

先运行服务测试。以下命令要求 OpenSSL 在 PATH 中。也可将 `AETHERA94_OPENSSL` 设为本机 Git for Windows 安装下 `mingw64/bin/openssl.exe` 的实际路径。

```powershell
$env:AETHERA94_OPENSSL = (Get-Command openssl.exe -ErrorAction Stop).Source
python -B -m unittest discover -v -s dev/issue-contract
```

预期 **23 项**测试通过，创建临时 SQLite，使用临时 TLS 和合成会话。手机联调时将 [脱敏变量模板](../.env.example) 复制为 `.env.local`，取消注释 `EXPO_PUBLIC_AETHERA93_LOCAL_COMMENTS=1` 后重建 APK。以新目录生成自签测试 CA、部署回环服务，按专用 AVD 指南建立 `adb reverse tcp:19893 tcp:19893` 并临时挂入 CA。登录使用合成邮箱和服务终端发出的验证码。证书私钥、数据库、日志和验证码只留在隔离测试环境。完成后关闭服务，重启或丢弃专用 AVD，日常构建清除专项变量。[TLS、ADB、登录与对账命令](../dev/issue-contract/android-acceptance.md)

变量仅在构建时供 Expo 内联，`EXPO_PUBLIC_*` 不可承载密钥。AETHERA-93 写入仅限指定地址 `https://127.0.0.1:19893` 上的合成工作区和议题。普通部署保留发评及回复触发预览和状态交接预览。符合原 AETHERA-35 隔离绑定时可核对旧评论回执。另启用 `EXPO_PUBLIC_LOCAL_TRANSITIONS=1` 并以 `--transitions` 启动同一回环服务，可在该合成议题预览、确认状态变更并查询原操作回执。

## 可选 Multica 开发 Runtime

在新电脑登录 Multica Desktop 并启动本机 Runtime。在工作区「运行设备」核对新 Runtime ID、在线状态和最近心跳，在智能体设置核对所选 Runtime。登录和权限沿用工作区配置。新机验证可用无害任务核对运行确实由新设备领取。也可用 `multica runtime list --output json` 和 `multica runtime activity <runtime-id> --output json` 查看设备与活动。托管任务中用 PowerShell 的 `& "$env:MULTICA_CLI_PATH"` 调用 CLI。

在项目资源保留已有私有 GitHub 仓库和默认分支 `main`。如需就地开发，由有权限的维护者在项目中选择新 Runtime 和新电脑的实际本地项目目录，再核对任务工作目录。并行任务使用独立分支和工作树。托管 Git 任务可使用 `multica repo checkout https://github.com/shadowUta/multica-for-android` 获取任务分支。GitHub 身份、Multica 账号和运行时凭据分别在各自工具内配置。

仅提交源码、锁文件、配置模板与文档。生成的原生工程、依赖缓存、APK、密钥、真实账号数据和 AVD 镜像留在本机或已有受控存储。
