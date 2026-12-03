import {useCallback,useContext,useState} from 'react';
import {View} from 'react-native';
import MessageCircle from 'lucide-react-native/icons/message-circle';
import Settings2 from 'lucide-react-native/icons/settings-2';
import {SettingsChoice} from './AccountProfileSettings';
import {Button,ReadStatus,Text,ThemeContext} from './controls';
import {listChatAgents} from './personal';
import type {SessionStorage} from './session';
import {useDevicePreference} from './useDevicePreference';
import {useRead} from './useRead';
import type {Agent,WorkspaceScope,WorkspaceConnection} from './workspaces';
const defaults={agent:''};
function valid(raw:unknown):raw is typeof defaults {
  return !!raw && typeof (raw as typeof defaults).agent==='string' && /^[\w-]*$/.test((raw as typeof defaults).agent);
}
export function QuickChatChoice({storage,workspace,connection,userId,last,disabled,start}:{storage:SessionStorage;workspace:WorkspaceScope;
  connection:WorkspaceConnection;userId:string;last?:string;disabled:boolean;start:(agent:Agent)=>void}){
  const {values,save,notice}=useDevicePreference(storage,defaults,valid),{styles}=useContext(ThemeContext),[edit,setEdit]=useState(false);
  const read=useRead(useCallback(()=>listChatAgents(connection,workspace,userId),[connection,workspace,userId]),30000,0,undefined,edit||!!values.agent||!!last);
  const agents=read.error?undefined:read.data;
  const chosen=agents?.find(a=>a.id===values.agent)??agents?.find(a=>a.id===last);
  return <View style={styles.field}>
    <View style={styles.actions}>
      {chosen&&<Button title={'问 '+chosen.name} icon={MessageCircle} disabled={disabled} onPress={()=>start(chosen)}/>}
      <Button title="快捷聊天设置" icon={Settings2} secondary expanded={edit} onPress={()=>setEdit(!edit)}/>
    </View>
    {edit&&<>
      <ReadStatus {...read} label="可用智能体" onRefresh={()=>void read.refresh()}/>
      {agents&&<SettingsChoice label="快捷聊天对象" value={agents.some(a=>a.id===values.agent)?values.agent:'last'}
        options={[{id:'last',name:'上次聊天的智能体'},...agents.map(a=>({id:a.id,name:a.name}))]} searchable
        choose={id=>save({agent:id==='last'?'':id})}/>}
      <Text style={styles.rowCaption}>选择保存在本机当前账号和工作区。</Text>
    </>}
    {!!notice&&<Text style={styles.rowCaption}>{notice}</Text>}
  </View>;
}
