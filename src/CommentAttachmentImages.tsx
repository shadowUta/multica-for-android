import {useCallback,useContext,useEffect,useRef,useState} from 'react';
import {AppState,Image,useWindowDimensions,View} from 'react-native';
import {AttachmentActions} from './AttachmentActions';
import {ActionPressable,Text,ThemeContext} from './controls';
import {AuthError,object,type StagedAttachment} from './auth';
import type {DiscussionComment} from './comments';
import {useCommentPreferences} from './IssueEditingPreferences';
import type {IssueAttachment} from './related';
import {assertWorkspace,pathId,type Workspace,type WorkspaceConnection} from './workspaces';

type Props={workspace:Workspace;connection:WorkspaceConnection;issueId:string;comment:DiscussionComment;verifyProject?:()=>Promise<void>};
export function CommentAttachments({workspace,connection,issueId,comment,verifyProject}:Props){
  const {styles}=useContext(ThemeContext),{images}=useCommentPreferences();
  const [active,setActive]=useState(AppState.currentState==='active');
  useEffect(()=>{const listener=AppState.addEventListener('change',s=>setActive(s==='active'));return()=>listener.remove();},[]);
  if(!active||comment.deleted || !comment.files?.length)return null;
  return <View style={images==='thumbnails'?styles.actions:styles.field}>{comment.files.map(file=>
    <CommentFile key={JSON.stringify([workspace.id,issueId,comment.id,file.id,file.mime,file.size])} file={file} connection={connection}
      workspace={workspace} issueId={issueId} comment={comment} verifyProject={verifyProject} layout={images}/>)}</View>;
}
function CommentFile({workspace,connection,issueId,comment,file,verifyProject,layout}:Props&{file:IssueAttachment;layout:'full'|'thumbnails'}){
  const {styles}=useContext(ThemeContext),[denied,setDenied]=useState(false);
  const verify=useCallback(async()=>{
    await verifyProject?.();
    const raw=object(await connection.request('/api/attachments/'+pathId(file.id),'GET',workspace.slug));
    assertWorkspace(raw,workspace);
    if(raw.id!==file.id || raw.comment_id!==comment.id || (raw.issue_id!=null && raw.issue_id!==issueId) || raw.chat_session_id ||
      raw.filename!==file.name || raw.content_type!==file.mime || raw.size_bytes!==file.size)throw new AuthError('forbidden');
  },[workspace,connection,issueId,comment.id,file.id,file.name,file.mime,file.size,verifyProject]);
  const passive=/^image\/(png|jpeg|webp)$/i.test(file.mime.split(';')[0]) && file.size>0 && file.size<=8*1024*1024;
  if(denied)return null;
  return <View style={[styles.field,layout==='thumbnails'&&passive?{width:148,maxWidth:'100%'}:{width:'100%'}]}>
    <AttachmentActions file={file} workspace={workspace} connection={connection} verify={verify} onAccessLost={()=>setDenied(true)}
      compact={layout==='thumbnails'&&passive} renderInline={passive?open=>
        <InlineImage file={file} workspace={workspace} connection={connection} verify={verify} layout={layout} open={open} denied={()=>setDenied(true)}/>:undefined}/>
  </View>;
}
// Limit simultaneous reads of original image bytes from the authenticated service.
let activeReads=0;
const waiting:(()=>void)[]=[];
async function limited(fn:()=>Promise<void>){
  await new Promise<void>(resolve=>{if(activeReads<2){activeReads++;resolve();}else waiting.push(resolve);});
  try{await fn();}finally{const next=waiting.shift();if(next)next();else activeReads--;}
}
function InlineImage({file,workspace,connection,verify,layout,open,denied}:{file:IssueAttachment;workspace:Workspace;connection:WorkspaceConnection;
  verify:()=>Promise<void>;layout:'full'|'thumbnails';open:()=>void;denied:()=>void}){
  const [source,setSource]=useState<{uri:string;w:number;h:number}>(),[width,setWidth]=useState(0);
  const {width:windowWidth}=useWindowDimensions(),verifyRef=useRef(verify),deny=useRef(denied);
  verifyRef.current=verify;deny.current=denied;
  useEffect(()=>{
    const controller=new AbortController();let staged:StagedAttachment|undefined;let verifying=false;
    const live=()=>!controller.signal.aborted && AppState.currentState==='active';
    const check=async()=>{if(!live())throw new AuthError('sessionChange');await verifyRef.current();if(!live())throw new AuthError('sessionChange');};
    function clear(){if(staged){staged.discard();staged=undefined;}}
    void limited(async()=>{
      try{
        await check();staged=await connection.downloadAttachmentFile(workspace.slug,file.id,file.name,file.size,controller.signal);
        await check();const uri=staged.localUri;
        if(!uri || !uri.startsWith('file:')){clear();return;}
        const size=await Image.getSize(uri);await check();
        if(size.width<=0||size.height<=0||size.width*size.height>16_000_000){clear();return;}
        setSource({uri,w:size.width,h:size.height});
      }catch(e){clear();if(live() && e instanceof AuthError && ['forbidden','missing'].includes(e.kind))deny.current();}
    });
    const timer=setInterval(()=>{if(!staged || verifying || !live())return;verifying=true;void check().catch(e=>{
      if(live()){setSource(undefined);clear();if(e instanceof AuthError && ['forbidden','missing'].includes(e.kind))deny.current();}
    }).finally(()=>{verifying=false;});},20000);
    return()=>{controller.abort();clearInterval(timer);clear();};
  },[connection,workspace.id,workspace.slug,file.id,file.name,file.size,file.mime]);
  if(!source)return null;
  const full=layout==='full',w=width||Math.min(windowWidth-48,720);
  return <ActionPressable accessibilityRole="button" accessibilityLabel={'全屏查看 '+file.name} onPress={open}
    onLayout={e=>setWidth(e.nativeEvent.layout.width)} style={{width:'100%'}}>
    <Image accessibilityIgnoresInvertColors accessible={false} source={{uri:source.uri}} resizeMode={full?'contain':'cover'}
      style={{width:'100%',height:full?Math.min(4096,w*source.h/source.w):100,borderRadius:6}}/>
  </ActionPressable>;
}
