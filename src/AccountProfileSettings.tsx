import { useCallback, useContext, useState } from 'react';
import { View } from 'react-native';
import ChevronDown from 'lucide-react-native/icons/chevron-down';
import { Field } from './AdminForm';
import { getProfile, languages, profileProblem, updateProfile, type ProfileFields } from './accountProfile';
import { Button, ReadStatus, Text, ThemeContext } from './controls';
import { useRead } from './useRead';
import { useWorkspaceWrite, WriteNotice } from './WorkspaceWrite';
import type { WorkspaceConnection } from './workspaces';

type Choice = {id:string;name:string};
export function SettingsChoice({label, value, options, choose, disabled, searchable}: {
  label:string; value:string; options:Choice[]; choose:(value:string)=>void; disabled?:boolean; searchable?:boolean;
}) {
  const {styles} = useContext(ThemeContext);
  const [open,setOpen] = useState(false);
  const [query,setQuery] = useState('');
  const [limit,setLimit] = useState(25);
  const list = options.filter(item => (item.name + item.id).toLowerCase().includes(query.trim().toLowerCase()));
  return <View style={styles.field}>
    <Button title={label + ' · ' + (options.find(row=>row.id===value)?.name || value || '跟随设备')} icon={ChevronDown}
      secondary disabled={disabled} expanded={open} onPress={() => {setOpen(!open);setQuery('');setLimit(25);}} />
    {open && <View style={styles.field}>
      {searchable && <Field label={'搜索' + label} value={query} set={v=>{setQuery(v);setLimit(25);}} />}
      {list.slice(0,limit).map(row => <Button key={row.id} title={row.name} secondary={row.id!==value} disabled={disabled}
        onPress={() => {choose(row.id);setOpen(false);}} />)}
      {list.length>limit && <Button title="显示更多" secondary onPress={() => setLimit(limit+25)} />}
      {!list.length && <Text style={styles.rowCaption}>没有匹配项。</Text>}
    </View>}
  </View>;
}
const emoji = ['🙂','👩‍💻','👨‍💻','🐱','🦊','🌻','🎨','🚀'];
const zones = (() => {
  const local = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const supported = (Intl as typeof Intl & {supportedValuesOf?:(type:'timeZone')=>string[]}).supportedValuesOf;
  const fallback = ['Asia/Shanghai','Asia/Singapore','Asia/Tokyo','Asia/Kolkata','Europe/London','Europe/Paris',
    'America/New_York','America/Chicago','America/Los_Angeles','Australia/Sydney','Pacific/Auckland'];
  let available: string[];
  try {available = supported?.('timeZone') ?? fallback;} catch {available = fallback;}
  return [...new Set(['UTC',local,...available].filter(Boolean))];
})();
export function AccountProfileSettings({connection,userId,refreshAccount}: {
  connection:WorkspaceConnection;userId:string;refreshAccount:()=>Promise<unknown>;
}) {
  const {styles} = useContext(ThemeContext);
  const read = useRead(useCallback(()=>getProfile(connection,userId),[connection,userId]));
  const [editing,setEditing] = useState<{base:ProfileFields;value:ProfileFields}>();
  const write = useWorkspaceWrite(userId);
  const values = editing?.value ?? read.data;
  const apply = (key:keyof ProfileFields,value:string) => {
    if (!values) return;
    setEditing({base:editing?.base ?? values,value:{...values,[key]:value}});
  };
  const problem = editing && profileProblem(editing.value,editing.base);
  return <View style={styles.form}>
    <ReadStatus {...read} label="个人资料" onRefresh={()=>void read.refresh()} />
    {values && !read.error && <>
      <Field label="显示名称" value={values.name} editable={!write.busy} set={value=>apply('name',value)} />
      <Field label="个人介绍" multiline value={values.profile_description} editable={!write.busy} set={value=>apply('profile_description',value)} />
      <Field label="头像图片地址或表情" value={values.avatar_url} editable={!write.busy} set={value=>apply('avatar_url',value)} />
      <View style={styles.actions}>{emoji.map(icon=><Button title={icon} key={icon} accessibilityLabel={'使用头像 '+icon} secondary
        disabled={write.busy} onPress={()=>apply('avatar_url','emoji:'+icon)} />)}</View>
      <SettingsChoice label="账号首选语言" value={values.language} disabled={write.busy}
        options={Object.entries(languages).map(([id,name])=>({id,name}))} choose={v=>apply('language',v)} />
      <SettingsChoice label="账号时区" value={values.timezone} searchable disabled={write.busy}
        options={[{id:'',name:'跟随设备'},...Array.from(new Set([...zones,values.timezone].filter(Boolean))).map(id=>({id,name:id}))]}
        choose={v=>apply('timezone',v)} />
      {!!problem && <Text style={styles.body}>{problem}</Text>}
      <View style={styles.actions}>
        <Button title="保存个人资料" disabled={!editing || !!problem || write.busy} onPress={()=> {
          if (editing) void write.run(async current=>{
            await updateProfile(connection,userId,editing.base,editing.value);
            if(current()) setEditing(undefined);
            return '个人资料已保存。';
          },()=>Promise.all([read.refresh(),refreshAccount()]));
        }} />
        {editing && <Button title="放弃修改" secondary danger disabled={write.busy} onPress={()=>setEditing(undefined)} />}
      </View>
    </>}
    <WriteNotice text={write.notice} />
  </View>;
}
