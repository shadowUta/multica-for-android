import {useCallback,useContext,useMemo,useState} from 'react';
import {Linking,View} from 'react-native';
import {randomUUID} from 'expo-crypto';
import Wallet from 'lucide-react-native/icons/wallet';
import Building2 from 'lucide-react-native/icons/building-2';
import {AuthError} from './auth';
import {Button,EmptyState,ReadStatus,Text,ThemeContext} from './controls';
import {Field,ConfirmAction} from './AdminForm';
import {SettingsChoice} from './AccountProfileSettings';
import {adminRequest,isAdmin,type AdminScope,type Role} from './administrationApi';
import {billingSummary,creditCheckout,creditTiers,lookupCheckout,paymentLink,previewPlan,previewSeats,priceLabel,
  submitSubscription,subscriptionPrices,wallet,walletPage,type BillingQuote,type Interval,type Ledger,type Plan} from './billing';
import {displayTime} from './MessageMetadata';
import {dispatchKey} from './dispatch';
import type {SessionStorage} from './session';
import {useRead} from './useRead';
import {useWorkspaceWrite,WriteNotice} from './WorkspaceWrite';
type Props=AdminScope&{role:Role;origin:string;storageFor:(key:string)=>SessionStorage};
const ledgerNames={transactions:'积分流水',batches:'积分批次',topups:'充值订单'} as const;
const unavailable=(error:string|undefined)=>error==='forbidden'||error==='missing';
function BillingAvailability({error}:{error:string|undefined}){
  const {styles}=useContext(ThemeContext);
  return unavailable(error)?<Text style={styles.body}>当前服务或账号未开放这项云计费功能。</Text>:null;
}

export function BillingSettings({workspace,connection,userId,role,origin,storageFor}:Props) {
  const {styles}=useContext(ThemeContext);
  const scope=useMemo(()=>({workspace,connection,userId}),[workspace,connection,userId]);
  const [tab,setTab]=useState<'workspace'|'wallet'>('workspace');
  const key=dispatchKey(origin,userId,workspace.id,'billing');
  const journal=useMemo(()=>storageFor(key),[storageFor,key]);
  return <View style={styles.form}><View style={styles.actions}>
    <Button icon={Building2} title="工作区订阅" secondary={tab!=='workspace'} onPress={()=>setTab('workspace')} />
    <Button icon={Wallet} title="我的云端积分" secondary={tab!=='wallet'} onPress={()=>setTab('wallet')} />
  </View>
    {tab==='workspace'?<SubscriptionSettings scope={scope} role={role} journal={journal}/>:<WalletSettings scope={scope}/>}
  </View>;
}

function WalletSettings({scope}:{scope:AdminScope}) {
  const {styles}=useContext(ThemeContext);
  const read=useRead(useCallback(()=>wallet(scope),[scope]),60000);
  const [kind,setKind]=useState<Ledger>('transactions');
  const [page,setPage]=useState(1);
  const [shop,setShop]=useState(false);
  const [pending,setPending]=useState('');
  const ledger=useRead(useCallback(()=>walletPage(scope,kind,page),[scope,kind,page]),60000,0,undefined,!!read.data&&!read.error);
  const tiers=useRead(useCallback(()=>creditTiers(scope),[scope]),60000,0,undefined,shop&&!!read.data&&!read.error);
  const write=useWorkspaceWrite(JSON.stringify([scope.workspace.id,scope.userId,'wallet']));
  return <View style={styles.form}>
    <ReadStatus {...read} label="云端积分账户" onRefresh={()=>void read.refresh()} />
    <BillingAvailability error={read.error}/>
    {read.data && !read.error && <>
      <Text style={styles.detailTitle}>{read.data.credits.toLocaleString()} 积分</Text>
      <Text style={styles.rowCaption}>余额更新时间 {displayTime(read.data.updated)}</Text>
      <View style={styles.actions}><Button secondary title="选择充值额度" onPress={()=>setShop(!shop)} />
        <Button secondary title="打开个人账单门户" disabled={write.busy} onPress={()=>void write.run(async current=>{
          const res=await scope.connection.request('/api/cloud-billing/portal-sessions','POST');
          if(current())await Linking.openURL(paymentLink(res));return '已打开账单门户。';
        })} /></View>
      {shop && <><ReadStatus {...tiers} label="可充值额度" onRefresh={()=>void tiers.refresh()}/>
        {!tiers.error && tiers.data?.map(t=><Button key={t.id} title={t.credits+' 积分 · '+priceLabel(t.price,'USD')+(t.bonus?' · 赠 '+t.bonus:'')}
          disabled={write.busy} secondary onPress={()=>void write.run(async current=>{
            const order=await creditCheckout(scope,t.id);
            if(current()){setPending(order.session);await Linking.openURL(order.url);}return '已打开收银台，可返回核对订单。';
          })}/>)}</>}
      {!!pending && <Button title="核对充值订单" secondary disabled={write.busy} onPress={()=>void write.run(async()=>{
        const status=await lookupCheckout(scope,'credits',pending);return '订单状态 · '+status;
      },()=>Promise.all([ledger.refresh(),read.refresh()]))}/>}
      <SettingsChoice label="积分记录" value={kind} options={Object.entries(ledgerNames).map(([id,name])=>({id,name}))}
        choose={v=>{setKind(v as Ledger);setPage(1);}} />
      <ReadStatus {...ledger} label={ledgerNames[kind]} onRefresh={()=>void ledger.refresh()} />
      {!ledger.error && ledger.data?.items.map(item=><View key={item.id} style={styles.listRow}><Text style={styles.rowTitle}>{item.title} · {item.value}</Text>
        <Text style={styles.rowCaption}>{displayTime(item.date)}</Text></View>)}
      {!ledger.error && ledger.data?.items.length===0 && <EmptyState>暂无记录。</EmptyState>}
      <View style={styles.actions}>{page>1 && <Button title="上一页" secondary onPress={()=>setPage(page-1)}/>}
        {ledger.data?.next && !ledger.error && <Button title="下一页" secondary onPress={()=>setPage(page+1)}/>}</View>
    </>}
    <WriteNotice text={write.notice}/>
  </View>;
}

function SubscriptionSettings({scope,role,journal}:{scope:AdminScope;role:Role;journal:SessionStorage}) {
  const {styles}=useContext(ThemeContext);
  const read=useRead(useCallback(()=>billingSummary(scope),[scope]),60000);
  const prices=useRead(useCallback(()=>subscriptionPrices(scope),[scope]),60000,0,undefined,!!read.data&&!read.error);
  const [plan,setPlan]=useState<Plan>('pro');
  const [interval,setInterval]=useState<Interval>('month');
  const [quantity,setQuantity]=useState('1');
  const [quote,setQuote]=useState<BillingQuote>();
  const [addon,setAddon]=useState('');
  const canManage=isAdmin(role);
  const write=useWorkspaceWrite(JSON.stringify([scope.workspace.id,scope.userId,'subscription']));
  const amount=Number(quantity);
  const validAmount=/^[1-9]\d*$/.test(quantity)&&Number.isSafeInteger(amount);
  const current=read.data,actions=current?.actions,pack=prices.data?.pack,price=prices.data?.[plan][interval];
  const submit=(purchase:Parameters<typeof submitSubscription>[1])=>void write.run(async live=>{
    const intent=JSON.stringify(purchase),previous=await journal.read();
    let key=randomUUID();
    if(previous) {
      const saved=JSON.parse(previous);
      if(saved.intent===intent && typeof saved.key==='string') key=saved.key;
      else throw new AuthError('conflict');
    }
    await journal.write(JSON.stringify({intent,key}));
    if(!live())throw new AuthError('sessionChange');
    const response=await submitSubscription(scope,purchase,key);
    if(response.url && live()){if(response.session)setAddon(response.session);await Linking.openURL(response.url);}
    await journal.write('');
    if(live())setQuote(undefined);
    return response.url?'已在浏览器打开。返回后可刷新账单。':'服务回执 · '+response.status;
  },read.refresh);
  return <View style={styles.form}>
    <ReadStatus {...read} label="订阅与账单" onRefresh={()=>void read.refresh()} />
    <BillingAvailability error={read.error}/>
    {current && !read.error && <>
      <Text style={styles.detailTitle}>{current.plan} · {current.status}</Text>
      <Text style={styles.body}>{current.members} 位成员 · {current.seats} 个席位</Text>
      {!!current.end && <Text style={styles.rowCaption}>{current.cancelled?'将在周期末结束':'本周期截止'} · {displayTime(current.end)}</Text>}
      {actions?.portal && canManage && <Button secondary title="管理付款方式与账单" disabled={write.busy} onPress={()=>submit({kind:'portal'})}/>}
      {canManage && (actions?.checkout || actions?.changePlan) && <>
        <SettingsChoice label="套餐" value={plan} options={[{id:'pro',name:'Pro'},{id:'business',name:'Business'}]}
          choose={v=>{setPlan(v as Plan);setQuote(undefined);}} disabled={write.busy}/>
        {actions.checkout && <>
          <SettingsChoice label="计费周期" value={interval} options={[{id:'month',name:'每月'},{id:'year',name:'每年'}]} choose={v=>setInterval(v as Interval)} disabled={write.busy}/>
          <ReadStatus {...prices} label="套餐价格" onRefresh={()=>void prices.refresh()}/>
          {price && !prices.error && <Button title={'前往结账 · 每席 '+priceLabel(price.amount,price.currency)+(interval==='month'?'/月':'/年')}
            disabled={write.busy} onPress={()=>submit({kind:'checkout',plan,interval})}/>}
        </>}
        {actions.changePlan && current.plan!==plan && <Button secondary title="查看变更套餐报价" disabled={write.busy} onPress={()=>void write.run(async live=>{
          const result=await previewPlan(scope,plan);if(live())setQuote(result);return '请核对报价。';
        })}/>}
      </>}
      {canManage && (actions?.addon || actions?.purchaseSeats) && <>
        <Field label="购买数量" value={quantity} editable={!write.busy} set={v=>{setQuantity(v);setQuote(undefined);}} />
        {actions.purchaseSeats && <Button title="预估新增席位费用" secondary disabled={write.busy||!validAmount} onPress={()=>void write.run(async live=>{
          const result=await previewSeats(scope,amount);if(live())setQuote(result);return '请核对报价。';
        })}/>}
        {actions.addon && pack && !prices.error && <Button title={'前往购买自动化运行包 · 每包 '+pack.runs+' 次，'+priceLabel(pack.amount,pack.currency)}
          secondary disabled={write.busy||!validAmount} onPress={()=>submit({kind:'addon',packs:amount,price:pack.amount,currency:pack.currency})}/>}
        {!!addon && <Button title="核对运行包订单" secondary onPress={()=>void write.run(async()=>'订单状态 · '+await lookupCheckout(scope,'addon',addon),read.refresh)}/>}
      </>}
      {quote && canManage && <View style={styles.field}>
        <Text style={styles.rowTitle}>{quote.kind==='plan'?'切换至 '+quote.plan:'新增 '+quote.seats+' 个席位'}</Text>
        <Text style={styles.body}>本期调整 {priceLabel(quote.prorated,quote.currency)} · 下期预计 {priceLabel(quote.next,quote.currency)}</Text>
        <Text style={styles.rowCaption}>报价时间 {displayTime(quote.quoted)}</Text>
        <ConfirmAction title="按此报价提交" prompt="提交会变更付费订阅，服务按本次报价结算。" disabled={write.busy} run={()=>submit(quote)}/>
      </View>}
      {canManage && actions?.trial && <ConfirmAction title="开始试用" prompt="确认在此工作区启动服务提供的试用期？" disabled={write.busy}
        run={()=>void write.run(async()=>{await adminRequest(scope,'/api/cloud-subscriptions/trial','POST');return '已启动试用。';},read.refresh)}/>}
      {canManage && actions?.check && <Button title="核对订阅变更" secondary disabled={write.busy} onPress={()=>void write.run(async()=>{
        await adminRequest(scope,'/api/cloud-subscriptions/seats/reconcile','POST');return '已请求核对订阅。';
      },read.refresh)}/>}
      {canManage && !!write.notice && <ConfirmAction title="清除本机重试记录" disabled={write.busy}
        prompt="请先在账单门户核对上一次操作的结果。清除后，下一次提交将按新请求处理。"
        run={()=>void write.run(async()=>{await journal.write('');return '本机记录已清除。';},read.refresh)}/>}
    </>}
    <WriteNotice text={write.notice}/>
  </View>;
}
