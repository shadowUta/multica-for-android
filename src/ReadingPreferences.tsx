import {createContext,useContext,type ReactNode} from 'react';
import {View} from 'react-native';
import type {SessionStorage} from './session';
import {useDevicePreference} from './useDevicePreference';
import {Button,Text,ThemeContext,TypographyContext} from './controls';

const sizes=[90,100,115,130] as const;
const families={system:'系统字体','sans-serif':'无衬线','serif':'衬线'} as const;
type Preferences={size:typeof sizes[number];family:keyof typeof families};
const defaults:Preferences={size:100,family:'system'};
const Settings=createContext({values:defaults,save:(_values:Preferences)=>{},notice:''});

function valid(raw:unknown):raw is Preferences{
  const saved=raw as Preferences|null;
  return !!saved&&sizes.includes(saved.size)&&Object.hasOwn(families,saved.family);
}
export function ReadingPreferencesProvider({children,storage}:{children:ReactNode;storage:SessionStorage}){
  const state=useDevicePreference(storage,defaults,valid),{values}=state;
  return <Settings.Provider value={state}><TypographyContext.Provider
    value={{scale:values.size/100,family:values.family==='system'?undefined:values.family}}>{children}</TypographyContext.Provider></Settings.Provider>;
}
export function ReadingPreferences(){
  const {values,save,notice}=useContext(Settings),{styles}=useContext(ThemeContext);
  return <View style={styles.form}>
    <Text accessibilityRole="header" style={styles.rowTitle}>阅读字号</Text>
    <Text style={styles.rowCaption}>字号以 Android 系统设置为基础。</Text>
    <View style={styles.actions}>{sizes.map(size=><Button key={size} title={size+'%'} secondary={size!==values.size}
      accessibilityLabel={'阅读字号 '+size+'%'+(values.size===size?'，已选':'')} onPress={()=>save({...values,size})}/>)}</View>
    <Text style={styles.label}>正文字体</Text>
    <View style={styles.actions}>{(Object.keys(families) as Preferences['family'][]).map(family=><Button key={family}
      title={families[family]} secondary={values.family!==family} onPress={()=>save({...values,family})}/>)}</View>
    {!!notice&&<Text style={styles.rowCaption}>{notice}</Text>}
  </View>;
}
