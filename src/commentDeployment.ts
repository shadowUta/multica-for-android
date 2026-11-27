// Expo substitutes these values when building the isolated acceptance APK.
// Default builds have no write target. An entered service URL never opts in.
export function isLocalCommentOrigin(origin: string) {
  return /^https:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) &&
    origin === process.env.EXPO_PUBLIC_AETHERA35_COMMENT_ORIGIN;
}

export function allowsCommentDelivery(origin: string, workspaceId: string) {
  return isLocalCommentOrigin(origin) && /^[0-9a-f-]{36}$/.test(workspaceId) &&
    workspaceId === process.env.EXPO_PUBLIC_AETHERA35_COMMENT_WORKSPACE;
}
