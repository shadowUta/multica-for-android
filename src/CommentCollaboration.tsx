import { useCallback, useContext, useState } from 'react';
import { AppState, View } from 'react-native';
import { Field } from './AdminForm';
import { currentComment, mutateComment, previewEditedComment, type CommentMutation } from './commentActions';
import type { DiscussionComment } from './comments';
import type { CollaborationScope } from './issueCollaboration';
import type { IssueDraftStorage } from './IssueEditor';
import { Button, ReadStatus, Text, ThemeContext } from './controls';
import { useForegroundRead } from './useForegroundRead';
import { useWorkspaceForm } from './useWorkspaceForm';
import { useWorkspaceWrite, WriteNotice } from './WorkspaceWrite';

type Props = { scope:CollaborationScope; comment:DiscussionComment; storage:IssueDraftStorage; invalidation:number; changed:()=>void };
const emojiChoices = ['👍','❤️','🎉','👀','🚀','🙏','👎','😄'];
export function CommentCollaboration(props:Props) {
  const { styles } = useContext(ThemeContext);
  const [open,setOpen] = useState(false);
  const { comment } = props;
  const counts = new Map<string,number>();
  for (const r of comment.reactions ?? []) counts.set(r.emoji,(counts.get(r.emoji) ?? 0)+1);
  return <View style={styles.field}>
    {comment.resolved && <Text style={styles.positiveStatus}>已标记为讨论解决方案</Text>}
    {counts.size > 0 && <Text style={styles.rowCaption}>{[...counts].map(([emoji,count]) => emoji + ' ' + count).join('  ')}</Text>}
    <Button title={open ? '收起评论操作' : '评论操作'} secondary expanded={open}
      accessibilityLabel={(open ? '收起评论操作 · ' : '评论操作 · ') + (comment.content.slice(0,32) || '评论')}
      onPress={() => setOpen(!open)} />
    {open && <CommentOptions {...props}/>}
  </View>;
}

function CommentOptions({ scope, comment, storage, invalidation, changed }:Props) {
  const { styles } = useContext(ThemeContext);
  const {connection,workspace,userId,issueId,projectId} = scope;
  // The parent reads its discussion page periodically. Re-read only on a changed revision or identity.
  const read = useCallback(() => currentComment({ connection,workspace,userId,issueId,projectId },comment,() => true),
    [connection,workspace,userId,issueId,projectId,comment.id,comment.content,comment.revision]);
  const snapshot = useForegroundRead(read,30_000,invalidation);
  const action = useWorkspaceWrite(comment.id);
  const form = useWorkspaceForm({ ...scope,...storage },'comment.edit/' + issueId + '/' + (projectId || '-') + '/' + comment.id,
    { content:'', base:'', revision:'' });
  const [editing,setEditing] = useState(false);
  const [reactions,setReactions] = useState(false);
  const [confirm,setConfirm] = useState<{ value:DiscussionComment; command:CommentMutation }>();
  const data = !snapshot.error ? snapshot.data : undefined;
  const item = data?.value;
  const hasDraft = !!form.value.revision;
  const stale = hasDraft && (item?.revision !== Number(form.value.revision) || item?.content !== form.value.base);
  const content = hasDraft ? form.value.content : item?.content ?? '';
  const disabled = action.busy || !item || !form.ready || !!form.error;
  function perform(value:DiscussionComment, command:CommentMutation) {
    void action.run(async live => {
      const entry = command.kind === 'edit' || command.kind === 'delete' ? await form.flush() : undefined;
      await mutateComment(scope,value,command,() => live() && AppState.currentState === 'active');
      if (entry) await form.clear(entry);
      if (live()) { setEditing(false); setConfirm(undefined); changed(); }
      return '评论已更新。';
    },snapshot.refresh);
  }
  return <View style={styles.form}>
    <ReadStatus {...snapshot} label="评论操作" onRefresh={() => void snapshot.refresh()} />
    {item && <>
      <View style={styles.actions}>
        <Button title="回应表情" secondary expanded={reactions} disabled={disabled} onPress={() => setReactions(!reactions)} />
        <Button title={item.resolved ? '取消解决标记' : '标记为解决方案'} secondary disabled={disabled}
          onPress={() => setConfirm({ value:item,command:{kind:'resolve',value:!item.resolved} })}/>
        {data?.canManage && !!item.revision && <>
          {!item.supplement && <Button title={editing ? '收起编辑' : hasDraft ? '继续编辑草稿' : '编辑评论'} secondary
            disabled={disabled} onPress={() => { setEditing(!editing); setConfirm(undefined); }} />}
          <Button title="删除评论" danger secondary disabled={disabled}
            onPress={() => setConfirm({ value:item,command:{kind:'delete'} })} />
        </>}
      </View>
      {reactions && <View style={styles.actions}>{[...new Set([...emojiChoices,...(item.reactions ?? []).map(r => r.emoji)])].map(emoji => {
        const mine = item.reactions?.some(r => r.actor === scope.userId && r.type === 'member' && r.emoji === emoji);
        return <Button key={emoji} secondary={!mine} title={emoji} disabled={disabled}
          accessibilityLabel={(mine ? '撤回回应 ' : '回应 ') + emoji} onPress={() => perform(item,{ kind:'reaction',emoji,value:!mine })} />;
      })}</View>}
      {editing && data?.canManage && !item.supplement && <>
        <Field label="修改评论正文" value={content} multiline editable={!disabled} set={text => {
          form.change({ content:text,base:hasDraft ? form.value.base : item.content,revision:hasDraft ? form.value.revision : String(item.revision) });
          setConfirm(undefined);
        }}/>
        {stale && <View style={styles.field}>
          <Text style={styles.notice}>原评论已更新，请对照服务端正文后继续。</Text>
          <Text selectable style={styles.body}>{item.content}</Text>
          <Button title="沿用本机草稿继续编辑" secondary disabled={disabled}
            onPress={() => { form.change({ base:item.content,revision:String(item.revision) }); setConfirm(undefined); }} />
        </View>}
        {hasDraft && <Button title="放弃本机评论修改" secondary danger disabled={disabled} onPress={() => void action.run(async () => {
          await form.clear(await form.flush()); setConfirm(undefined); return '本机修改已清除。';
        })}/>}
        <Button title="预览评论修改" disabled={disabled || stale || !content.trim() || content === item.content}
          onPress={() => void action.run(async live => {
            const preview = await previewEditedComment(scope,item,content,() => live() && AppState.currentState === 'active');
            if (live()) setConfirm({ value:item,command:{kind:'edit',content,preview} });
            return '';
          },snapshot.refresh)}/>
      </>}
      {confirm && <View style={styles.confirmation}>
        {confirm.command.kind === 'edit' ? <>
          <Text selectable style={styles.body}>{confirm.command.content}</Text>
          <Text style={styles.body}>预计唤起 · {confirm.command.preview.agents.map(a => a.name).join('、') || '无'}</Text>
          {confirm.command.preview.blocked > 0 && <Text style={styles.notice}>{confirm.command.preview.blocked} 个提及不会触发。</Text>}
        </> : <Text style={styles.body}>{confirm.command.kind === 'delete' ? '删除这条评论及其附件？已有回复将保留。' :
          confirm.command.kind === 'resolve' && confirm.command.value ? '这条评论将成为本讨论的解决方案，替换之前的标记。' : '移除此讨论的解决标记？'}</Text>}
        <View style={styles.actions}>
          <Button title={confirm.command.kind === 'delete' ? '确认删除评论' : '确认修改评论'} danger={confirm.command.kind === 'delete'}
            disabled={disabled || confirm.command.kind === 'edit' && stale} onPress={() => perform(confirm.value,confirm.command)} />
          <Button title="取消本次操作" secondary danger disabled={disabled} onPress={() => setConfirm(undefined)}/>
        </View>
      </View>}
      {form.error && <Button title={form.error + ' 重试'} secondary onPress={form.retry}/>}
    </>}
    <WriteNotice text={action.notice}/>
  </View>;
}
