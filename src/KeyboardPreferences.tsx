import {createContext,useContext,useEffect,useRef,useState,type ReactNode} from 'react';
import {View} from 'react-native';
import type {SessionStorage} from './session';
import {useDevicePreference} from './useDevicePreference';
import {Button,Text,ThemeContext} from './controls';
import {SettingsChoice} from './AccountProfileSettings';
import type {WorkspaceTab} from './NavigationShell';
import {observeShortcuts} from './keyboardNavigation';

const labels:Record<WorkspaceTab,string>={home:'主页',search:'工作区搜索',issues:'议题',projects:'项目',docs:'文档',inbox:'收件箱',
  chat:'智能体聊天',memberChat:'成员聊天',administration:'工作区管理',usage:'用量看板',devices:'团队',automations:'自动化'};
const initial:WorkspaceTab[]=['home','inbox','issues','projects','docs','chat','memberChat','devices','usage'];
const defaults={enabled:true,slots:initial};
type Bindings=typeof defaults;
const Shortcuts=createContext({values:defaults,save:(_v:Bindings)=>{},notice:''});
function valid(raw:unknown):raw is Bindings{
  const v=raw as Partial<Bindings>|null;
  return !!v&&typeof v.enabled==='boolean'&&Array.isArray(v.slots)&&v.slots.length===9&&v.slots.every(t=>Object.hasOwn(labels,t))&&new Set(v.slots).size===9;
}
export function KeyboardPreferencesProvider({children,storage}:{children:ReactNode;storage:SessionStorage}){
  const state=useDevicePreference(storage,defaults,valid);
  return <Shortcuts.Provider value={state}>{children}</Shortcuts.Provider>;
}
export function useNavigationShortcuts(enabled:boolean,navigate:(tab:WorkspaceTab)=>void){
  const {values}=useContext(Shortcuts);
  const next=useRef(navigate);
  useEffect(()=>{next.current=navigate;},[navigate]);
  useEffect(()=>{
    if(!enabled||!values.enabled)return;
    return observeShortcuts(code=>{
      const tab=code==='search'?'search':/^[1-9]$/.test(code)?values.slots[Number(code)-1]:undefined;
      if(tab)next.current(tab);
    });
  },[enabled,values]);
}
export function KeyboardPreferences(){
  const {values,save,notice}=useContext(Shortcuts),{styles}=useContext(ThemeContext);
  const [expanded,expand]=useState(false);
  function assign(index:number,tab:WorkspaceTab){
    const slots=[...values.slots],other=slots.indexOf(tab);
    if(other>=0)slots[other]=slots[index];
    slots[index]=tab;
    save({...values,slots});
  }
  return <View style={styles.field}>
    <Button secondary title="外接键盘快捷键" expanded={expanded} onPress={()=>expand(!expanded)}/>
    {expanded&&<><Button secondary title={values.enabled?'停用键盘快捷键':'启用键盘快捷键'} onPress={()=>save({...values,enabled:!values.enabled})}/>
      {values.enabled&&<><Text style={styles.rowCaption}>Ctrl + K 打开搜索。Alt 加数字可直达下列页面。</Text>
        {values.slots.map((tab,i)=><SettingsChoice key={i} label={'Alt + '+(i+1)} value={tab}
          options={Object.entries(labels).map(([id,name])=>({id,name}))} choose={v=>assign(i,v as WorkspaceTab)}/>)}
        <Button secondary title="恢复默认快捷键" onPress={()=>save(defaults)}/></>}
      {!!notice&&<Text style={styles.rowCaption}>{notice}</Text>}</>}
  </View>;
}
