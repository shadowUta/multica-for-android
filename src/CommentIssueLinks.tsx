import { useContext } from 'react';
import { AppState, View } from 'react-native';
import { getIssue } from './issues';
import type { IssuePreviewScope } from './IssuePreview';
import { Button, ThemeContext } from './controls';
import { useWorkspaceWrite, WriteNotice } from './WorkspaceWrite';

export function CommentIssueLinks({scope,content,open}:{
  scope:IssuePreviewScope; content:string; open:(id:string,project:string|null)=>void;
}) {
  const { styles } = useContext(ThemeContext);
  const action = useWorkspaceWrite(scope.issue.id);
  const links = new Map<string,string>();
  for (const match of content.matchAll(/\[([^\]\n]{1,100})\]\(mention:\/\/issue\/([a-zA-Z0-9_-]+)\)/g)) {
    if (match[2] !== scope.issue.id) links.set(match[2],match[1]);
  }
  if (!links.size) return null;
  return <View style={styles.field}>
    {[...links].map(([id,label]) => <Button key={id} title={'查看引用议题 ' + label} secondary disabled={action.busy}
      onPress={() => void action.run(async live => {
        const issue = await getIssue(scope.connection,scope.workspace,id);
        const source = await scope.refreshIssue();
        if (source.id === scope.issue.id && source.projectId === scope.issue.projectId && live() && AppState.currentState === 'active') {
          open(issue.id,issue.projectId ?? null);
        }
        return '';
      })}/>)}
    <WriteNotice text={action.notice}/>
  </View>;
}
