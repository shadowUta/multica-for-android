import { useContext } from 'react';
import { View } from 'react-native';
import { Text, ThemeContext } from './controls';

const localTime = new Intl.DateTimeFormat(undefined, {
  year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
});

const clockTime = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });

function timestampOf(value: string) {
  return Date.parse(value.replace(/(\.\d{3})\d+/, '$1'));
}

export function displayTime(value: string) {
  const timestamp = timestampOf(value);
  return Number.isFinite(timestamp) ? localTime.format(timestamp) : value;
}

export function MessageMetadata({ author, createdAt, previousAt, relation }: {
  author: string; createdAt: string; previousAt?: string; relation?: string;
}) {
  const { styles } = useContext(ThemeContext);
  const time = displayTime(createdAt);
  const timestamp = timestampOf(createdAt);
  const sameDay = previousAt && Number.isFinite(timestamp) &&
    new Date(timestamp).toDateString() === new Date(timestampOf(previousAt)).toDateString();
  const caption = sameDay ? clockTime.format(timestamp) : time;
  return <View style={styles.rowMeta} accessible accessibilityLabel={[author, relation, time].filter(Boolean).join('，')}>
    <Text style={styles.authorLabel}>{author}</Text>
    {!!relation && <Text style={styles.rowCaption}>{relation}</Text>}
    {!!caption && <Text style={styles.rowCaption}>{caption}</Text>}
  </View>;
}
