// Expo substitutes these values when building the isolated acceptance APK.
// The binding allows readback of journals created by 0.4.17.
export function isLocalCommentOrigin(origin: string) {
  return /^https:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) &&
    origin === process.env.EXPO_PUBLIC_AETHERA35_COMMENT_ORIGIN;
}

export function allowsCommentReceipts(origin: string, workspaceId: string) {
  return isLocalCommentOrigin(origin) && /^[0-9a-f-]{36}$/.test(workspaceId) &&
    workspaceId === process.env.EXPO_PUBLIC_AETHERA35_COMMENT_WORKSPACE;
}

const labWorkspace = '93000000-0000-4000-8000-000000000001';
const labIssue = '93000000-0000-4000-8000-000000000002';
export const localCommentPath = `/v1/workspaces/${labWorkspace}/issues/${labIssue}`;
export const localStatusPath = localCommentPath + '/transitions';
export const operationId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

function matchesLab(origin: string, workspaceId: string, issueId: string) {
  return origin === 'https://127.0.0.1:19893' && workspaceId === labWorkspace && issueId === labIssue;
}

export function allowsLocalCommentContract(origin: string, workspaceId: string, issueId: string) {
  return process.env.EXPO_PUBLIC_AETHERA93_LOCAL_COMMENTS === '1' && matchesLab(origin, workspaceId, issueId);
}

export function allowsLocalStatusContract(origin: string, workspaceId: string, issueId: string) {
  return process.env.EXPO_PUBLIC_LOCAL_TRANSITIONS === '1' && matchesLab(origin, workspaceId, issueId);
}

export function allowsLocalIssueRequest(origin: string, path: string, method: string, body?: object) {
  const transition = path.startsWith(localStatusPath + '/');
  const prefix = transition ? localStatusPath : localCommentPath;
  const enabled = transition ? allowsLocalStatusContract : allowsLocalCommentContract;
  if (!enabled(origin, labWorkspace, labIssue) || !path.startsWith(prefix + '/')) return false;
  const action = path.slice(prefix.length + 1);
  if (action === 'preview' && method === 'POST' && body) {
    const draft = body as Record<string, unknown>;
    if (transition) {
      return draft.kind === 'transition' && typeof draft.target === 'string' && !!draft.target.trim() &&
        Object.keys(draft).length === 2;
    }
    return draft.kind === 'comment' && typeof draft.content === 'string' &&
      (draft.parent === null || typeof draft.parent === 'string') && Object.keys(draft).length === 3;
  }
  const [route, key, ...extra] = action.split('/');
  return body === undefined && extra.length === 0 && operationId.test(key ?? '') &&
    ((route === 'confirm' && method === 'POST') || (route === 'receipt' && method === 'GET'));
}
