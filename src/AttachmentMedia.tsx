import { useMemo } from 'react';
import type { StyleProp, ViewStyle } from 'react-native';
import type { AttachmentMediaKind } from './attachmentMediaFormat';

type Props = {
  handle: string;
  kind: AttachmentMediaKind;
  height: number;
  onError: () => void;
};
type NativeProps = {
  source: { handle: string; kind: AttachmentMediaKind };
  style: StyleProp<ViewStyle>;
  onMediaError: () => void;
};

export function AttachmentMedia({ handle, kind, height, onError }: Props) {
  const NativeMedia = useMemo(() => {
    const { requireNativeView } = require('expo') as typeof import('expo');
    return requireNativeView<NativeProps>('MulticaAttachmentViewer');
  }, []);
  const source = useMemo(() => ({ handle, kind }), [handle, kind]);
  return <NativeMedia source={source} style={{ width: '100%', height }} onMediaError={onError} />;
}
