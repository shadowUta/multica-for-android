import {test} from 'node:test';
import assert from 'node:assert/strict';
import {changedLines,manageDocComment,postDocComment,quoteAnchors,restoreDocument} from '../src/documentHistory.ts';
import type {DocScope} from '../src/documents.ts';
import type {WorkspaceConnection} from '../src/workspaces.ts';

const workspace={id:'space',name:'Demo',slug:'demo'};
const doc={id:'notes',folder:null,title:'Notes',content:'正文',revision:3};
function scope(request:WorkspaceConnection['request']):DocScope{
  return {workspace,connection:{request} as WorkspaceConnection};
}

test('compares the changed lines including insertions and removals at the edges',()=>{
  assert.deepEqual(changedLines('a\nb','a\nc\nb'),{first:2,before:[],after:['c']});
  assert.deepEqual(changedLines('a\nb','b'),{first:1,before:['a'],after:[]});
  assert.deepEqual(changedLines('a','a'),{first:2,before:[],after:[]});
});

test('duplicates can be disambiguated by surrounding text, including overlapping and Unicode matches',()=>{
  const around='🚀'.repeat(70);
  const matches=quoteAnchors(around+'aaa'+around,'aa');
  assert.deepEqual(matches.map(x=>x.start),[around.length,around.length+1]);
  assert.equal(matches[0].prefix,'🚀'.repeat(64));
  assert.equal(matches[1].suffix,'🚀'.repeat(64));
  assert.deepEqual(quoteAnchors('a b',' '),[]);
});

test('stale document revisions block both a restore and an anchored discussion before any write',async()=>{
  const api=scope(async(path,method)=>{
    assert.equal(method,'GET');assert.equal(path,'/api/docs/notes?flush=true');
    return {...doc,workspace_id:workspace.id,folder_id:null,revision:4};
  });
  await assert.rejects(restoreDocument(api,doc,1),{kind:'conflict'});
  await assert.rejects(postDocComment(api,doc,'me','Hello',{quote:doc.content,start:0}),{kind:'conflict'});
});
test('a member cannot delete someone else’s reply and an unrelated response cannot acknowledge a reply',async()=>{
  const entry={id:'r',parent:'p',content:'hi',quote:'',author:'other',type:'member',resolved:false,created:'2026-01-01'};
  const api=scope(async(_path,method)=>{
    assert.equal(method,'POST');
    return {id:'x',doc_id:'notes',content:'hi',author_type:'member',author_id:'me',created_at:'2026-01-01'};
  });
  await assert.rejects(manageDocComment(api,'notes',entry,'me','delete'),{kind:'forbidden'});
  await assert.rejects(postDocComment(api,doc,'me','hi',{parent:'p'}),{kind:'protocol'});
});
