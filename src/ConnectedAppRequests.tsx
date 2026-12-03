import {useCallback,useContext,useState} from 'react';
import {View} from 'react-native';
import {AuthError,object} from './auth';
import {Field} from './AdminForm';
import {appRequests,decideAppRequest,type AppRequest} from './connectedApps';
import {Button,EmptyState,ReadStatus,Text,ThemeContext} from './controls';
import {useIntegrationAction,type IntegrationPanelProps} from './IntegrationControls';
import {displayTime} from './MessageMetadata';
import {useForegroundRead} from './useForegroundRead';
import {WriteNotice} from './WorkspaceWrite';

const states:Record<string,string>={pending:'待处理',approved:'已同意',rejected:'已拒绝',failed:'执行失败',expired:'已过期',cancelled:'已取消'};
export function ConnectedAppRequests({scope,invalidation,onBusy}:IntegrationPanelProps) {
  const {styles}=useContext(ThemeContext);
  const [pages,setPages]=useState(['']);
  const cursor=pages[pages.length-1];
  const read=useForegroundRead(useCallback(()=>appRequests(scope,cursor),[scope,cursor]),20_000,invalidation);
  const action=useIntegrationAction(scope.userId,onBusy);
  const [target,setTarget]=useState<{base:AppRequest;choice:'approve'|'reject'}>();
  const [details,setDetails]=useState('');
  const [edit,setEdit]=useState(false);
  const reviewed=target&&read.data?.items.find(r=>r.id===target.base.id&&r.canDecide);
  function choose(base:AppRequest,choice:'approve'|'reject') {
    setTarget({base,choice});setDetails('');setEdit(false);
  }
  return <View style={styles.form}><ReadStatus {...read} heading="应用审批" label="审批记录" onRefresh={()=>void read.refresh()}/>
    {read.data && <>
      {!read.data.items.length&&<EmptyState>暂无应用审批请求。</EmptyState>}
      {read.data.items.map(r=><View key={r.id} style={styles.detailSection}>
        <Text style={styles.rowTitle}>{r.slug} · {r.tool||'连接账号'}</Text>
        <Text style={styles.body}>{r.summary}</Text><Text style={styles.rowCaption}>{states[r.status]||r.status} · {r.scope==='team'?'团队账号':'个人账号'} · {displayTime(r.at)}</Text>
        {!!r.expires&&r.status==='pending'&&<Text style={styles.rowCaption}>到期 · {displayTime(r.expires)}</Text>}
        {reviewed?.id===r.id&&target ? <>
          {target.choice==='approve'?<>
            <Text style={styles.body}>{r.kind==='connect'?'批准后授权连接此账号。':'批准后服务将执行此次工具调用。'}{r.adds?'同时会把此应用添加到智能体。':''}</Text>
            {r.args&&<><Button secondary title={edit?'收起调用参数':'查看或修改调用参数'} onPress={()=>{setEdit(!edit);setDetails(JSON.stringify(r.args,null,2));}}/>
              {edit&&<Field label="调用参数 JSON" multiline value={details} set={setDetails}/>}</>}
          </>:<Field label="拒绝原因（可选）" value={details} set={setDetails}/>}
          <View style={styles.actions}><Button title={target.choice==='approve'?'确认批准':'确认拒绝'} danger={target.choice==='reject'} disabled={action.busy}
            onPress={()=>void action.run(async live=>{
              let body:Record<string,unknown>|string|undefined;
              if(target.choice==='approve'&&edit) {try{body=object(JSON.parse(details));}catch{throw new AuthError('request');}}
              if(target.choice==='reject') body=details.trim();
              const result=await decideAppRequest(scope,target.base,target.choice,body,live);
              if(live()){setTarget(undefined);setDetails('');}
              return states[result]||result;
            },read.refresh)}/><Button secondary title="取消" disabled={action.busy} onPress={()=>{setTarget(undefined);setDetails('');}}/></View>
        </>:r.canDecide&&<View style={styles.actions}><Button title="批准" secondary onPress={()=>choose(r,'approve')}/>
          <Button title="拒绝" secondary danger onPress={()=>choose(r,'reject')}/></View>}
      </View>)}
      <View style={styles.actions}>{pages.length>1&&<Button title="较新记录" secondary onPress={()=>setPages(p=>p.slice(0,-1))}/>}
        {!!read.data.next&&<Button title="更早记录" secondary onPress={()=>setPages([...pages,read.data!.next])}/>}</View>
    </>}<WriteNotice text={action.notice}/></View>;
}
