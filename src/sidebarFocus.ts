import { AccessibilityInfo, type HostInstance, type View } from 'react-native';

export function handOffSidebarFocus(sidebar: View, menu: View): void | Promise<void> {
  const host = sidebar as unknown as HTMLElement;
  if (host.ownerDocument && host.contains(host.ownerDocument.activeElement)) menu.focus();
}

export function restoreScreenReaderFocus(node: HostInstance) {
  AccessibilityInfo.sendAccessibilityEvent(node, 'focus');
}
