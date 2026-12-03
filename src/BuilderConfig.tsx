import { useContext, useState } from 'react';
import { View } from 'react-native';
import { Field } from './AdminForm';
import { Button, Text, ThemeContext } from './controls';
import type { BuilderDraft, BuilderOptions } from './agentBuilderProtocol';

const scopes = { private: '仅自己', workspace: '整个工作区', members: '指定成员' } as const;
export function BuilderConfig({ draft, options, edit, disabled, onChange }: {
  draft: BuilderDraft; options: BuilderOptions; edit: boolean; disabled: boolean; onChange: (next: BuilderDraft) => void;
}) {
  const { styles } = useContext(ThemeContext);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const memberName = (id: string) => options.members.find(v => v.id === id)?.name ?? id;
  const skillName = (id: string) => options.skills.find(v => v.id === id)?.name ?? id;
  function toggle(key: 'member_ids' | 'skill_ids', id: string) {
    const old = draft[key];
    onChange({ ...draft, [key]: old.includes(id) ? old.filter(item => item !== id) : [...old, id] });
  }
  return <View style={styles.field}>
    {([['name', '智能体名称'], ['description', '智能体描述'], ['instructions', '工作指令']] as const).map(([key, label]) =>
      edit ? <Field key={key} label={label} value={draft[key]} multiline={key !== 'name'} editable={!disabled}
        set={text => onChange({ ...draft, [key]: text })} /> : <View key={key} style={styles.field}>
        <Text style={styles.label}>{label}</Text><Text selectable style={styles.body}>{draft[key] || '未填写'}</Text>
      </View>)}
    <Text style={styles.body}>模型 · {draft.model || '运行设备默认模型'}</Text>
    {!!draft.thinking_level && <Text style={styles.body}>思考深度 · {draft.thinking_level}</Text>}
    {!!draft.service_tier && <Text style={styles.body}>服务级别 · {draft.service_tier}</Text>}
    <Text style={styles.body}>调用权限 · {scopes[draft.permission_scope]}</Text>
    {draft.permission_scope === 'members' && <Text style={styles.body}>
      {[...draft.member_ids.map(memberName), ...draft.team_ids.map(id => '团队 ' + id)].join('、') || '尚未指定成员'}
    </Text>}
    <Text style={styles.body}>技能 · {draft.skill_ids.map(skillName).join('、') || '无'}</Text>
    {!!draft.avatar_url && <Text selectable style={styles.body}>头像 · {draft.avatar_url}</Text>}
    {draft.conversation_starters.map((item, i) => <View key={i} style={styles.field}>
      <Text style={styles.label}>开场问题 · {item.label}</Text><Text selectable style={styles.body}>{item.prompt}</Text>
      {edit && <Button danger secondary title={'移除开场问题 ' + (i + 1)} disabled={disabled}
        onPress={() => onChange({ ...draft, conversation_starters: draft.conversation_starters.filter((_, index) => index !== i) })} />}
    </View>)}
    {edit && <Button secondary expanded={optionsOpen} title={optionsOpen ? '收起模型、权限与技能' : '调整模型、权限与技能'}
      disabled={disabled} onPress={() => setOptionsOpen(!optionsOpen)} />}
    {edit && optionsOpen && <View style={styles.field}>
      <Text style={styles.label}>调用权限</Text>
      <View style={styles.actions}>{(Object.keys(scopes) as (keyof typeof scopes)[]).map(key =>
        <Button key={key} title={scopes[key]} secondary={draft.permission_scope !== key} disabled={disabled}
          onPress={() => onChange({ ...draft, permission_scope: key,
            ...(key !== 'members' ? { member_ids: [], team_ids: [] } : {}) })} />)}</View>
      {draft.permission_scope === 'members' && options.members.map(m => <Button key={m.id} secondary title={(draft.member_ids.includes(m.id) ? '已选 · ' : '') + m.name}
        disabled={disabled} onPress={() => toggle('member_ids', m.id)} />)}
      <Text style={styles.label}>模型</Text>
      <Button title="运行设备默认模型" secondary={!!draft.model} disabled={disabled}
        onPress={() => onChange({ ...draft, model: '', thinking_level: '', service_tier: '' })} />
      {options.models?.map(m => <Button key={m.id} title={m.label} secondary={m.id !== draft.model} disabled={disabled}
        onPress={() => onChange({ ...draft, model: m.id, thinking_level: '', service_tier: '' })} />)}
      {!!options.skills.length && <Text style={styles.label}>工作区技能</Text>}
      {options.skills.map(skill => <Button key={skill.id} secondary title={(draft.skill_ids.includes(skill.id) ? '已选 · ' : '') + skill.name}
        disabled={disabled} onPress={() => toggle('skill_ids', skill.id)} />)}
    </View>}
  </View>;
}
