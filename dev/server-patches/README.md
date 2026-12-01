# 自托管私聊文件授权补丁

补丁适用于 Multica OSS 提交 `0c5ee1f07d87dc62cc9c6138cef7f7f44a74eb9f`。在服务端仓库根目录应用，然后按自托管实例当前的构建方式重建服务。数据库结构保持兼容。

```sh
git apply --check /path/to/0001-chat-file-session-access.patch
git apply /path/to/0001-chat-file-session-access.patch
cd server
go build -tags oss ./cmd/server
```

私聊文件的元数据、内容、下载、原图和缩略图在每次请求时重新核对当前成员、会话所有者及智能体可见性，并检查消息与任务绑定。补丁为这些文件返回需要认证的应用地址，通过服务代理读取字节。议题和评论沿用其原有项目权限。旧版桌面客户端或外部媒体播放器需要能够携带登录态访问同源下载地址。

部署前应确认本地上传目录只由服务进程读取，或者对象存储和 CDN 要求授权。让所有提供附件和会话 API 的实例运行同一份修复，并关闭反向代理对私聊附件的缓存。公开对象存储需要先收回匿名读取、清除 CDN 缓存；升级前已发出的存储厂商签名 URL 要通过服务商失效，或等待其最长有效期结束。已下载的本地副本由持有人控制。

修复后的服务在使用私有存储且成功读取本人可见会话时返回 `X-Multica-Chat-File-Access: session-v1`。该响应头标识本服务的读授权策略。公开 CDN 配置会拒绝聊天文件上传和带附件的聊天发送；其他工作区文件仍按原规则处理。

## 验证

在独立的 PostgreSQL 17 测试数据库完成本版本迁移后，令 `DATABASE_URL` 指向该库，执行以下命令。handler 测试会建立并清理合成账号、工作区和消息。

```sh
go test -tags oss ./internal/handler -run '^(TestChatFileAuthorization|TestUploadFile_AttachesToChatSession|TestUploadFile_TaskScopedChatAttachment|TestGetAttachmentByID.*|TestDownloadAttachment.*|TestPrivateProjectCommentAndAttachmentByID|TestSendChatMessage_LinksAttachments|TestSendChatMessage_LinksUnattachedAttachments|TestPrivateProjectAttachmentAdoptionSkipsHidden)$' -count=1
```

已在 Windows/amd64、Go 1.26.11、全新 PostgreSQL 17.12 上验证上述固定提交。OSS 服务编译通过，授权矩阵与既有上传、议题和下载回归共 30 个顶层测试、37 个具名子测试通过。补丁已在固定提交的干净 Git 索引通过应用检查。
