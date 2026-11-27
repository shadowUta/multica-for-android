# Android 聊天发送与回执核对

测试版 0.4.22 默认保留聊天只读。为已批准的隔离服务构建时，设置
`EXPO_PUBLIC_AETHERA42_CHAT_ORIGIN` 为测试 APK 可达的 HTTPS 回环地址，以及
`EXPO_PUBLIC_AETHERA42_CHAT_WORKSPACE` 为隔离工作区 UUID。两项都匹配时，已通过
上游范围校验的活动会话才显示发送入口。文本发送可能在该会话的智能体队列创建任务。
服务端以当前工作区、会话拥有者和智能体调用权限作为接受条件。

固定上游提交为 `0c5ee1f07d87dc62cc9c6138cef7f7f44a74eb9f`。
Android 在安全存储落盘会话范围和发送 UUID 后，发送一次
`POST /api/chat/sessions/{id}/messages`。HTTP 201 及有效消息和任务 ID 确认接受。
Android HTTP 客户端关闭聊天发送和独立通知标记已读请求的自动重传。发送正文留在本次页面内存。通知写入响应不确定时，收件箱通过重新读取本人通知和未读数核对状态。

该版本未定义回执 GET。结果未知时，用户在同一会话选择「核对发送结果」。
Android 用同一发送 UUID 发空正文。上游先核对当前权限，再查询原回执：

- 409 且为该固定实现的载荷不匹配错误，证明这个自生成 UUID 已被接受。历史从服务刷新。
- 400 且为缺少内容错误，说明查询时没有发现回执。查询时没有发现回执，原请求可能仍在处理。该发送继续待核对。
- 403、404、断线和其他结果保留发送记录，等待可确认的回执。

该探测无法创建消息或任务。Android 不发送原正文用于核对，也不在无回执时生成
替代发送。历史消息与队列任务的数据库 ID 对账见对应 APK 的隔离验收记录。

当待核对的发送均已查询且当时查无回执，用户可以明确撰写另一条新消息。新消息使用新的
UUID。每个未确认的 UUID 独立保留和核对。0.4.20 在安全存储中记录以发送 UUID 为盐的
正文摘要，用于拒绝重新输入相同正文。旧版本记录只有 UUID。升级后仍可按原 UUID 核对；该记录没有正文摘要，
查询时无回执也无法判断新正文是否重复。会话暂停新发送，直到原 UUID 得到确认回执。固定服务契约没有提供最终未接受的结果。

发送或回执核对确认会话不可访问或已移除时，立即清除历史和发送入口。同一账号在同一服务切换工作区或页面后，
该会话仍受最后一次明确的读取撤权约束。撤权前发起的读取无法恢复页面；最后一次明确拒绝之后发起并获准的读取可以恢复显示。已隐藏的会话保留正常刷新节奏。明确的
invocation_not_allowed 仅限制调用，仍保留用户获准查看的历史和未确认记录。

[固定路由](https://github.com/multica-ai/multica/blob/0c5ee1f07d87dc62cc9c6138cef7f7f44a74eb9f/server/cmd/server/router.go#L2784)
· [固定处理器](https://github.com/multica-ai/multica/blob/0c5ee1f07d87dc62cc9c6138cef7f7f44a74eb9f/server/internal/handler/chat.go#L884)
· [上游契约测试](https://github.com/multica-ai/multica/blob/0c5ee1f07d87dc62cc9c6138cef7f7f44a74eb9f/server/cmd/server/chat_submission_contract_test.go)
