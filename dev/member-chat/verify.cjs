const { strict: assert } = require('node:assert');
const { createHash, randomUUID } = require('node:crypto');
const { readFileSync, writeFileSync } = require('node:fs');

async function main() {
  const [configPath, reportPath] = process.argv.slice(2);
  if (!configPath || !reportPath) throw new Error('Pass a local synthetic fixture configuration and an evidence output path.');
  const {origin, workspaceId, slug, users} = JSON.parse(readFileSync(configPath));
  assert.ok(new URL(origin).hostname === '127.0.0.1', 'A loopback fixture is required');
  const [alice, bob, carol] = users;
  const evidence = { passed: false, workspace: 'isolated synthetic fixture', checks: {}, http: {} };
  async function req(who, method, path, expected, data, key) {
    const headers = { Authorization: 'Bearer '+who.token, 'X-Workspace-Slug':slug };
    if (key) headers['Idempotency-Key']=key;
    const multipart=data instanceof FormData;
    if (data && !multipart) headers['Content-Type']='application/json';
    const res=await fetch(origin+'/api/member-chat'+path,{method,headers,body:data&&(multipart?data:JSON.stringify(data)),redirect:'error'});
    evidence.http[res.status]=(evidence.http[res.status]??0)+1;
    assert.ok([expected].flat().includes(res.status),method+' '+path.replace(/[0-9a-f-]{36}/ig,':id')+' returned '+res.status);
    if (res.status===204) return;
    if (path.endsWith('/download')) {
      assert.equal(res.headers.get('cache-control'),'private, no-store');
      return Buffer.from(await res.arrayBuffer());
    }
    return res.json();
  }
  try {
    const {members}=await req(alice,'GET','/members',200);
    assert.ok(users.every(u=>members.some(m=>m.user_id===u.id)));
    const dm={kind:'direct',member_ids:[bob.id],submission_id:randomUUID()};
    const [left,right]=await Promise.all([req(alice,'POST','/rooms',[200,201],dm),
      req(bob,'POST','/rooms',[200,201],{...dm,member_ids:[alice.id],submission_id:randomUUID()})]);
    assert.equal(left.id,right.id);assert.equal(left.workspace_id,workspaceId);assert.equal(left.members.length,2);
    const dpath='/rooms/'+left.id;
    assert.equal((await req(alice,'POST','/rooms',200,dm)).id,left.id);
    const membersBefore=await req(bob,'GET',dpath,200);
    assert.equal(membersBefore.kind,'direct');
    const already=await req(alice,'GET',dpath+'/messages?limit=1',200);
    const bytes=Buffer.alloc(288011);for(let i=0;i<bytes.length;i++) bytes[i]=(i*13+7)%251;
    const fileKey=randomUUID();
    const upload=async()=>{const data=new FormData();data.append('file',new Blob([bytes],{type:'application/octet-stream'}),'member-fixture.bin');
      return req(alice,'POST',dpath+'/files',[200,201],data,fileKey)};
    const file=await upload();assert.equal(file.message_id,null);assert.equal(file.size_bytes,bytes.length);
    assert.equal((await upload()).id,file.id);
    const send={submission_id:randomUUID(),content:'Synthetic DM',attachment_ids:[file.id]};
    const receipts=await Promise.all([req(alice,'POST',dpath+'/messages',[200,201],send),req(alice,'POST',dpath+'/messages',[200,201],send)]);
    assert.equal(receipts[0].id,receipts[1].id);assert.equal(receipts[0].attachments[0].message_id,receipts[0].id);
    assert.equal((await req(alice,'GET',dpath+'/submissions/'+send.submission_id,200)).id,receipts[0].id);
    const received=await req(bob,'GET',dpath+'/messages?limit=100',200);
    assert.equal(received.messages.filter(m=>m.submission_id===send.submission_id).length,1);
    const meta=await req(bob,'GET',dpath+'/files/'+file.id,200);assert.equal(meta.message_id,receipts[0].id);
    assert.deepEqual(Object.keys(meta).sort(),['id','workspace_id','room_id','uploader_id','message_id','filename','size_bytes','content_type'].sort());
    const downloaded=await req(bob,'GET',dpath+'/files/'+file.id+'/download',200);
    assert.deepEqual(downloaded,bytes);
    const reply=await req(bob,'POST',dpath+'/messages',201,{submission_id:randomUUID(),content:'Receipt verified',attachment_ids:[]});
    const newest=await req(alice,'GET',dpath+'/messages?limit=1',200);
    assert.equal(newest.messages[0].id,reply.id);assert.ok(newest.next_cursor);
    const older=await req(alice,'GET',dpath+'/messages?limit=1&before='+encodeURIComponent(newest.next_cursor),200);
    assert.equal(older.messages[0].id,receipts[0].id);
    evidence.checks.direct={pairReused:true,concurrentSendCount:1,senderReceipt:true,peerHistory:true,orderedPages:true,priorMessages:already.messages.length};
    evidence.checks.file={uploadReplay:true,metadataBound:true,originalAndDownloadedEqual:true,bytes:bytes.length,sha256:createHash('sha256').update(downloaded).digest('hex')};
    const gr=await req(alice,'POST','/rooms',201,{kind:'group',title:'Fixture group',member_ids:[bob.id],submission_id:randomUUID()});
    const gp='/rooms/'+gr.id;
    let row=await req(alice,'POST',gp+'/members',200,{user_id:carol.id});assert.equal(row.members.length,3);
    row=await req(alice,'DELETE',gp+'/members/'+carol.id,200);assert.equal(row.members.length,2);
    const rooms=await req(carol,'GET','/rooms',200);assert.ok(!rooms.rooms.some(r=>r.id===gr.id));
    row=await req(alice,'POST',gp+'/members',200,{user_id:carol.id});assert.equal(row.members.length,3);
    await req(alice,'POST',gp+'/leave',204);
    assert.equal((await req(bob,'GET',gp,200)).owner_id,bob.id);
    await req(carol,'POST',gp+'/leave',204);
    await req(bob,'POST',gp+'/leave',204);
    assert.ok(!(await req(bob,'GET','/rooms',200)).rooms.some(r=>r.id===gr.id));
    evidence.checks.group={add:true,remove:true,leave:true,ownerTransfer:true,lastMemberClosed:true};
    evidence.passed=true;
  } finally {writeFileSync(reportPath,JSON.stringify(evidence,null,2)+'\n');}
}
main().catch(error=>{console.error(error.message);process.exitCode=1});
