import { ArrowLeft } from 'lucide-react-native';
import { useContext, type ReactNode } from 'react';
import { Modal, ScrollView, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { IconButton, Text, ThemeContext } from './controls';

export function AttachmentPreviewFrame({ name, media, onClose, children }: {
  name: string; media: boolean; onClose: () => void; children: ReactNode;
}) {
  const { styles } = useContext(ThemeContext);
  return <Modal visible presentationStyle="fullScreen" onRequestClose={onClose}
    supportedOrientations={['portrait', 'landscape-left', 'landscape-right']}>
    <SafeAreaView style={styles.root} accessibilityViewIsModal>
      <View style={styles.workspaceHeader}>
        <IconButton label="关闭附件预览" icon={ArrowLeft} onPress={onClose} />
        <Text accessibilityRole="header" numberOfLines={1} ellipsizeMode="middle"
          style={[styles.headerText, styles.rowTitle]}>{name}</Text>
      </View>
      {media ? <View testID="attachment-media-viewport" style={{ flex: 1, backgroundColor: 'black' }}>{children}</View> :
        <ScrollView style={{ flex: 1 }} contentContainerStyle={[styles.paneContent, styles.widePane]}>{children}</ScrollView>}
    </SafeAreaView>
  </Modal>;
}
