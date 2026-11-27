# 团队运行和消息

Android 的「团队」目录使用工作区内的 `GET /api/agents` 和 `GET /api/runtimes`。进入智能体时通过 `GET /api/agents/{id}` 确认详情权限，再读取 `GET /api/agents/{id}/tasks?limit=30`。后续页使用响应头 `X-Agent-Tasks-Next-Cursor`。访客目录可以包含共享项目里的智能体名称，详情和运行历史仍由服务端拒绝。目录权限、智能体详情权限和派发权限分别由对应接口判定。 [固定路由](https://github.com/multica-ai/multica/blob/0c5ee1f07d87dc62cc9c6138cef7f7f44a74eb9f/server/cmd/server/router.go) · [智能体与历史接口](https://github.com/multica-ai/multica/blob/0c5ee1f07d87dc62cc9c6138cef7f7f44a74eb9f/server/internal/handler/agent.go) · [访客路由](https://github.com/multica-ai/multica/blob/0c5ee1f07d87dc62cc9c6138cef7f7f44a74eb9f/server/internal/middleware/guest.go)

设备列表可以包含管理员有权管理的私有设备。所有权、公开可见性或显式共享决定当前账号能否查看机器信息和从该设备进入绑定智能体。设备页面可追踪当前可见、仍绑定此设备的智能体，且只显示运行记录中 `runtime_id` 匹配的议题运行。上游设备端点 `GET /api/runtimes/{id}/activity` 提供每小时聚合统计，设备的全量历史仍由现有可见议题或智能体入口查阅。标记为 `restricted` 或缺少议题归属的历史条目跳过。 [设备权限与活动](https://github.com/multica-ai/multica/blob/0c5ee1f07d87dc62cc9c6138cef7f7f44a74eb9f/server/internal/handler/runtime.go) · [受限历史条目](https://github.com/multica-ai/multica/blob/0c5ee1f07d87dc62cc9c6138cef7f7f44a74eb9f/server/internal/handler/task_project_privacy.go)

从两条入口打开输出时，客户端在请求 `GET /api/tasks/{id}/messages` 前后核对工作区、议题及其项目、运行历史和选中的运行。团队入口额外核对智能体权限，以及所选设备和绑定关系。消息的服务端标识为 `task_id`、`issue_id` 和 `seq`。HTTP 快照按序号去重和排序，覆盖间隔补发、重复响应和服务端清空记录。界面显示文本、执行错误和工具名称，默认显示最后 30 条，可展开更早的消息。WebSocket 事件提示重新读取，界面的数据来自经过验证的 HTTP 响应。 [任务输出接口](https://github.com/multica-ai/multica/blob/0c5ee1f07d87dc62cc9c6138cef7f7f44a74eb9f/server/internal/handler/daemon.go) · [消息协议](https://github.com/multica-ai/multica/blob/0c5ee1f07d87dc62cc9c6138cef7f7f44a74eb9f/server/pkg/protocol/messages.go)

运行摘要、结果和消息在同一次输出读取与归属复核通过后一起显示。团队目录临时不可用时暂停读取并隐藏内容。恢复到同一运行时保留已展开的消息范围。确认失权或切换账号、工作区或运行时，消息范围恢复为默认值。

在项目根目录运行 `npm run typecheck`、`npm test` 和 `npm run test:ui`。团队和议题两条入口使用 `RunDetails`，原派发防重、记录查询和提交路径由既有回归用例覆盖。
