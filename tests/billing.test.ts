import {test} from 'node:test';
import assert from 'node:assert/strict';
import {billingSummary,paymentLink,previewSeats,priceLabel,submitSubscription,walletPage} from '../src/billing.ts';
import type {WorkspaceConnection} from '../src/workspaces.ts';
const ws={id:'w',slug:'team',name:'Team'};
const scope=(request:WorkspaceConnection['request'])=>({workspace:ws,userId:'u',connection:{request} as WorkspaceConnection});
const key='39985c3c-8d82-49ae-ad95-d632bf099e2d';
const summary={entitlement:{workspace_id:'w',plan:'pro',status:'active',seats:2},human_members:2,available_actions:{purchase_seats:true}};
test('subscription permissions and amounts come from the current workspace and an explicit quote',async()=>{
  const quote={current_seats:2,additional_seats:3,resulting_seats:5,purchase_version:4,currency:'jpy',proration_amount:1200,
    next_invoice_amount:4000,quoted_at:'2026-12-03T00:00:00Z'};
  const s=scope(async (path,method,slug,body,_headers,requestKey)=>{
    assert.equal(slug,ws.slug);
    if(path.endsWith('/summary'))return summary;
    if(path.endsWith('/purchase-preview')){assert.deepEqual(body,{additional_seats:3});return quote;}
    assert.equal(method,'POST');assert.equal(requestKey,key);
    assert.deepEqual(body,{additional_seats:3,expected_current_seats:2,expected_purchase_version:4,accepted_proration_amount:1200,
      currency:'jpy',idempotency_key:key});
    return {additional_seats:3,resulting_seats:5,status:'confirmed'};
  });
  const q=await previewSeats(s,3);
  assert.equal((await submitSubscription(s,q,key)).status,'confirmed');
  assert.match(priceLabel(q.prorated,q.currency),/1,200/);
  await assert.rejects(submitSubscription(scope(async()=>({...summary,available_actions:{}})),q,key),{kind:'forbidden'});
  await assert.rejects(billingSummary(scope(async()=>({...summary,entitlement:{...summary.entitlement,workspace_id:'other'}}))),{kind:'protocol'});
});
test('wallet records require the current account and payment links require HTTPS without embedded credentials',async()=>{
  await assert.rejects(walletPage(scope(async()=>({page:1,page_size:20,total:1,items:[{id:'row',owner_id:'another'}]})),'topups',1),{kind:'protocol'});
  assert.throws(()=>paymentLink({url:'javascript:void(0)'}),{kind:'protocol'});
  assert.throws(()=>paymentLink({url:'https://user:secret@example.test/page'}),{kind:'protocol'});
  assert.equal(paymentLink({url:'https://checkout.example.test/checkout'}),'https://checkout.example.test/checkout');
});
