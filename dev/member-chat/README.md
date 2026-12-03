# 自托管成员私信与群聊

本扩展为 Android 0.4.47 提供成员私信、群聊、消息历史和受会话权限保护的附件。适配的 Multica OSS 提交为 `0c5ee1f07d87dc62cc9c6138cef7f7f44a74eb9f`。完整补丁包含 Go 路由、服务启动逻辑、授权测试和数据库迁移，可与此前的智能体聊天文件授权补丁同时使用。

从 GitHub Releases 下载并解压 `member-chat-server-0.4.47.zip`，或直接使用本目录的 `member-chat.patch`。发布压缩包的 SHA-256 为 `24b75c1b132eba7199a97f2a991449e533e974e7f6dfa0c556e3c577fb1c4df9`。[下载服务端扩展](https://github.com/shadowUta/multica-for-android/releases/download/android-preview-0.4.47/member-chat-server-0.4.47.zip)

## 安装

在上述固定提交的 Multica OSS 源码根目录执行以下命令，把示例路径替换为解压后的补丁路径。先备份数据库，确认该分支的迁移号 757 可用，并在运行迁移的环境中显式设置目标实例的 `DATABASE_URL`。迁移工具会按顺序执行待应用的迁移，SQL 文件从磁盘读取。以下命令在包含 `migrations/` 的 `server/` 目录运行迁移。

```sh
git apply --check /path/to/member-chat.patch
git apply /path/to/member-chat.patch
cd server
go build -tags oss -o ./multica-migrate ./cmd/migrate
go build -tags oss -o ./multica-server ./cmd/server
./multica-migrate up
```

迁移成功后，用实例已有的环境配置和启动方式，将所有 API 副本更新为新构建的 `multica-server`，并连接同一数据库。迁移使用新表保存会话、参与者、消息、提交回执以及附件二进制。因此备份和容量规划要包括 PostgreSQL。回退迁移会删除本扩展的数据，应先导出或恢复备份。

`overlay/server` 保存便于审阅的 Go 和 SQL 文件。完整补丁另外修改上游的 `server/cmd/server/router.go` 与 `server/cmd/server/main.go`，分别注册路由和启动后台清理。

## 上线后检查

1. 用两个测试账号在 Android 0.4.47 登录同一工作区。在「成员聊天」发起私信，发送文字和一个小文件，让对方回复、预览并下载原件。
2. 创建群聊并发送附件。用未加入的测试账号检查会话列表，再邀请它入群，确认它能看到群历史。将它移出后，确认重新打开会话和附件时已失去访问权限。
3. 如果应用提示服务尚未提供成员聊天，核对手机连接的 HTTPS 地址、该地址后的各 API 副本版本，以及目标数据库的迁移记录。

## 成员和历史

成员目录包含当前工作区的 owner、admin 和 member。双人私信对同一对有效工作区成员唯一，两位参与者都可以发送。成员退出工作区后再次加入，会与原对方创建新的私信，仍在原房间的人可以阅读旧历史。群创建时需要一个名称和至少一位其他成员，最多容纳 64 位参与者。群主可以增减成员，群成员可以退出。群主退出后由最早加入的有效成员接任，最后一位成员退出后删除群及历史。新加成员可以查看该群历史，移出后即失去读取权限。工作区管理员需要加入会话才能读取会话内容。

每个请求使用正常的人类登录认证与工作区选择头。服务端会复核当前工作区成员身份和会话成员身份。正文每条最多 16,000 个 Unicode 码点，每条可携带最多 16 个附件。群标题最多 100 个码点。消息按服务端接收顺序排列，默认每页 50 条，最多 100 条。

| 方法 | 路径（前缀 `/api/member-chat`） | 请求与结果 |
| --- | --- | --- |
| GET | `/members` | 返回 `{members:[{user_id,name}]}` |
| GET、POST | `/rooms` | 列表返回 `{rooms:[Room]}`。创建传 `{kind,title?,member_ids,submission_id}`，成员 ID 不含自己 |
| GET | `/rooms/{room}` | 返回房间及当前成员 |
| POST、DELETE | `/rooms/{room}/members`、`/rooms/{room}/members/{userId}` | 添加传 `{user_id}`，移除用带 ID 的路径，均返回房间 |
| POST | `/rooms/{room}/leave` | 成员退出群，返回 204 |
| GET、POST | `/rooms/{room}/messages` | 读取支持 `?limit=&before=`，返回 `{messages,next_cursor}`。发送传 `{submission_id,content,attachment_ids}` |
| GET | `/rooms/{room}/submissions/{submissionId}` | 会话内重新核对本人原提交 |
| POST | `/rooms/{room}/files` | 单文件 multipart，字段名 `file`，请求头 `Idempotency-Key` 为 UUID |
| GET | `/rooms/{room}/files/{fileId}`、`/rooms/{room}/files/{fileId}/download` | 分别返回文件元数据和附件字节 |

创建和发送均使用调用方生成的 UUID `submission_id`。同一标识及相同内容重试会返回原对象。相同标识提交不同内容返回 409。附件绑定和消息创建在同一数据库事务中完成。

## 文件存储

每个文件最多 100 MiB。服务器在接收上传前确认身份及会话，写入私有临时文件，提交时再次校验成员身份，再按 128 KiB 分块写入数据库。每个进程最多同时暂存四份上传，网络读写时限为两分钟。暂存附件仅上传者可读，绑定消息后当前会话成员可读。下载由服务直接传输，响应要求不缓存。授权审查和流传输在同一事务中，成员移除完成后，后续读取会被拒绝。

`MULTICA_MEMBER_CHAT_STORAGE_BYTES` 控制每个工作区的成员聊天附件总字节数，默认 10 GiB。单工作区最多 50,000 个文件，每位上传者在一个工作区最多保留 32 个未发送文件。限额在数据库事务中核对，多个服务副本共用同一限额。超过限制返回 413。

`MULTICA_MEMBER_CHAT_STAGING_DIR` 可指定服务账号独占的绝对目录。默认路径为当前服务账号缓存目录内的 `multica/member-chat-staging`。Unix 上目录权限须为 0700，Windows 上应将 ACL 限制到服务账号。上传成功、失败或取消都会清理暂存文件。后台任务启动时及之后每小时清理一次，每次最多处理 1,024 个七天前的未发送附件，同时清除超过一天的残留上传临时文件。参与者离开或被移出时，数据库触发器立即清理该参与者在房间内的未发送文件。

## 验证

在独立测试库完成迁移后，从上游 `server` 目录执行。测试需要 `DATABASE_URL` 指向专用 PostgreSQL 数据库。

```sh
go test -tags oss ./internal/handler -run '^TestMemberChat(AccessPolicy|UploadCleanup|StorageLifecycle|RejoinedDirectConversation)$' -count=1 -v
```

`verify.cjs` 从回环地址上的真实服务验证双人会话复用、并发发送幂等、历史翻页、附件字节和群成员变更。提供一个已有 Alice、Bob、Carol、Dana 的合成工作区，将 `{origin,workspaceId,slug,users:[{id,token}]}` 写在本机临时配置中，然后执行 `node verify.cjs <临时配置> <脱敏结果路径>`。验证结束后删除临时凭据。随附的 `service-evidence.json` 收录固定源码、构建摘要和实测结果。
