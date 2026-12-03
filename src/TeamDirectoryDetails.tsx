import { useCallback, useContext, useState } from 'react';
import { View } from 'react-native';
import { type AdminScope, roleNames } from './administrationApi';
import { actorWork, memberProfile, squadBriefs, squadPresence, type DirectoryLinks, type WorkRelation } from './teamDirectory';
import { Button, ReadStatus, Text, ThemeContext } from './controls';
import { displayTime } from './MessageMetadata';
import { ReadingBody } from './ReadingBody';
import { useForegroundRead } from './useForegroundRead';

type Props = AdminScope & DirectoryLinks & {invalidation:number};
function ActorIssues({workspace,connection,userId,type,id,relation,invalidation,onOpenDirectoryIssue}: Props & {
  type:'member'|'squad'; id:string; relation:WorkRelation;
}) {
  const {styles} = useContext(ThemeContext);
  const [offset,setOffset] = useState(0);
  const read = useForegroundRead(useCallback(()=>actorWork({workspace,connection,userId},type,id,relation,offset),
    [workspace,connection,userId,type,id,relation,offset]),30_000,invalidation);
  return <View style={styles.field}><ReadStatus {...read} heading={type==='squad'?'小队最近工作':relation==='assigned'?'负责的议题':'创建的议题'}
    onRefresh={()=>void read.refresh()}/>
    {read.data?.total===0 && <Text style={styles.body}>没有可见议题。</Text>}
    {read.data?.issues.map(issue=><View key={issue.id} style={styles.detailSection}>
      <Text style={styles.rowCaption}>{issue.identifier} · {issue.statusName || issue.status}{issue.updatedAt?' · '+displayTime(issue.updatedAt):''}</Text>
      {onOpenDirectoryIssue ? <Button secondary title={issue.title} onPress={()=>onOpenDirectoryIssue(issue.id)}/> : <Text style={styles.label}>{issue.title}</Text>}
    </View>)}
    {offset>0 && <Button secondary title="上一页议题" onPress={()=>setOffset(Math.max(0,offset-10))}/>}
    {read.data && offset+10<read.data.total && <Button secondary title="下一页议题" onPress={()=>setOffset(offset+10)}/>}
  </View>;
}

export function MemberProfile(props: Props & {id:string;onClose:()=>void;backLabel?:string}) {
  const {styles} = useContext(ThemeContext);
  const {workspace,connection,userId,id,invalidation} = props;
  const [relation,setRelation] = useState<WorkRelation>('assigned');
  const read = useForegroundRead(useCallback(()=>memberProfile({workspace,connection,userId},id),[workspace,connection,userId,id]),30_000,invalidation);
  return <View style={styles.form}><Button secondary title={props.backLabel ?? '返回成员列表'} onPress={props.onClose}/>
    <ReadStatus {...read} heading={read.data?.actor.name ?? '成员资料'} onRefresh={()=>void read.refresh()}/>
    {read.data && <>
      <Text style={styles.rowCaption}>{roleNames[read.data.actor.role]}{id===userId?' · 你':''}</Text>
      {!!read.data.actor.email && <Text selectable style={styles.body}>{read.data.actor.email}</Text>}
      {!!read.data.actor.joined && <Text style={styles.rowCaption}>加入于 {displayTime(read.data.actor.joined)}</Text>}
      {!!read.data.agents.length && <View style={styles.field}><Text style={styles.label}>名下智能体</Text>
        {read.data.agents.map(agent=>props.onOpenDirectoryAgent ?
          <Button key={agent.id} secondary title={agent.name} onPress={()=>props.onOpenDirectoryAgent?.(agent.id)}/> :
          <Text key={agent.id} style={styles.body}>{agent.name}</Text>)}</View>}
      <View style={styles.actions}><Button secondary title="按负责人" disabled={relation==='assigned'} onPress={()=>setRelation('assigned')}/>
        <Button secondary title="按创建人" disabled={relation==='created'} onPress={()=>setRelation('created')}/></View>
      <ActorIssues key={relation} {...props} type="member" relation={relation} />
    </>}
  </View>;
}

const statuses: Record<string,string> = {working:'工作中',idle:'空闲',offline:'离线',unstable:'连接不稳定',archived:'已归档'};
export function SquadInsights(props: Props & {id:string; canManage:boolean; people:{id:string;name:string;type:string}[]}) {
  const {styles} = useContext(ThemeContext);
  const {workspace,connection,userId,id,invalidation,people} = props;
  const [tab,setTab] = useState<'work'|'status'|'briefs'>();
  const name = (type:string,id:string) => people.find(p=>p.id===id && p.type===type)?.name ?? (type==='agent'?'智能体':'成员');
  const load = useCallback(async ()=>{
    const scope={workspace,connection,userId};
    if (tab==='status') return {status:await squadPresence(scope,id)};
    if (tab==='briefs' && props.canManage) return {briefs:await squadBriefs(scope,id)};
    return {};
  },[workspace,connection,userId,id,tab,props.canManage]);
  const read = useForegroundRead(load,30_000,invalidation);
  return <View style={styles.field}><View style={styles.actions}>
    <Button secondary title="小队最近工作" onPress={()=>setTab(tab==='work'?undefined:'work')} />
    <Button secondary title="成员工作状态" onPress={()=>setTab(tab==='status'?undefined:'status')} />
    {props.canManage && <Button secondary title="查看交接简报" onPress={()=>setTab(tab==='briefs'?undefined:'briefs')}/>}
  </View>
    {tab==='work' && <ActorIssues {...props} type="squad" relation="assigned"/>}
    {(tab==='status' || (tab==='briefs' && props.canManage)) && <ReadStatus {...read} label="小队详情" onRefresh={()=>void read.refresh()}/>}
    {tab==='status' && read.data?.status?.map(member=><View key={member.type+member.id} style={styles.detailSection}>
      <Text style={styles.label}>{name(member.type,member.id)}</Text>
      <Text style={styles.rowCaption}>{statuses[member.status] ?? (member.status || '未提供状态')}{member.last?' · '+displayTime(member.last):''}</Text>
      {member.issues.map(issue=>props.onOpenDirectoryIssue ?
        <Button secondary key={issue.id} title={issue.identifier+' · '+issue.title} onPress={()=>props.onOpenDirectoryIssue?.(issue.id)}/> :
        <Text key={issue.id} style={styles.body}>{issue.identifier} · {issue.title}</Text>)}
    </View>)}
    {tab==='status' && read.data?.status?.length===0 && <Text style={styles.body}>暂无成员工作状态。</Text>}
    {tab==='briefs' && props.canManage && read.data?.briefs && <>
      <Text style={styles.rowCaption}>{read.data.briefs.mode==='leader'?'负责人交接':'直接交接'}</Text>
      {read.data.briefs.briefs.map(brief=><View key={brief.id} style={styles.detailSection}>
        <Text style={styles.label}>{name('agent',brief.id)} · {brief.leader?'负责人':'队员'}</Text>
        <ReadingBody source={brief.body} label="交接简报"/></View>)}
    </>}
  </View>;
}
