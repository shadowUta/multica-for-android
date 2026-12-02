import { useContext, useMemo } from 'react';
import { ThemeContext } from './controls';
import { ReadingBody } from './ReadingBody';

export function ChatMessageBody({ item, label, source }: { item: string; label: string; source: string }) {
  const theme = useContext(ThemeContext);
  const reading = useMemo(() => {
    const styles = theme.styles;
    return {
      ...theme,
      styles: {
        ...styles,
        prose: { ...styles.prose, fontSize: 15, lineHeight: 24 },
        readingH1: { ...styles.readingH1, fontSize: 20, lineHeight: 28 },
        readingH2: { ...styles.readingH2, fontSize: 18, lineHeight: 26 },
        readingH3: { ...styles.readingH3, fontSize: 16, lineHeight: 24 },
        readingStack: { ...styles.readingStack, gap: 9 },
      },
    };
  }, [theme]);
  return <ThemeContext.Provider value={reading}><ReadingBody item={item} label={label} source={source} /></ThemeContext.Provider>;
}
