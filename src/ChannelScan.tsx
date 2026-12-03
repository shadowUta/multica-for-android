import {useCallback,useContext,useEffect,useMemo,useRef,useState} from 'react';
import {AppState,Linking,View} from 'react-native';
import {randomUUID} from 'expo-crypto';
import qr from 'qrcode-generator';
import Svg,{Path,Rect} from 'react-native-svg';
import {Field} from './AdminForm';
import {Button,Text,ThemeContext} from './controls';
import {beginChannelScan,cancelChannelScan,pollChannelScan,type ScanChannel,type ScanSession} from './messagingChannels';
import {useIntegrationAction,type IntegrationPanelProps} from './IntegrationControls';
import {WriteNotice} from './WorkspaceWrite';
function LocalQr({url}:{url:string}) {
  const symbol=useMemo(()=>{
    try {
      const code=qr(0,'M');code.addData(url);code.make();
      const size=code.getModuleCount();
      const lines:string[]=[];
      for(let row=0;row<size;row++) for(let col=0;col<size;col++) if(code.isDark(row,col)) lines.push('M'+(col+4)+' '+(row+4)+'h1v1h-1z');
      return {size:size+8,path:lines.join('')};
    } catch {return undefined;}
  },[url]);
  return symbol?<View accessible accessibilityLabel="授权二维码" style={{alignSelf:'center',width:'100%',maxWidth:250,aspectRatio:1}}>
    <Svg width="100%" height="100%" viewBox={'0 0 '+symbol.size+' '+symbol.size}><Rect width={symbol.size} height={symbol.size} fill="#fff"/>
      <Path d={symbol.path} fill="#000"/></Svg></View>:null;
}
const stages:Record<string,string>={creating:'正在生成二维码',pending:'等待扫码',wait:'等待扫码',scaned:'已扫码，等待确认',scaned_but_redirect:'已扫码，等待确认',
  success:'已连接',confirmed:'已连接',expired:'已过期',error:'授权失败',cancelled:'已取消',verify_code_blocked:'验证码受限',binded_redirect:'账号已绑定',
  verify_code:'需要验证码',need_verify_code:'需要验证码'};
const terminal=new Set(['success','confirmed','error','expired','cancelled','binded_redirect','verify_code_blocked']);
export function ChannelScan({scope,kind,agent,active,onBusy,onFinished}:IntegrationPanelProps&{kind:ScanChannel;agent:string;active:boolean;onFinished:()=>void}) {
  const {styles}=useContext(ThemeContext);
  const [session,setSession]=useState<ScanSession>();
  const [region,setRegion]=useState<'feishu'|'lark'>('feishu');
  const [code,setCode]=useState('');
  const [pollError,setPollError]=useState(false);
  const key=useRef('');
  const epoch=useRef(0),pending=useRef(false);
  const action=useIntegrationAction(scope.userId+agent+kind,onBusy);
  useEffect(()=>()=>{epoch.current++;},[scope,kind,agent]);
  useEffect(()=>{
    const listener=AppState.addEventListener('change',v=>{if(v!=='active'){setCode('');epoch.current++;}});
    return ()=>listener.remove();
  },[]);
  const poll=useCallback(async(value:ScanSession,verify='')=>{
    if(pending.current||!active||AppState.currentState!=='active')return;
    const started=epoch.current;
    const live=()=>started===epoch.current&&AppState.currentState==='active';
    pending.current=true;
    try {
      const next=await pollChannelScan(scope,value,verify,live);
      if(!live())return;
      setSession(next);setPollError(false);
      if(next.status==='confirmed'||next.status==='success')onFinished();
    } catch {if(live())setPollError(true);}
    finally{pending.current=false;}
  },[scope,active,onFinished]);
  useEffect(()=>{
    if(!active||!session||terminal.has(session.status)||pollError||/verify_code/.test(session.status))return;
    const timer=setTimeout(()=>void poll(session),session.delay*1000);
    return ()=>clearTimeout(timer);
  },[active,session,poll,pollError]);
  if(!active)return null;
  return <View style={styles.detailSection}>
    {!session?<>{kind==='lark'&&<View style={styles.actions}>
      <Button secondary={region!=='feishu'} title="飞书（中国）" disabled={action.busy} onPress={()=>setRegion('feishu')}/>
      <Button secondary={region!=='lark'} title="Lark（国际）" disabled={action.busy} onPress={()=>setRegion('lark')}/></View>}
      <Button title="开始扫码授权" disabled={action.busy} onPress={()=>void action.run(async live=>{
        if(!key.current)key.current=randomUUID();
        const value=await beginChannelScan(scope,kind,agent,region,key.current,live);
        if(live()){setSession(value);setPollError(false);}return '';
      })}/></>:<>
      <Text style={styles.body}>{stages[session.status]||session.status}</Text>
      {!terminal.has(session.status)&&<>
        {!!session.url&&<><LocalQr url={session.url}/><Button secondary title="在系统浏览器打开授权页" onPress={()=>void action.run(async()=>{
          await Linking.openURL(session.url);return '';
        })}/></>}
        {kind==='weixin'&&<><Field label="扫码验证码（需要时填写）" secret value={code} set={setCode}/>
          {!!code&&<Button title="提交验证码" onPress={()=>{const value=code;setCode('');void poll(session,value);}}/>}</>}
        {pollError&&<Text style={styles.notice}>上次核对失败，可重新查询此授权会话。</Text>}
        <Button secondary title="查询授权状态" onPress={()=>void poll(session)}/>
      </>}
      <Button secondary title={terminal.has(session.status)?'关闭授权结果':'结束扫码'} onPress={()=>void action.run(async live=>{
        epoch.current++;
        if(!terminal.has(session.status))await cancelChannelScan(scope,session,live);
        if(live()){setSession(undefined);key.current='';setCode('');}return '';
      })}/>
    </>}<WriteNotice text={action.notice}/></View>;
}
