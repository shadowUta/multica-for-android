import { useCallback, useContext, useState } from 'react';
import { View } from 'react-native';
import { Field } from './AdminForm';
import { Button, ReadStatus, Text, ThemeContext } from './controls';
import { listIssues, issuePageSize, type Issue } from './issues';
import type { IssueWriteScope } from './issueMutations';
import { useForegroundRead } from './useForegroundRead';

export function CollaborationIssuePicker({ scope, exclude, disabled, select }: {
  scope: IssueWriteScope; exclude: string; disabled: boolean; select: (issue: Issue) => void;
}) {
  const { styles } = useContext(ThemeContext);
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState({ query:'', page:0 });
  const { connection, workspace } = scope;
  const read = useCallback(() => listIssues(connection, workspace, search.query, search.page),
    [connection, workspace, search]);
  const results = useForegroundRead(read, 60_000, 0);
  return <View style={styles.field}>
    <Field label="搜索议题标题或编号" value={query} set={setQuery} editable={!disabled} />
    <Button secondary title="搜索议题" disabled={disabled} onPress={() => setSearch({ query:query.trim(),page:0 })} />
    <ReadStatus {...results} label="可选议题" onRefresh={() => void results.refresh()} />
    {!results.error && results.data && <>
      {results.data.issues.filter(i => i.id !== exclude).map(i =>
        <Button key={i.id} title={i.identifier + ' · ' + i.title} secondary disabled={disabled} onPress={() => select(i)} />)}
      {!results.data.issues.some(i => i.id !== exclude) && <Text style={styles.body}>本页没有可选议题。</Text>}
      <View style={styles.actions}>
        {search.page > 0 && <Button title="上一页议题" secondary disabled={disabled}
          onPress={() => setSearch({ ...search,page:search.page-1 })} />}
        {(search.page + 1) * issuePageSize < results.data.total && <Button title="下一页议题" secondary disabled={disabled}
          onPress={() => setSearch({ ...search,page:search.page+1 })} />}
      </View>
    </>}
  </View>;
}
