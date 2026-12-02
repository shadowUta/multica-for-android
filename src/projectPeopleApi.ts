import { AuthError, object } from './auth.ts';
import { adminRequest, isAdmin, memberRole, members, type AdminScope } from './administrationApi.ts';
import { getProject } from './projects.ts';
import { pathId, rows, textField } from './workspaces.ts';

export async function readProjectPeople(scope: AdminScope, projectId: string) {
  const path = '/api/projects/' + pathId(projectId);
  const [project, raw, directory] = await Promise.all([
    getProject(scope.connection, scope.workspace, projectId), adminRequest(scope, path + '/members'), members(scope),
  ]);
  const response = object(raw);
  const manager = response.manager_id == null ? undefined : pathId(response.manager_id);
  const people = rows(response.members).map(row => {
    if (row.project_id !== projectId) throw new AuthError('protocol');
    const id = pathId(row.user_id);
    return { id, name: textField(row.name) || textField(row.email) || id };
  });
  if (new Set(people.map(p => p.id)).size !== people.length || response.total !== people.length) throw new AuthError('protocol');
  const role = memberRole(directory, scope.userId);
  if (project.private && !people.some(p => p.id === scope.userId)) throw new AuthError('forbidden');
  const editable = !project.archivedAt && (isAdmin(role) || (project.private && role === 'member' && manager === scope.userId));
  return { project, people, directory: editable ? directory : [], manager, editable };
}

export async function changeProjectPerson(scope: AdminScope, projectId: string, user: string, adding: boolean, live: () => boolean) {
  const before = await readProjectPeople(scope, projectId);
  if (!before.editable) throw new AuthError('forbidden');
  if (before.people.some(p => p.id === user) === adding) return;
  if (adding && !before.directory.some(p => p.user === user)) throw new AuthError('missing');
  if (!adding && before.project.leadType === 'member' && before.project.leadId === user) throw new AuthError('conflict');
  if (!live()) return;
  const path = '/api/projects/' + pathId(projectId) + '/members';
  try {
    if (adding) await adminRequest(scope, path, 'POST', { user_ids: [pathId(user)] });
    else await adminRequest(scope, path + '/' + pathId(user), 'DELETE');
  } catch (error) {
    if (!(error instanceof AuthError) || !['network', 'server', 'protocol'].includes(error.kind)) throw error;
    if (!live()) return;
    const after = await readProjectPeople(scope, projectId);
    if (after.people.some(p => p.id === user) !== adding) throw error;
  }
}
