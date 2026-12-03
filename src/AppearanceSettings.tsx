import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useColorScheme, View } from 'react-native';
import { getItemAsync, setItemAsync } from 'expo-secure-store';
import Moon from 'lucide-react-native/icons/moon';
import Sun from 'lucide-react-native/icons/sun';
import Smartphone from 'lucide-react-native/icons/smartphone';
import { Button, Text, ThemeContext } from './controls';
import { previewTheme } from './theme';

type Mode = 'system' | 'light' | 'dark';
const modes = {system:{label:'跟随系统',icon:Smartphone},light:{label:'浅色',icon:Sun},dark:{label:'深色',icon:Moon}};
const key = 'multica.appearance.mode';
const Appearance = createContext<{mode:Mode;save:(mode:Mode)=>void;notice:string}>({mode:'system',save:()=>{},notice:''});

export function AppearanceProvider({children}:{children:ReactNode}) {
  const system = useColorScheme();
  const [mode,setMode] = useState<Mode>('system');
  const [notice,setNotice] = useState('');
  const revision = useRef(0);
  const pending = useRef(Promise.resolve());
  useEffect(()=>{
    let live = true;
    void getItemAsync(key).then(value=>{
      if(live && revision.current===0 && value && Object.hasOwn(modes,value)) setMode(value as Mode);
    }).catch(()=>{});
    return ()=>{live=false;};
  },[]);
  function save(next:Mode) {
    const current = ++revision.current;
    setMode(next);setNotice('');
    pending.current = pending.current.then(()=>setItemAsync(key,next)).catch(()=>{
      if(current===revision.current) setNotice('本次已切换，暂时无法保存到设备。');
    });
  }
  const theme = (mode==='system' ? system : mode)==='dark' ? previewTheme.dark : previewTheme.light;
  return <Appearance.Provider value={{mode,save,notice}}><ThemeContext.Provider value={theme}>{children}</ThemeContext.Provider></Appearance.Provider>;
}
export function AppearanceSettings() {
  const {styles} = useContext(ThemeContext);
  const {mode,save,notice} = useContext(Appearance);
  return <View style={styles.field}><Text accessibilityRole="header" style={styles.rowTitle}>本机外观</Text>
    <View style={styles.actions}>{(Object.keys(modes) as Mode[]).map(key=><Button key={key} icon={modes[key].icon}
      title={modes[key].label} secondary={key!==mode} accessibilityLabel={modes[key].label+(key===mode?'，已选':'')} onPress={()=>save(key)} />)}</View>
    {!!notice && <Text style={styles.rowCaption}>{notice}</Text>}
  </View>;
}
