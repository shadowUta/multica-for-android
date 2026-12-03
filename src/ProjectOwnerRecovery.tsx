import {useCallback,useContext,useMemo,useState} from 'react';
import {Modal,ScrollView,View} from 'react-native';
import FolderLock from 'lucide-react-native/icons/folder-lock';
import type {AdminScope} from './administrationApi';
import {Button,EmptyState,ReadStatus,Text,ThemeContext} from './controls';
import {isProjectRecoveryOwner,joinOwnerProject,listOwnerProjects} from './projectOperationsApi';
import {useProjectAction} from './ProjectOperationControls';
import {useForegroundRead} from './useForegroundRead';
import {WriteNotice} from './WorkspaceWrite';

type Props = AdminScope & {invalidation:number;onSelect:(id:string)=>void;onChanged:()=>void};
export function ProjectOwnerRecovery({workspace,connection,userId,invalidation,onSelect,onChanged}:Props) {
  const scope = useMemo(() => ({workspace,connection,userId}),[workspace,connection,userId]);
  const owner = useForegroundRead(useCallback(() => isProjectRecoveryOwner(scope),[scope]),30_000,invalidation);
  const [open,setOpen] = useState(false);
  return owner.data === true ? <>
    <Button secondary title="找回私有项目" icon={FolderLock} onPress={() => setOpen(true)}/>
    {open && <Directory scope={scope} invalidation={invalidation} close={() => setOpen(false)} onSelect={id => {setOpen(false);onSelect(id);}} onChanged={onChanged}/>}
  </> : null;
}
function Directory({scope,invalidation,close,onSelect,onChanged}: {scope:AdminScope;invalidation:number;close:()=>void;
  onSelect:(id:string)=>void;onChanged:()=>void}) {
  const {styles,colors} = useContext(ThemeContext);
  const read = useForegroundRead(useCallback(() => listOwnerProjects(scope),[scope]),20_000,invalidation);
  const [target,setTarget] = useState<Awaited<ReturnType<typeof listOwnerProjects>>[number]>();
  const action = useProjectAction(scope.workspace.id);
  const selected = target && read.data?.find(p => p.id === target.id && p.title === target.title && !p.joined);
  const back = () => {if (action.busy) return; if (target) setTarget(undefined); else close();};
  return <Modal animationType="slide" onRequestClose={back}>
    <ScrollView style={[styles.workspaceFrame,{backgroundColor:colors.background}]} contentContainerStyle={[styles.paneContent,styles.widePane]}>
      <View style={styles.form}><Button title="返回" secondary disabled={action.busy} onPress={back}/>
        <ReadStatus heading="找回私有项目" label="私有项目" {...read} onRefresh={() => void read.refresh()}/>
        {read.data && <>
          <Text style={styles.body}>工作区所有者可查看私有项目名称和成员。加入项目后可访问其中的议题与资源，原成员会收到通知。</Text>
          {!read.data.length && <EmptyState>此工作区没有私有项目。</EmptyState>}
          {read.data.map(p => <View style={styles.detailSection} key={p.id}>
            <Text style={styles.rowTitle}>{p.title}</Text>
            <Text style={styles.rowCaption}>{p.archived ? '已归档 · ' : ''}{p.joined ? '已加入' : '未加入'} · {p.members.length} 位成员</Text>
            {!!p.members.length && <Text style={styles.body}>{p.members.map(m => m.name).join('、')}</Text>}
            {p.joined ? <Button secondary title="打开项目" accessibilityLabel={'打开 ' + p.title} disabled={action.busy} onPress={() => onSelect(p.id)}/> :
              selected?.id === p.id ? <>
                <Text style={styles.body}>以所有者身份加入「{p.title}」并通知现有成员？</Text>
                <View style={styles.actions}><Button title="确认加入项目" disabled={action.busy} onPress={() => void action.run(async live => {
                  await joinOwnerProject(scope,selected,live);
                  if (live()) {setTarget(undefined);onChanged();}
                  return '已加入私有项目。';
                },read.refresh)}/><Button title="取消" secondary disabled={action.busy} onPress={() => setTarget(undefined)}/></View>
              </> : <Button secondary title="加入项目" accessibilityLabel={'加入 ' + p.title} disabled={action.busy} onPress={() => setTarget(p)}/>}
          </View>)}
        </>}<WriteNotice text={action.notice}/>
      </View></ScrollView></Modal>;
}
