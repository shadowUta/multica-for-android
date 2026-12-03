import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyBuilderProposal, builderInput, builderMessageText, builderProposal, emptyBuilderDraft, storedBuilderDraft } from '../src/agentBuilderProtocol.ts';

test('shows only the human request or assistant prose and parses complete replies including literal newlines', () => {
  const input = builderInput('  编写摘要  ', emptyBuilderDraft, { id: 'rt', name: '设备', provider: 'codex' },
    { models: null, skills: [], members: [{ id: 'member', name: '用户' }] });
  assert.equal(builderMessageText('user', input), '编写摘要');
  const text = '已经准备。\n<agent_draft>{"instructions":"答复\n保留日期"}';
  assert.equal(builderMessageText('assistant', text), '已经准备。');
  assert.equal(builderProposal(text, false), undefined);
  assert.equal(builderProposal(text, true)?.instructions, '答复\n保留日期');
  assert.equal(builderProposal('建议 <agent_draft>{broken}</agent_draft>', true), undefined);
});

test('keeps runtime models and members within the catalog and ignores unsolicited environment or tools', () => {
  const original = { ...emptyBuilderDraft, model: 'existing', thinking_level: 'high' };
  const draft = applyBuilderProposal(original, {
    name: '草稿', model: 'ghost', skill_ids: ['ok', 'ok', 'ghost'], permission_scope: 'members',
    member_ids: ['good', 'stranger'], team_ids: ['stranger'], custom_env: { foo: 'x' },
  }, 'message', { models: null, members: [{ id:'good',name:'成员' }], skills: [{ id:'ok',name:'技能',description:'' }] });
  assert.equal(draft.model, 'existing');
  assert.equal(draft.thinking_level, 'high');
  assert.deepEqual(draft.skill_ids, ['ok']);
  assert.deepEqual(draft.member_ids, ['good']);
  assert.deepEqual(draft.team_ids, []);
  assert.ok(!('custom_env' in draft));
  assert.equal(draft.applied_message_id,'message');
  assert.throws(() => storedBuilderDraft({ permission_scope:'admin' }));
  const restricted = applyBuilderProposal(draft,{ permission_scope:'private' },'later',{ models:null,skills:[],members:[] });
  assert.deepEqual(restricted.member_ids,[]);
});
