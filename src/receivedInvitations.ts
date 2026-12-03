import { AuthError, object } from './auth.ts';
import { pathId, requiredString, rows, textField, type WorkspaceConnection } from './workspaces.ts';

export type InvitationAccount = { id: string; email?: string };
export type InvitationDecision = 'accept' | 'decline';
const statuses = ['pending', 'accepted', 'declined', 'revoked', 'expired'] as const;
type InvitationStatus = (typeof statuses)[number];
type InvitationRole = 'member' | 'admin' | 'guest';

export type ReceivedInvitation = {
  id: string;
  workspaceId: string;
  workspaceName: string;
  inviter: string;
  role: InvitationRole;
  expiresAt: string;
  status: InvitationStatus;
};

function decodeInvitation(row: Record<string, unknown>, account: InvitationAccount): ReceivedInvitation {
  const recipient = requiredString(row.invitee_email).trim().toLowerCase();
  if (row.invitee_user_id !== account.id && recipient !== account.email?.trim().toLowerCase()) {
    throw new AuthError('forbidden');
  }
  const role = row.role;
  const status = row.status as InvitationStatus;
  if ((role !== 'member' && role !== 'admin' && role !== 'guest') || !statuses.includes(status)) {
    throw new AuthError('protocol');
  }
  const expiresAt = requiredString(row.expires_at);
  if (!Number.isFinite(Date.parse(expiresAt))) throw new AuthError('protocol');
  return {
    id: pathId(row.id), workspaceId: pathId(row.workspace_id),
    workspaceName: requiredString(row.workspace_name),
    inviter: textField(row.inviter_name) || textField(row.inviter_email),
    role, status, expiresAt,
  };
}

export async function listReceivedInvitations(connection: WorkspaceConnection, account: InvitationAccount) {
  return rows(await connection.request('/api/invitations')).map(row => {
    const invitation = decodeInvitation(row, account);
    if (invitation.status !== 'pending') throw new AuthError('protocol');
    return invitation;
  });
}

export async function readReceivedInvitation(connection: WorkspaceConnection, account: InvitationAccount, invitation: ReceivedInvitation) {
  const row = object(await connection.request('/api/invitations/' + pathId(invitation.id)));
  const current = decodeInvitation(row, account);
  if (current.id !== invitation.id || current.workspaceId !== invitation.workspaceId) throw new AuthError('protocol');
  return current;
}

export async function respondToInvitation(connection: WorkspaceConnection, account: InvitationAccount,
  invitation: ReceivedInvitation, decision: InvitationDecision) {
  const reply = await connection.request('/api/invitations/' + pathId(invitation.id) + '/' + decision, 'POST');
  if (decision === 'decline') {
    if (reply !== null) throw new AuthError('protocol');
    return;
  }
  const member = object(reply);
  if (member.workspace_id !== invitation.workspaceId || member.user_id !== account.id) throw new AuthError('protocol');
}
