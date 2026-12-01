# Android 本地议题写入验收

服务监听 `https://127.0.0.1:19893`。合成工作区为 `93000000-0000-4000-8000-000000000001`（Android Local Lab），议题为 `93000000-0000-4000-8000-000000000002`（LOCAL-93），Bob 的直接父评论为 `93000000-0000-4000-8000-000000000003`。Android 候选需启用 `EXPO_PUBLIC_AETHERA93_LOCAL_COMMENTS=1`。

## 服务与 TLS

以下命令从仓库根目录运行。Python 需要 3.11 或以上。生成证书和执行自动化测试需 OpenSSL 1.1.1 或以上。先将 OpenSSL 加入 PATH，也可把 `$openssl` 设为本机 Git for Windows 安装下 `mingw64/bin/openssl.exe` 的实际路径。每次独立验收选一个新的运行目录，避免复用评论、会话及故障配置。

```powershell
$fixture = Join-Path (Split-Path -Parent (Get-Location).Path) 'a94-device-01'
$openssl = (Get-Command openssl.exe -ErrorAction Stop).Source
New-Item -ItemType Directory -Path $fixture
python -B dev/issue-contract/android_tls.py "$fixture/tls" --openssl $openssl
python -B dev/issue-contract/android_service.py --db "$fixture/contract.sqlite" --cert "$fixture/tls/server.crt" --key "$fixture/tls/server.key"
```

服务启动时建库。停机重启传入同一数据库及证书即可保留会话和操作。用新数据库运行可恢复初始数据。测试 CA 有效期为七天。也可传入已有测试 CA 为 IP `127.0.0.1` 签发的 PEM 服务证书和配套 PEM 私钥。私钥、验证码和运行库保存在运行目录或本地终端。

## ADB 与 Android 登录

使用本项目的独立、可执行 `adb root` 的 Android 16 / API 36 测试 AVD。以下 `$adb`、`$adbPort` 和 `$serial` 取自该 AVD 的 SDK、ADB 服务端口和设备序列号。确认目标 AVD 后建立反向端口，并把本轮 CA 加入它的 Conscrypt 系统信任。用原有测试 CA 时可复用已配置的系统信任。

```powershell
& $adb -P $adbPort -s $serial emu avd name
& $adb -P $adbPort -s $serial root
& $adb -P $adbPort -s $serial wait-for-device
& $adb -P $adbPort -s $serial reverse tcp:19893 tcp:19893
$hash = (& $openssl x509 -in "$fixture/tls/ca.pem" -noout -subject_hash_old).Trim()
& $adb -P $adbPort -s $serial push "$fixture/tls/ca.pem" "/data/local/tmp/a94-$hash.0"
$installCa = 'set -e; p=/data/local/tmp/a94-certs; mkdir -p "$p"; mount -t tmpfs tmpfs "$p"; cp /apex/com.android.conscrypt/cacerts/* "$p"/; cp /data/local/tmp/a94-{0}.0 "$p"/{0}.0; chown -R root:root "$p"; chmod 755 "$p"; chmod 644 "$p"/*; chcon -R u:object_r:system_file:s0 "$p"; for proc in $(pidof zygote64 zygote); do nsenter --mount=/proc/$proc/ns/mnt -- mount --bind "$p" /apex/com.android.conscrypt/cacerts; done' -f $hash
& $adb -P $adbPort -s $serial shell $installCa
```

CA 挂载在重启后清除。应用在挂载后启动。断线场景可暂时执行 `reverse --remove tcp:19893`，再用上面的 `reverse` 命令恢复。

在应用里选择自托管地址 `https://127.0.0.1:19893`，使用 `alice@aethera94.invalid` 请求验证码，从服务前台终端读取六位一次性验证码并输入。验证码五分钟内有效。Bob 是第二名成员，`bob@aethera94.invalid`。只读访客使用 `visitor@aethera94.invalid`。这些邮箱只对应本地合成账户。进入 Android Local Lab 的议题列表，打开 LOCAL-93。用议题讨论入口发根评论，或点击 Bob 的评论对其定向回复。

## 复跑矩阵

在另一终端以同一个运行目录运行管理命令。先在手机预览，`ledger` 中最新的 `preview` 对应的 `operation` 就是本轮编号。每个场景分别用根评论与定向回复复跑，并使用可辨别的测试正文。

```powershell
$db = "$fixture/contract.sqlite"
python -B dev/issue-contract/android_admin.py --db $db ledger
python -B dev/issue-contract/android_admin.py --db $db role alice guest
python -B dev/issue-contract/android_admin.py --db $db role alice member
python -B dev/issue-contract/android_admin.py --db $db fault $operation drop-before
python -B dev/issue-contract/android_admin.py --db $db fault $operation drop-after
python -B dev/issue-contract/android_admin.py --db $db fault $operation timeout-after
python -B dev/issue-contract/android_admin.py --db $db ledger --operation $operation
```

| 场景 | 复跑与核对 |
| --- | --- |
| 正常确认 | 预览后确认。根评论的 `parent` 为 `null`，定向回复是被点击评论的 ID。手机讨论、回执和 SQLite 各自的评论 ID、作者、父项及正文一致。 |
| 确认前撤权 | 预览完成后执行 `role alice guest`，立即点确认。预览的成员目录会周期刷新。若手机已刷新并自行停用确认，重新预览并在下次刷新前完成这一步，确保账本有原编号的 403。检查原草稿和公开讨论仍可读，操作计数为 0。先发一笔作为权限对照，同一账号撤权后读取其旧操作回执为 403。执行 `role alice member`，再从手机重新预览、确认。 |
| 连续点确认 | 正常预览后连续点确认。Android 可能合并点击。若服务收到两次请求，首次为 201，重复为 200。两种情况均只有一条评论和一份成功回执。 |
| 超时后再次确认 | 预览后为该操作注册 `timeout-after` 并确认。服务提交后等待 20 秒再关闭连接，超过当前 Android 请求的 15 秒期限。手机进入待核对后用界面再次确认原操作，核对已存回执以及两次确认均无正文。 |
| 入库后丢响应 | 预览后注册 `drop-after` 并确认。首次提交已入库，连接关闭前未发送 HTTP 响应。分别用断线重连与强停重开复跑。打开原议题并查询回执，服务应只看到按原编号的新 `GET receipt`。 |
| 入库前断线 | 预览后注册 `drop-before` 并确认。服务在提交边界回滚写入并关闭连接。按原编号查询为 404 `no_receipt`。检查待核对提示、原稿及归零的评论、回执和队列计数。 |

故障开关消耗一次，匹配指定操作与来源。默认匹配 Android 客户端请求头。主机探针可通过 `X-AETHERA94-Source: python` 或 `node` 记录自身来源，对应使用 `fault ... --source python` 或 `--source node`。来源字段用于回溯测试步骤。

`ledger` 从一个 SQLite 快照读取 HTTP 事件、权限变更、评论、回执和队列。每个操作有独立计数及预览、落库、回执的正文 SHA-256。HTTP 事件记录方法、操作编号、模拟故障、入站正文长度及提交的正文 SHA-256，省去原始路径、正文、认证头及验证码。`body_bytes=0` 表示无正文。`status` 是服务路由结果。发生 `drop-after` 或 `timeout-after` 时，201 仅表示已提交，响应没有送达。`drop-before` 的 `status` 为 `null`。全库计数单列种子评论，便于从每个独立操作核对新增。评论写入不产生执行记录或队列意图。

## 状态流转

在同一合成工作区测试状态流转时，设置 `EXPO_PUBLIC_LOCAL_TRANSITIONS=1` 并重新构建 Android 候选。启动上面的 HTTPS 服务时追加 `--transitions`。该模式也可打开旧的评论专项数据库。每轮独立计数使用新库。

在 LOCAL-93 的状态预览中从 Todo 选择 Review。预览快照包含议题修订、工作流版本、原状态、目标状态、接手者 `review-agent` 和一条持久队列意向。确认后返回议题核对状态和指派，再从 Review 转回 Todo，核对指派清空。两步各有一份回执，第二步的队列为空。SQLite 的队列仅用于记录意向，本地服务没有运行时消费者。

流转请求使用 `/v1/workspaces/{workspace}/issues/{issue}/transitions/`。预览向 `preview` 提交 `{"kind":"transition","target":"review"}`。确认向 `confirm/{operation}` 发空正文 POST，查回执向 `receipt/{operation}` 发 GET。只有该合成成员可查自己的操作。旧的评论路径继续按评论类型校验操作号。

对于入库前断线，在操作仍有效时查回执得到 404 `no_receipt`。若议题修订或工作流已变，GET 返回 409 `preview_changed`，过期返回 409 `preview_expired`。两种结果都可以让用户重新预览并确认。已提交过的操作始终返回原回执，之后的流转和工作流编辑也可以与其区分。可复用上面的 `fault`、`role` 和 `ledger` 命令测试断线、重启与撤权。`issue_state` 显示当前状态、接手者与修订。每笔流转的 `queued_handlers` 从 SQLite 队列读取，可与原预览和成功回执对照。

## 议题与私聊附件

启动本地 HTTPS 服务时追加 `--attachments`。以 Alice 登录后，LOCAL-93 的「附件与关联」支持将选取的文件随 `file` 和 `issue_id` 发送至 `POST /api/upload-file`。查询 `GET /api/issues/{id}/attachments` 可以核对文件名、字节数和议题。`GET /api/attachments/{id}/download` 返回保存在 SQLite 的原始字节。夹具读取带 Content-Length 的 multipart，单文件上限为 100 MiB。该专项只允许成员上传。

Alice 的私聊「附件联调」编号为 `93000000-0000-4000-8000-000000000004`，预置了一条带「回执.txt」的合成助手消息。私聊上传改用 `chat_session_id`，随后在消息提交时用 `attachment_ids` 绑定上传编号。可用 `messages/page` 检查文件与消息的关联，再通过 Android 系统文件选择器另存下载并比较 SHA-256。Bob 拥有同一工作区的成员身份，只能读取议题文件。聊天回执中的任务编号是夹具产生的合成值，测试服务没有运行时执行器。

Android 服务测试覆盖非 ASCII 文件名、完整二进制与结尾换行、服务重启、访客写入限制、私聊隔离及多附件绑定回滚。接口字段以固定上游实现为依据。[文件处理](https://github.com/multica-ai/multica/blob/0c5ee1f07d87dc62cc9c6138cef7f7f44a74eb9f/server/internal/handler/file.go) · [聊天消息](https://github.com/multica-ai/multica/blob/0c5ee1f07d87dc62cc9c6138cef7f7f44a74eb9f/server/internal/handler/chat.go)

## 自动化验证

```powershell
$env:AETHERA94_OPENSSL = $openssl
python -B -m unittest discover -v -s dev/issue-contract
```

自动化使用合成 TLS、临时 SQLite、真实 HTTPS 请求和管理 CLI，覆盖原型回归和 Android 服务矩阵。其重启场景新建 HTTPS 客户端和服务进程内实例，再用同一数据库查回执。界面草稿、强停后手机恢复、AVD 的系统信任及 APK 覆盖升级由同一候选的设备验收验证。
