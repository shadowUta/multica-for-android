import {AuthError,object} from './auth.ts';
import {adminRequest,type AdminScope} from './administrationApi.ts';
import {assertWorkspace,pathId,requiredString,rows,textField} from './workspaces.ts';

export type Plan='pro'|'business';
export type Interval='month'|'year';
type Raw=Record<string,unknown>;
function integer(row:Raw,key:string,min=0) {
  const n=row[key];
  if(typeof n!=='number' || !Number.isSafeInteger(n) || n<min) throw new AuthError('protocol');
  return n;
}
function currency(row:Raw) {
  const code=requiredString(row.currency).toUpperCase();
  if(!/^[A-Z]{3}$/.test(code))throw new AuthError('protocol');
  return code;
}
export function priceLabel(minor:number,code:string) {
  const zero='BIF CLP DJF GNF JPY KMF KRW MGA PYG RWF VND VUV XAF XOF XPF'.split(' ');
  const digits=zero.includes(code)?0:['BHD','JOD','KWD','OMR','TND'].includes(code)?3:2;
  return new Intl.NumberFormat('zh-CN',{style:'currency',currency:code,minimumFractionDigits:digits,maximumFractionDigits:digits}).format(minor/(10**digits));
}
export function paymentLink(response:unknown) {
  const raw=requiredString(object(response).url);
  let u:URL;
  try {u=new URL(raw);}catch{throw new AuthError('protocol');}
  if(u.protocol!=='https:' || !u.hostname || u.username || u.password)throw new AuthError('protocol');
  return raw;
}
export async function billingSummary(scope:AdminScope) {
  const row=object(await adminRequest(scope,'/api/cloud-subscriptions/summary'));
  const entitlement=object(row.entitlement);
  assertWorkspace(entitlement,scope.workspace);
  const actions=object(row.available_actions);
  return {plan:requiredString(entitlement.plan),status:requiredString(entitlement.status),seats:integer(entitlement,'seats'),
    members:integer(row,'human_members'),end:textField(entitlement.current_period_end),interval:textField(row.billing_interval),
    cancelled:row.cancel_at_period_end===true,actions:{checkout:actions.checkout===true,portal:actions.portal===true,
      purchaseSeats:actions.purchase_seats===true,changePlan:actions.change_plan===true,check:actions.check_plan_change===true,
      addon:actions.purchase_autopilot_runs===true,trial:actions.start_trial===true}};
}
export async function subscriptionPrices(scope:AdminScope) {
  const row=object(await adminRequest(scope,'/api/cloud-subscriptions/prices'));
  const planPrice=(plan:Plan,interval:Interval)=>{
    const p=object(object(row[plan])[interval]);
    if(p.interval!==interval || p.interval_count!==1)throw new AuthError('protocol');
    return {amount:integer(p,'unit_amount'),currency:currency(p)};
  };
  const pack=row.autopilot_addon==null?undefined:object(row.autopilot_addon);
  return {pro:{month:planPrice('pro','month'),year:planPrice('pro','year')},
    business:{month:planPrice('business','month'),year:planPrice('business','year')},
    pack:pack && {amount:integer(pack,'unit_amount'),currency:currency(pack),runs:integer(pack,'runs_per_pack',1)}};
}
export async function wallet(scope:AdminScope) {
  const row=object(await scope.connection.request('/api/cloud-billing/balance','GET'));
  if(row.owner_id!==scope.userId || typeof row.balance_credit!=='number' || !Number.isFinite(row.balance_credit)) throw new AuthError('protocol');
  return {credits:row.balance_credit,updated:requiredString(row.updated_at)};
}
export type Ledger='transactions'|'batches'|'topups';
export async function walletPage(s:AdminScope,kind:Ledger,page:number) {
  if(!Number.isSafeInteger(page) || page<1)throw new AuthError('request');
  const row=object(await s.connection.request('/api/cloud-billing/'+kind+'?page='+page+'&page_size=20','GET'));
  const total=integer(row,'total');
  if(row.page!==page || row.page_size!==20)throw new AuthError('protocol');
  const items=rows(row.items).map(v=>{
    if(v.owner_id!==s.userId)throw new AuthError('protocol');
    const id=pathId(v.id),date=requiredString(v.created_at);
    if(kind==='batches')return {id,date,title:textField(v.source_type)||'额度批次',value:'剩余 '+(integer(v,'remaining_micro')/1e6).toLocaleString()+' 积分'};
    if(kind==='topups')return {id,date,title:textField(v.status)||'充值订单',value:priceLabel(integer(v,'amount_cents'),currency(v))};
    return {id,date,title:textField(v.description)||requiredString(v.tx_type),value:(integer(v,'amount_micro',Number.MIN_SAFE_INTEGER)/1e6).toLocaleString()+' 积分'};
  });
  if(items.length>20 || new Set(items.map(x=>x.id)).size!==items.length) throw new AuthError('protocol');
  return {items,next:page*20<total};
}
export async function creditTiers(s:AdminScope) {
  return rows(await s.connection.request('/api/cloud-billing/price-tiers','GET')).map(v=>({id:pathId(v.id),name:textField(v.display_name),
    credits:integer(v,'credits',1),price:integer(v,'amount_cents',1),bonus:v.bonus_credits==null?0:integer(v,'bonus_credits')}));
}
export async function creditCheckout(s:AdminScope,tier:string) {
  const result=object(await s.connection.request('/api/cloud-billing/checkout-sessions','POST',undefined,{tier_id:pathId(tier)}));
  return {session:pathId(result.session_id),url:paymentLink(result)};
}
export async function lookupCheckout(s:AdminScope,kind:'credits'|'addon',id:string) {
  const result=object(await s.connection.request((kind==='addon'?'/api/cloud-subscriptions/autopilot-addon':'/api/cloud-billing')+
    '/checkout-sessions/'+pathId(id),'GET',kind==='addon'?s.workspace.slug:undefined));
  if(kind==='addon' && result.session_id!==id)throw new AuthError('protocol');
  return requiredString(result.status);
}
export async function previewPlan(s:AdminScope,plan:Plan) {
  const row=object(await adminRequest(s,'/api/cloud-subscriptions/plan-changes/preview','POST',{plan}));
  if(row.target_plan!==plan)throw new AuthError('protocol');
  return {kind:'plan' as const,plan,seats:integer(row,'seats',1),version:integer(row,'subscription_version'),currency:currency(row),
    prorated:integer(row,'proration_amount',Number.MIN_SAFE_INTEGER),next:integer(row,'next_invoice_amount'),quoted:requiredString(row.quoted_at)};
}
export async function previewSeats(s:AdminScope,seats:number) {
  if(!Number.isSafeInteger(seats)||seats<1)throw new AuthError('request');
  const row=object(await adminRequest(s,'/api/cloud-subscriptions/seats/purchase-preview','POST',{additional_seats:seats}));
  const current=integer(row,'current_seats',1);
  if(row.additional_seats!==seats || row.resulting_seats!==current+seats)throw new AuthError('protocol');
  return {kind:'seats' as const,seats,current,version:integer(row,'purchase_version'),currency:currency(row),
    prorated:integer(row,'proration_amount'),next:integer(row,'next_invoice_amount'),quoted:requiredString(row.quoted_at)};
}
export type BillingQuote=Awaited<ReturnType<typeof previewSeats|typeof previewPlan>>;
type Purchase={kind:'checkout';plan:Plan;interval:Interval}|{kind:'addon';packs:number;price:number;currency:string}|{kind:'portal'}|BillingQuote;
export async function submitSubscription(s:AdminScope,purchase:Purchase,key:string) {
  const live=await billingSummary(s);
  const send=async(path:string,body?:object)=>object(await s.connection.request('/api/cloud-subscriptions/'+path,'POST',s.workspace.slug,
    body?{...body,idempotency_key:key}:undefined,undefined,key));
  if(purchase.kind==='portal' && live.actions.portal) return {url:paymentLink(await send('portal-sessions'))};
  if(purchase.kind==='checkout' && live.actions.checkout) return {url:paymentLink(await send('checkout-sessions',{plan:purchase.plan,interval:purchase.interval}))};
  if(purchase.kind==='addon' && live.actions.addon) {
    const r=await send('autopilot-addon/checkout-sessions',{packs:purchase.packs,expected_unit_amount:purchase.price,currency:purchase.currency.toLowerCase()});
    return {url:paymentLink(r),session:pathId(r.session_id)};
  }
  if(purchase.kind==='plan' && live.actions.changePlan) {
    const r=await send('plan-changes',{plan:purchase.plan,expected_subscription_version:purchase.version,quoted_at:purchase.quoted,
      accepted_proration_amount:purchase.prorated,currency:purchase.currency.toLowerCase()});
    if(r.plan!==purchase.plan || currency(r)!==purchase.currency)throw new AuthError('protocol');
    return {status:'套餐已更改'};
  }
  if(purchase.kind==='seats' && live.actions.purchaseSeats) {
    const r=await send('seats/purchases',{additional_seats:purchase.seats,expected_current_seats:purchase.current,expected_purchase_version:purchase.version,
      accepted_proration_amount:purchase.prorated,currency:purchase.currency.toLowerCase()});
    if(r.additional_seats!==purchase.seats || r.resulting_seats!==purchase.current+purchase.seats)throw new AuthError('protocol');
    return {status:requiredString(r.status)};
  }
  throw new AuthError('forbidden');
}
