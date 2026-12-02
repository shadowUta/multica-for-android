import { AccessibilityInfo, type HostInstance, type View } from 'react-native';

// Other platforms route edge gestures through the normal touch responder.
export function setDrawerGestureArea(_node: View, _enabled: boolean) {}

export function handOffSidebarFocus(sidebar: View, menu: View): void | Promise<void> {
  const host = sidebar as unknown as HTMLElement;
  if (host.ownerDocument && host.contains(host.ownerDocument.activeElement)) menu.focus();
}

export function restoreScreenReaderFocus(node: HostInstance) {
  AccessibilityInfo.sendAccessibilityEvent(node, 'focus');
}
