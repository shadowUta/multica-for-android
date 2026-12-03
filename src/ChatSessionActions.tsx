import { useCallback, useContext, useState } from 'react';
import { View } from 'react-native';
import Archive from 'lucide-react-native/icons/archive';
import Ellipsis from 'lucide-react-native/icons/ellipsis';
import Folder from 'lucide-react-native/icons/folder';
import Pencil from 'lucide-react-native/icons/pencil';
import Pin from 'lucide-react-native/icons/pin';
import { ConfirmAction, Field } from './AdminForm';
import { Button, IconButton, ReadStatus, ThemeContext } from './controls';
import { changeChat, deleteArchivedChat, type ChatChange } from './chatManagement';
import type { PersonalScope } from './inboxActions';
import type { readSession } from './personal';
import { listProjects } from './projects';
import { useRead } from './useRead';
import { useWorkspaceWrite, WriteNotice } from './WorkspaceWrite';

type Props = PersonalScope & {session: ReturnType<typeof readSession>; refresh: () => Promise<unknown>; disabled: boolean};

export function ChatSessionActions(props: Props) {
  const {styles} = useContext(ThemeContext);
  const {session, workspace, connection, userId} = props;
  const [open, setOpen] = useState(false);
  const [edit, setEdit] = useState<'title' | 'project'>();
  const [title, setTitle] = useState('');
  const [pages, setPages] = useState<number[]>([0]);
  const offset = pages[pages.length - 1];
  const projects = useRead(useCallback(() => listProjects(connection, workspace, offset), [connection, workspace, offset]),
    30000, 0, undefined, open && edit === 'project');
  const write = useWorkspaceWrite(JSON.stringify([workspace.id, userId, session.id]));
  const locked = props.disabled || write.busy;
  function save(change: ChatChange) {
    void write.run(async current => {
      await changeChat(props, session.id, change);
      if (current()) setEdit(undefined);
      return '会话设置已保存。';
    }, props.refresh);
  }
  return <View style={styles.field}>
    <View style={styles.actions}><IconButton icon={Ellipsis} label={'管理会话，' + session.title} expanded={open} disabled={locked}
      onPress={() => {setOpen(!open); setEdit(undefined); write.clearNotice();}} /></View>
    {open && <View style={styles.field}>
      <View style={styles.actions}>
        <Button secondary icon={Pencil} title="重命名" disabled={locked} onPress={() => {setTitle(session.title); setEdit('title');}} />
        {!session.archived && <Button secondary icon={Pin} title={session.pinned ? '取消置顶' : '置顶'} disabled={locked} onPress={() => save({pinned: !session.pinned})} />}
        {!session.archived && <Button secondary icon={Folder} title="关联项目" disabled={locked} onPress={() => {setPages([0]); setEdit('project');}} />}
      </View>
      {edit === 'title' && <View style={styles.field}>
        <Field label="会话名称" value={title} set={setTitle} editable={!locked} />
        <Button title="保存名称" disabled={locked || !title.trim() || [...title.trim()].length > 200} onPress={() => save({title})} />
      </View>}
      {edit === 'project' && <View style={styles.field}>
        <ReadStatus {...projects} label="可关联项目" onRefresh={() => void projects.refresh()} />
        <Button secondary title="清除关联项目" disabled={locked || !session.projectId} onPress={() => save({project_id:null})} />
        {!projects.error && projects.data?.projects.map(p => <Button key={p.id} title={p.title} disabled={locked || session.projectId === p.id}
          icon={Folder} secondary onPress={() => save({project_id:p.id})} />)}
        <View style={styles.actions}>{pages.length > 1 && <Button secondary title="上一页项目" onPress={() => setPages(pages.slice(0,-1))} />}
          {projects.data?.nextOffset !== undefined && <Button secondary title="下一页项目" onPress={() => setPages([...pages, projects.data!.nextOffset!])} />}</View>
      </View>}
      {session.archived ? <>
        <Button secondary icon={Archive} title="恢复会话" disabled={locked} onPress={() => save({archived:false})} />
        <ConfirmAction title="永久删除会话" prompt={'“' + session.title + '”中的消息将被永久删除。'} disabled={locked}
          run={() => void write.run(async () => {await deleteArchivedChat(props, session.id); return '会话已删除。';}, props.refresh)} />
      </> : <ConfirmAction title="归档会话" prompt="归档会结束这个会话中排队或正在进行的任务。之后可在归档列表找回聊天记录。" disabled={locked}
        run={() => save({archived:true})} />}
      <WriteNotice text={write.notice} />
    </View>}
  </View>;
}
