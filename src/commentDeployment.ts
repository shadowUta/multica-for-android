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
