# 高级工作流隔离验收

在 Windows 开发机上，从项目根目录执行以下命令。脚本需要 Node.js 24 以及同一固定上游提交编译的 Windows OSS 测试工具。

```powershell
node dev/advanced-oss.cjs "D:\Multica for Android\android-regression\aethera35-selfhost"
```

工具目录包含 PostgreSQL 17 的 `pgsql/bin`、固定上游的 `upstream/server`、`bin/migrate.exe` 和绑定回环的 `bin/server-oss.exe`。脚本会为每次测试新建数据库、生成临时登录凭据并创建独立工作区。运行时使用本机 19647 和 25647 端口。保存的结果包含所用服务二进制的 SHA-256。

脚本通过实际 Android 请求函数读取和修改数据。PR 样本在隔离数据库建立 GitLab 和 GitHub 镜像行。GitLab 的当前提交返回失败检查。GitHub 分别验证快照关闭、当前提交检查成功，以及提交变化使原快照失效。启用 GitHub 快照使用临时密钥，提供商流量限制在回环代理。普通和定向快捷操作分别核对新增评论和任务数。唤醒覆盖一次性规则的编辑、启停、手动触发及历史。Autopilot 在收取响应时模拟断线，以原幂等键再次提交，并核对实际运行和投递条数。Docs 覆盖文件夹、树和正文读取、整文保存、旧修订冲突与局部替换。测试智能体只有合成的运行设备记录。

程序输出临时运行目录，成功后关闭本次启动的服务和数据库。目录中的 `advanced-oss-evidence.json` 记录脱敏请求、检查结果与队列计数。仓库中的 [验收样本](./advanced-oss-evidence.json) 来自同一脚本。

文档实时协作另有独立的 TLS 线路测试。命令中的工具目录用于安装测试服务，不参与 Android 打包。

```powershell
$collabTools = Join-Path ([IO.Path]::GetTempPath()) 'multica-collab-tools'
npm install --prefix $collabTools --ignore-scripts --no-audit @hocuspocus/server@4.9.0 ws@8.18.3
node dev/document-collab-wire.mjs $collabTools openssl
```

可用 OpenSSL 的绝对路径替换最后一个参数。测试从 Android 实际协作模块连接本地 Hocuspocus 服务，验证同源 WSS、远端 Yjs 更新、服务端重建文档后的 4409 关闭，以及取第二张票据重新认证。

运行控制从前面场景生成的合成队列中取一条实际任务。Android 先取消该任务并重读历史，再重新运行、比对新任务的来源和操作者，核对队列只新增一行。收件箱在同一临时工作区建立两条议题通知和一条普通通知。按议题标记返回 2，重读保留另一条未读。全部标记返回 1，重读未读总数为 0。
