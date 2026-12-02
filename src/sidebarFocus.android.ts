import { requireNativeModule } from 'expo';
import { findNodeHandle, type Text, type View } from 'react-native';

const nativeFocus = requireNativeModule<{
  handOff(sidebarTag: number, menuTag: number): Promise<void>;
  restoreAccessibilityFocus(tag: number): Promise<void>;
  setDrawerGestureArea(tag: number, enabled: boolean): Promise<void>;
}>('MulticaSidebarFocus');

export function setDrawerGestureArea(node: View, enabled: boolean) {
  const tag = findNodeHandle(node);
  if (tag != null) void nativeFocus.setDrawerGestureArea(tag, enabled).catch(() => {});
}

export function handOffSidebarFocus(sidebar: View, menu: View): Promise<void> | undefined {
  const sidebarTag = findNodeHandle(sidebar);
  const menuTag = findNodeHandle(menu);
  if (sidebarTag != null && menuTag != null) return nativeFocus.handOff(sidebarTag, menuTag);
}

export function restoreScreenReaderFocus(node: View | Text) {
  const tag = findNodeHandle(node);
  if (tag != null) void nativeFocus.restoreAccessibilityFocus(tag).catch(() => {});
}
