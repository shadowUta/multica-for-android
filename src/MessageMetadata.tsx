import { useContext } from 'react';
import { View } from 'react-native';
import { Text, ThemeContext } from './controls';

const localTime = new Intl.DateTimeFormat(undefined, {
  year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
});

export function displayTime(value: string) {
  const timestamp = Date.parse(value.replace(/(\.\d{3})\d+/, '$1'));
  return Number.isFinite(timestamp) ? localTime.format(timestamp) : value;
}

export function MessageMetadata({ author, createdAt, relation }: {
  author: string; createdAt: string; relation?: string;
}) {
  const { styles } = useContext(ThemeContext);
  const time = displayTime(createdAt);
  return <View style={styles.rowMeta} accessible accessibilityLabel={[author, relation, time].filter(Boolean).join('，')}>
    <Text style={styles.authorLabel}>{author}</Text>
    {!!relation && <Text style={styles.rowCaption}>{relation}</Text>}
    {!!time && <Text style={styles.rowCaption}>{time}</Text>}
  </View>;
}
