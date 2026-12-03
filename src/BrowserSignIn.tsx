import {useContext,useEffect,useRef,useState} from 'react';
import {Keyboard,View} from 'react-native';
import {randomUUID} from 'expo-crypto';
import {AuthError} from './auth';
import {Button,Text,ThemeContext} from './controls';
import type {PreviewSession} from './session';

type BrowserBridge={login:(origin:string,id:string)=>Promise<{status:string;token?:string}>;cancel:(id:string)=>void};
export async function systemBrowserLogin(site:string,signal:AbortSignal){
  let native:BrowserBridge;
  try{
    const {requireNativeModule}=require('expo') as typeof import('expo');
    native=requireNativeModule<BrowserBridge>('MulticaBrowserLogin');
  }catch{throw new AuthError('browserUnavailable');}
  if(signal.aborted)return;
  const id=randomUUID();
  const cancel=()=>native.cancel(id);
  signal.addEventListener('abort',cancel);
  try{
    const result=await native.login(site,id);
    if(signal.aborted || result.status==='cancelled')return;
    if(result.status==='expired')throw new AuthError('browserExpired');
    if(result.status!=='ok' || !result.token)throw new AuthError('browserUnavailable');
    return result.token;
  }finally{signal.removeEventListener('abort',cancel);}
}
export function BrowserSignIn({session,busy}:{session:PreviewSession;busy:boolean}){
  const {styles}=useContext(ThemeContext);
  const [site,setSite]=useState('');
  const active=useRef<AbortController|null>(null);
  useEffect(()=>()=>{active.current?.abort();active.current=null;},[]);
  async function start(){
    if(active.current || busy)return;
    Keyboard.dismiss();
    const control=new AbortController();active.current=control;
    try{
      await session.browserLogin((origin,signal)=>{
        if(!signal.aborted)setSite(origin);
        return systemBrowserLogin(origin,signal);
      },control.signal);
    }finally{if(active.current===control){active.current=null;setSite('');}}
  }
  return <View style={styles.field}>
    {site?<><Text style={styles.body} accessibilityLiveRegion="polite">请在 {site} 完成登录，再返回此应用。此请求 5 分钟内有效。</Text>
      <Button secondary title="取消网页登录" onPress={()=>active.current?.abort()}/></>:
      <Button secondary title="通过系统浏览器登录" disabled={busy} onPress={()=>void start()}/>}
  </View>;
}
