import { AuthError, object } from './auth.ts';
import { getIssue, issuePath } from './issues.ts';
import { assertWorkspace, pathId, requiredString, rows, textField } from './workspaces.ts';
import type { CollaborationScope } from './issueCollaboration.ts';
import type { IssueAttachment } from './related.ts';

export type FileVersion = IssueAttachment & {
  comment: string;
  actor: string;
  actorType: string;
  actorName: string;
  created: string;
};
export type Deliverable = { key: string; latest: FileVersion; versions: FileVersion[] };
export function groupDeliverables(files: FileVersion[]): Deliverable[] {
  const groups = new Map<string, FileVersion[]>();
  const seen = new Set<string>();
  const compare = (a: FileVersion, b: FileVersion) =>
    Date.parse(a.created) - Date.parse(b.created) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  for (const file of files) {
    if (seen.has(file.id)) continue;
    seen.add(file.id);
    const key = file.mime.split(';')[0].trim().toLowerCase() + '\0' + file.name.trim();
    const versions = groups.get(key) ?? [];
    versions.push(file);
    groups.set(key, versions);
  }
  return [...groups]
    .map(([key, versions]) => {
      versions.sort(compare);
      return { key, versions, latest: versions.at(-1)! };
    })
    .sort((a, b) => compare(b.latest, a.latest));
}
export async function readDeliverables(s: CollaborationScope) {
  const base = issuePath(s.issueId);
  await getIssue(s.connection, s.workspace, s.issueId, s.projectId);
  const [inventory, timeline] = await Promise.all([
    s.connection.request(base + '/attachments', 'GET', s.workspace.slug),
    s.connection.request(base + '/timeline?limit=50', 'GET', s.workspace.slug),
  ]);
  function version(
    row: Record<string, unknown>,
    comment: string,
    actor: string,
    actorType: string,
    actorName: string
  ) {
    assertWorkspace(row, s.workspace);
    if (
      row.issue_id !== s.issueId ||
      row.comment_id !== comment ||
      row.chat_session_id ||
      row.chat_message_id ||
      !Number.isSafeInteger(row.size_bytes) ||
      Number(row.size_bytes) < 0 ||
      !Number.isFinite(Date.parse(textField(row.created_at)))
    )
      throw new AuthError('protocol');
    return {
      id: pathId(row.id),
      name: requiredString(row.filename),
      mime: requiredString(row.content_type),
      size: Number(row.size_bytes),
      created: requiredString(row.created_at),
      comment: pathId(comment),
      actor: pathId(actor),
      actorType,
      actorName,
    };
  }
  const byComment = new Map<string, FileVersion[]>();
  for (const row of rows(inventory)) {
    if (!row.comment_id || !row.comment_author_type || !row.comment_author_id || !row.comment_created_at) continue;
    const id = pathId(row.comment_id);
    const list = byComment.get(id) ?? [];
    list.push(version(row, id, pathId(row.comment_author_id), requiredString(row.comment_author_type), ''));
    byComment.set(id, list);
  }
  for (const row of rows(object(timeline).entries)) {
    if (row.type !== 'comment') continue;
    const id = pathId(row.id);
    if (row.deleted_at) {
      byComment.delete(id);
      continue;
    }
    byComment.set(
      id,
      rows(row.attachments ?? []).map((file) =>
        version(file, id, pathId(row.actor_id), requiredString(row.actor_type), textField(row.actor_name))
      )
    );
  }
  await getIssue(s.connection, s.workspace, s.issueId, s.projectId);
  return groupDeliverables([...byComment.values()].flat());
}
export function latestDeliverableLink(origin: string, slug: string, identifier: string, filename: string) {
  const base = new URL(origin);
  if (base.protocol !== 'https:' || base.username || base.password || base.origin !== origin)
    throw new AuthError('address');
  return (
    origin +
    '/' +
    encodeURIComponent(slug) +
    '/issues/' +
    encodeURIComponent(identifier) +
    '/deliverables/' +
    encodeURIComponent(filename)
  );
}
export async function verifyDeliverable(s: CollaborationScope, group: string, file: FileVersion) {
  const saved = (await readDeliverables(s)).find((v) => v.key === group)?.versions.find((v) => v.id === file.id);
  if (
    !saved ||
    saved.name !== file.name ||
    saved.size !== file.size ||
    saved.mime !== file.mime ||
    saved.comment !== file.comment
  )
    throw new AuthError('missing');
  return saved;
}
