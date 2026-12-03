import {useCallback,useContext,useState} from 'react';
import {View} from 'react-native';
import History from 'lucide-react-native/icons/history';
import MessagesSquare from 'lucide-react-native/icons/messages-square';
import {Field,ConfirmAction} from './AdminForm';
import {Button,Text,EmptyState,ReadStatus,ThemeContext} from './controls';
import {changedLines,documentVersions,historicalVersion,restoreDocument,docComments,docRuns,manageDocComment,postDocComment,quoteAnchors} from './documentHistory';
import {readDocument,type DocScope,type DocumentBody} from './documents';
import {displayTime} from './MessageMetadata';
import {ReadingBody} from './ReadingBody';
import {useRead} from './useRead';
import {useWorkspaceWrite,WriteNotice} from './WorkspaceWrite';

type Props={scope:DocScope;doc:DocumentBody;userId:string;canWrite:boolean;refresh:()=>Promise<unknown>};
export function DocumentActivity(props:Props){
  const {styles}=useContext(ThemeContext);
  const [tab,setTab]=useState<'history'|'discussion'>();
  return <View style={styles.field}>
    <View style={styles.actions}>
      <Button title="版本历史" icon={History} expanded={tab==='history'} secondary={tab!=='history'}
        onPress={()=>setTab(tab==='history'?undefined:'history')}/>
      <Button title="文档讨论" icon={MessagesSquare} expanded={tab==='discussion'} secondary={tab!=='discussion'}
        onPress={()=>setTab(tab==='discussion'?undefined:'discussion')}/>
    </View>
    {tab==='history' && <HistoryPanel {...props}/>}
    {tab==='discussion' && <Discussion {...props}/>}
  </View>;
}
function HistoryPanel({scope,doc,userId,canWrite,refresh}:Props){
  const {styles}=useContext(ThemeContext),[selected,setSelected]=useState<number>();
  const [count,setCount]=useState(15),[compare,setCompare]=useState(false);
  const verify=useCallback(async()=>{await readDocument(scope,doc.id);},[scope,doc.id]);
  const versions=useRead(useCallback(()=>documentVersions(scope,doc.id),[scope,doc.id]),30000,doc.revision,verify);
  const preview=useRead(useCallback(()=>historicalVersion(scope,doc.id,selected!),[scope,doc.id,selected]),30000,doc.revision,verify,!!selected);
  const write=useWorkspaceWrite(JSON.stringify([scope.workspace.id,userId,doc.id]));
  const saved=preview.error?undefined:preview.data;
  const diff=saved&&compare?changedLines(saved.content,doc.content):undefined;
  return <View style={styles.form}>
    <ReadStatus {...versions} label="文档版本" onRefresh={()=>void versions.refresh()}/>
    {!versions.error && versions.data?.slice(0,count).map(v=><Button key={v.number} title={'版本 '+v.number+' · '+displayTime(v.at)}
      secondary={selected!==v.number} disabled={write.busy} onPress={()=>{setSelected(v.number);setCompare(false);}}/>)}
    {!versions.error && (versions.data?.length??0)>count && <Button title="更多版本" secondary onPress={()=>setCount(count+15)}/>}
    {selected!==undefined && !versions.error && <>
      <ReadStatus {...preview} label={'版本 '+selected} onRefresh={()=>void preview.refresh()}/>
      {saved && <>
        <Text style={styles.rowTitle}>{saved.title||'无标题文档'}</Text>
        <Text style={styles.rowCaption}>{saved.author===userId?'我':saved.authorType==='agent'?'智能体':'成员'} · {displayTime(saved.at)}{saved.message?' · '+saved.message:''}</Text>
        <Button secondary title={compare?'阅读完整版本':'与当前文档比较'} onPress={()=>setCompare(!compare)}/>
        {diff ? <>
          {doc.title!==saved.title && <Text style={styles.body}>标题 · {saved.title} → {doc.title}</Text>}
          {!diff.before.length&&!diff.after.length ? <Text style={styles.body}>正文相同。</Text> : <>
            <Text style={styles.rowCaption}>差异从第 {diff.first} 行开始</Text>
            <Text style={styles.label}>历史版本</Text><Text selectable style={styles.body}>{diff.before.join('\n')||'（空）'}</Text>
            <Text style={styles.label}>当前文档</Text><Text selectable style={styles.body}>{diff.after.join('\n')||'（空）'}</Text>
          </>}
        </> : <ReadingBody label="历史版本正文" source={saved.content} item={doc.id+'/history/'+saved.number}/>}
        {canWrite && saved.number!==versions.data?.[0]?.number && (saved.content!==doc.content||saved.title!==doc.title) &&
          <ConfirmAction title={'恢复版本 '+saved.number} prompt="恢复后会生成一个新修订，现有版本仍可在历史中找到。" disabled={write.busy}
            run={()=>void write.run(async()=>{await restoreDocument(scope,doc,saved.number);return '已恢复所选版本。';},
              ()=>Promise.all([refresh(),versions.refresh()]))}/>}
      </>}
    </>}
    <WriteNotice text={write.notice}/>
  </View>;
}

function Discussion({scope,doc,userId,canWrite}:Props) {
  const {styles}=useContext(ThemeContext);
  const [thread,setThread]=useState(''),[reply,setReply]=useState(''),[body,setBody]=useState(''),[quote,setQuote]=useState('');
  const [position,setPosition]=useState(0),[compose,setCompose]=useState(false),[showResolved,setShowResolved]=useState(false),[count,setCount]=useState(15);
  const verify=useCallback(async()=>{await readDocument(scope,doc.id);},[scope,doc.id]);
  const read=useRead(useCallback(()=>docComments(scope,doc.id),[scope,doc.id]),20000,doc.revision,verify);
  const runs=useRead(useCallback(()=>docRuns(scope,doc.id),[scope,doc.id]),20000,doc.revision,verify,!!thread);
  const write=useWorkspaceWrite(JSON.stringify([scope.workspace.id,userId,doc.id,'discussion']));
  const list=read.error?[]:read.data??[];
  const roots=list.filter(item=>!item.parent&&item.resolved===showResolved);
  const anchors=compose&&!reply?quoteAnchors(doc.content,quote):[];
  const chosen=anchors[position];
  function begin(parent:string){
    setReply(parent);setBody('');setQuote('');setPosition(0);setCompose(true);
  }
  function entry(item:typeof list[number]){
    return <View key={item.id} style={styles.listRow}>
      {!!item.quote && <Text selectable style={styles.rowCaption}>“{item.quote}”</Text>}
      <Text selectable style={styles.body}>{item.content}</Text>
      <Text style={styles.rowCaption}>{item.author===userId?'我':item.type==='agent'?'智能体':'成员'} · {displayTime(item.created)}</Text>
      {canWrite && <View style={styles.actions}>
        {!showResolved && <Button title="回复" secondary disabled={write.busy} onPress={()=>begin(item.id)}/>}
        {!item.parent && <Button title={item.resolved?'重新打开讨论':'标记已解决'} secondary disabled={write.busy} onPress={()=>void write.run(async()=>{
          await manageDocComment(scope,doc.id,item,userId,item.resolved?'reopen':'resolve');return '讨论状态已更新。';},read.refresh)}/>}
        {item.type==='member'&&item.author===userId && <ConfirmAction title="删除评论" disabled={write.busy}
          prompt={item.parent?'确认删除这条回复？':'删除讨论会同时移除其中的回复。确认删除？'}
          run={()=>void write.run(async()=>{await manageDocComment(scope,doc.id,item,userId,'delete');return '评论已删除。';},read.refresh)}/>}
      </View>}
    </View>;
  }
  return <View style={styles.form}>
    <ReadStatus {...read} label="文档讨论" onRefresh={()=>void read.refresh()} />
    <View style={styles.actions}>
      <Button secondary title={showResolved?'查看进行中讨论':'查看已解决讨论'} onPress={()=>{setShowResolved(!showResolved);setCount(15);setThread('');setCompose(false);}}/>
      {canWrite && !read.error && <Button title="新建段落讨论" secondary onPress={()=>begin('')}/>}
    </View>
    {!read.error && read.data && !roots.length && <EmptyState>{showResolved?'暂无已解决讨论。':'暂无进行中的讨论。'}</EmptyState>}
    {roots.slice(0,count).map(root=><View key={root.id} style={styles.inboxEntry}>
      <Button secondary title={root.content.slice(0,80)} expanded={thread===root.id} onPress={()=>{setThread(thread===root.id?'':root.id);setCompose(false);}}/>
      {thread===root.id && <>{entry(root)}{list.filter(item=>item.parent===root.id).map(entry)}
        {!runs.error && runs.data?.filter(r=>r.thread===root.id).map(r=><View key={r.id} style={styles.listRow}>
          <Text style={styles.rowTitle}>智能体运行 · {r.status}</Text><Text style={styles.rowCaption}>{displayTime(r.created)} {r.reason}</Text>
          {r.canCancel && canWrite && <ConfirmAction title="取消运行" prompt="确认停止处理这条讨论的智能体任务？" disabled={write.busy}
            run={()=>void write.run(async()=>{await scope.connection.request('/api/tasks/'+r.id+'/cancel','POST',scope.workspace.slug);
              return '已请求取消运行。';},runs.refresh)} />}
        </View>)}</>}
    </View>)}
    {roots.length>count && <Button title="更多讨论" secondary onPress={()=>setCount(count+15)}/>}
    {compose && canWrite && !read.error && <View style={styles.form}>
      {!reply && <>
        <Field label="引用原文" value={quote} set={v=>{setQuote(v);setPosition(0);}} multiline editable={!write.busy}/>
        {!!quote && <Text style={styles.rowCaption}>{anchors.length?'匹配 '+(position+1)+' / '+anchors.length:'正文中没有找到这段文字。'}</Text>}
        {anchors.length>1 && chosen && <><Text selectable style={styles.body}>{chosen.prefix}【{quote}】{chosen.suffix}</Text>
          <View style={styles.actions}><Button title="上一处" secondary disabled={!position} onPress={()=>setPosition(position-1)}/>
            <Button title="下一处" secondary disabled={position===anchors.length-1} onPress={()=>setPosition(position+1)}/></View></>}
      </>}
      <Field label={reply?'回复内容':'讨论内容'} multiline value={body} set={setBody} editable={!write.busy}/>
      <View style={styles.actions}><Button title={reply?'发送回复':'发表讨论'} disabled={write.busy||!body.trim()||(!reply&&!chosen)} onPress={()=>void write.run(async current=>{
        const receipt=await postDocComment(scope,doc,userId,body,reply?{parent:reply}:{quote,start:chosen.start});
        if(current()){setThread(receipt.parent||receipt.id);setCompose(false);setShowResolved(false);}return '已发表。';},read.refresh)}/>
        <Button secondary danger title="取消" disabled={write.busy} onPress={()=>setCompose(false)}/></View>
    </View>}
    <WriteNotice text={write.notice}/>
  </View>;
}
