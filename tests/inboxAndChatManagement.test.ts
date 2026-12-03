import assert from 'node:assert/strict';
import { test } from 'node:test';
import { archivedPage, getPreferences, setPreference, updateInboxItem, type PersonalScope } from '../src/inboxActions.ts';
import { changeChat, deleteArchivedChat } from '../src/chatManagement.ts';
import { listChatSessions } from '../src/personal.ts';
import type { WorkspaceConnection } from '../src/workspaces.ts';

const workspace = {id:'w',slug:'workspace'};
const userId = 'a';
const when = new Date().toISOString();
function scope(request: WorkspaceConnection['request']): PersonalScope {
  return {workspace, userId, connection:{request} as WorkspaceConnection};
}
const item = {id:'item', issue_id:'issue', read:false, archived:true, recipient_type:'member', recipient_id:'a',
  workspace_id:'w', title:'Notification', created_at:when};
const session = {id:'chat', title:'Chat', workspace_id:'w', creator_id:'a', status:'active', updated_at:when, unread_count:0};

test('archive pages isolate the recipient and validate the cursor before offering another page', async () => {
  const result = await archivedPage(scope(async (path,_method,slug) => {
    assert.equal(path,'/api/inbox/archived/page?limit=25&cursor=a%2Fb'); assert.equal(slug,workspace.slug);
    return {items:[item],has_more:true,next_cursor:'next'};
  }), 'a/b');
  assert.equal(result.next, 'next'); assert.equal(result.items[0].id,'item');
  await assert.rejects(archivedPage(scope(async () => ({items:[{...item,recipient_id:'b'}],has_more:false}))),{kind:'protocol'});
  await assert.rejects(archivedPage(scope(async () => ({items:[],has_more:true,next_cursor:'a'})),'a'),{kind:'protocol'});
});
test('snooze affects the chosen issue group and rejects invalid deadlines and unrelated receipts', async () => {
  const future = new Date(Date.now()+3600000);
  const s = scope(async (path,method,slug,body) => {
    assert.deepEqual([path,method,slug],['/api/inbox/item/snooze','POST',workspace.slug]); assert.deepEqual(body,{until:future.toISOString()});
    return {issue_id:'issue',count:2};
  });
  assert.equal(await updateInboxItem(s,{id:'item',issueId:'issue'},'snooze',future),2);
  await assert.rejects(updateInboxItem(s,{id:'item'},'snooze',future),{kind:'request'});
  await assert.rejects(updateInboxItem(s,{id:'item',issueId:'issue'},'snooze',new Date(0)),{kind:'request'});
  await assert.rejects(updateInboxItem(scope(async () => ({count:1,issue_id:'another'})),{id:'item',issueId:'issue'},'unsnooze'),{kind:'protocol'});
});
test('notification edits patch only the chosen key and verify workspace and returned value', async () => {
  const s = scope(async (path,method,slug,body) => {
    assert.deepEqual([path,method,slug],['/api/notification-preferences','PATCH',workspace.slug]);
    assert.deepEqual(body,{preferences:{comments:'muted'}});
    return {workspace_id:'w',preferences:{comments:'muted',future_group:'all'}};
  });
  await setPreference(s,'comments','muted');
  await assert.rejects(setPreference(s,'others_issues','muted'),{kind:'request'});
  await assert.rejects(getPreferences(scope(async () => ({workspace_id:'other',preferences:{}}))),{kind:'protocol'});
});
test('archived chats are filtered from the owner-scoped all-status feed and mutations verify their receipts', async () => {
  const archived = {...session,id:'archived',status:'archived'};
  const s = scope(async path => {assert.equal(path,'/api/chat/sessions?status=all');return [session,archived];});
  assert.deepEqual((await listChatSessions(s.connection,workspace,userId,true)).map(row=>row.id),['archived']);
  const renamed = scope(async (path,method,slug,body) => {
    assert.deepEqual([path,method,slug,body],['/api/chat/sessions/chat','PATCH',workspace.slug,{title:'New name'}]);
    return {...session,title:'New name'};
  });
  await changeChat(renamed,'chat',{title:' New name '});
  await assert.rejects(changeChat(scope(async () => ({...session,creator_id:'b'})),'chat',{pinned:true}),{kind:'protocol'});
  await assert.rejects(deleteArchivedChat(scope(async (_path,method) => {assert.equal(method,'GET');return session;}),'chat'),{kind:'conflict'});
});
