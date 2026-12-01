const labels: Record<string, string> = {
  open: '开放', closed: '已关闭', draft: '草稿', merged: '已合并', active: '启用中', paused: '已暂停', archived: '已归档',
  success: '通过', passed: '通过', failure: '失败', error: '出错', pending: '等待中', expected: '等待上报',
  none: '暂无检查', unavailable: '尚无检查数据', completed: '已完成', running: '运行中', failed: '失败', queued: '已排队',
  coalesced: '已并入排队任务', deferred: '已延后', blocked: '调度受阻', at: '定时', interval: '间隔',
  event: '事件', cron: '计划', skipped: '已跳过', processed: '已处理', accepted: '已接受', rejected: '已拒绝',
  manual: '手动', schedule: '定时', webhook: 'Webhook',
};

export function stateLabel(state: string) { return labels[state] ?? state; }
export function readableDate(raw: string) {
  const date = new Date(raw);
  return Number.isFinite(date.getTime()) ? date.toLocaleString() : '';
}
