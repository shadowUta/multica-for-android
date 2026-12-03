import {createContext,useCallback,useContext,useLayoutEffect,useMemo,useRef,useState,type ReactNode} from 'react';
import {View} from 'react-native';
import PaletteIcon from 'lucide-react-native/icons/palette';
import Download from 'lucide-react-native/icons/download';
import FolderOpen from 'lucide-react-native/icons/folder-open';
import {Button,Text,ThemeContext,ReadStatus} from './controls';
import {ConfirmAction} from './AdminForm';
import {useDevicePreference} from './useDevicePreference';
import {useRead} from './useRead';
import {importTheme,initialLibrary,themedPalette,themeStore,validLibrary,type Library,type NativeTheme} from './installedThemes';
import {pickTheme,unpackTheme} from './themeArchive';
import {makeTheme,previewTheme} from './theme';
import type {SessionStorage} from './session';
import type {WorkspaceConnection} from './workspaces';

const LibraryContext=createContext({values:initialLibrary,save:(_v:Library)=>{},notice:''});
export function ThemeLibraryProvider({storage,children}:{storage:SessionStorage;children:ReactNode}){
  const state=useDevicePreference(storage,initialLibrary,validLibrary);
  const base=useContext(ThemeContext),selected=state.values.themes.find(t=>t.id===state.values.selected);
  const effective=useMemo(()=>{
    const colors=selected?.[base===previewTheme.dark?'dark':'light'];
    return colors&&Object.keys(colors).length?makeTheme(themedPalette(base.colors,colors)):base;
  },[base,selected]);
  return <LibraryContext.Provider value={state}><ThemeContext.Provider value={effective}>{children}</ThemeContext.Provider></LibraryContext.Provider>;
}
export function ThemeLibrary({connection}:{connection:WorkspaceConnection}){
  const {values,save,notice}=useContext(LibraryContext),{styles}=useContext(ThemeContext);
  const [open,setOpen]=useState(false),[store,setStore]=useState(false),[busy,setBusy]=useState(false),[feedback,report]=useState('');
  const [candidate,preview]=useState<NativeTheme>();
  const live=useRef(false),running=useRef(false);
  useLayoutEffect(()=>{live.current=true;return ()=>{live.current=false;};},[]);
  const catalog=useRead(useCallback(()=>themeStore(connection),[connection]),120000,0,undefined,open&&store);
  async function loadTheme(item?:NonNullable<typeof catalog.data>[number]){
    if(running.current)return;
    running.current=true;setBusy(true);report('');preview(undefined);
    try{
      const archive=item&&connection.downloadThemePackage?await unpackTheme(await connection.downloadThemePackage(item.id,item.size)):item?null:await pickTheme();
      if(archive&&live.current)preview(importTheme(archive,item));
    }catch{if(live.current)report('无法读取主题。请选用 1 MiB 以内、含 manifest.json 和 theme.css 的 Multica 主题 ZIP。');}
    finally{running.current=false;if(live.current)setBusy(false);}
  }
  function apply(){
    if(!candidate)return;
    const existing=values.themes.filter(t=>t.id!==candidate.id);
    if(existing.length>=24){report('本机最多保存 24 个主题，请先移除一个。');return;}
    save({selected:candidate.id,themes:[...existing,candidate]});preview(undefined);
  }
  return <View style={styles.field}>
    <Button title="配色主题" secondary icon={PaletteIcon} expanded={open} onPress={()=>setOpen(!open)} disabled={busy}/>
    {open&&<>
      <Text style={styles.rowCaption}>从主题中提取适合原生界面的浅色和深色配色，保存在本机。</Text>
      <Button title="Android 默认配色" secondary={!!values.selected} disabled={busy} onPress={()=>save({...values,selected:''})}/>
      {values.themes.map(t=><View key={t.id} style={styles.actions}>
        <Button title={t.name+(t.version?' · '+t.version:'')} secondary={t.id!==values.selected} disabled={busy} onPress={()=>save({...values,selected:t.id})}/>
        <ConfirmAction title={'移除 '+t.name} prompt="从本机移除这个主题？" disabled={busy} run={()=>save({
          themes:values.themes.filter(item=>item.id!==t.id),selected:values.selected===t.id?'':values.selected})}/>
      </View>)}
      <View style={styles.actions}>
        <Button title="导入主题 ZIP" icon={FolderOpen} secondary disabled={busy} onPress={()=>void loadTheme()}/>
        {connection.downloadThemePackage&&<Button title="主题商店" icon={Download} expanded={store} secondary disabled={busy} onPress={()=>setStore(!store)}/>}
      </View>
      {store&&<>
        <ReadStatus {...catalog} label="主题目录" onRefresh={()=>void catalog.refresh()}/>
        {catalog.data&&!catalog.error&&(!catalog.data.length?<Text style={styles.body}>服务没有发布主题。</Text>:catalog.data.map(t=><View key={t.id} style={styles.listRow}>
          <Button title={t.name+' · '+t.version} secondary disabled={busy||t.size>1024*1024} onPress={()=>void loadTheme(t)}/>
          {!!t.description&&<Text style={styles.rowCaption}>{t.description}</Text>}
        </View>))}
      </>}
      {candidate&&<View style={styles.field}><Text style={styles.rowTitle}>{candidate.name}</Text>
        {(['light','dark'] as const).map(mode=>{
          const colors=candidate[mode];if(!Object.keys(colors).length)return null;
          const p=themedPalette(previewTheme[mode].colors,colors);
          return <View key={mode} style={[styles.listRow,{backgroundColor:p.background,borderColor:p.border}]}>
            <Text style={[styles.label,{color:p.text}]}>{mode==='light'?'浅色预览':'深色预览'}</Text><Text style={[styles.body,{color:p.muted}]}>工作区 · 文档与讨论</Text>
          </View>;
        })}
        <View style={styles.actions}><Button title={values.themes.some(t=>t.id===candidate.id)?'替换并应用配色':'安装并应用配色'} onPress={apply}/>
          <Button secondary danger title="取消" onPress={()=>preview(undefined)}/></View>
      </View>}
      {!!feedback&&<Text style={styles.body} accessibilityRole="alert">{feedback}</Text>}
      {!!notice&&<Text style={styles.rowCaption}>{notice}</Text>}
    </>}
  </View>;
}
