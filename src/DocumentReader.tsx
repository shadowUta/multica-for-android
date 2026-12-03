import { useContext, useLayoutEffect, useRef, useState } from 'react';
import { Image, ScrollView, useWindowDimensions, View } from 'react-native';
import { AuthError, type DocumentPage, type DocumentFormat, type StagedAttachment } from './auth';
import { Button, Text, ThemeContext } from './controls';

export function documentFormat(name: string, mime: string): DocumentFormat | undefined {
  const known: Record<string, DocumentFormat> = {
    'application/pdf': 'pdf',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  };
  if (known[mime]) return known[mime];
  const suffix = name.toLowerCase().split('.').pop();
  if (suffix === 'pdf' || suffix === 'docx' || suffix === 'pptx' || suffix === 'xlsx') return suffix;
}

type ReaderState =
  | { kind:'ready'; index:number; page:DocumentPage }
  | { kind:'loading'|'error'; index:number }
  | { kind:'unavailable' };

export function DocumentReader({ file, format, initial, verify, denied, open }: {
  file: StagedAttachment; format: DocumentFormat; initial?: DocumentPage; verify: () => Promise<void>;
  denied: () => void; open?: () => void;
}) {
  const { styles } = useContext(ThemeContext);
  const { width } = useWindowDimensions();
  const [reader, setReader] = useState<ReaderState>(() => initial
    ? {kind:'ready',index:0,page:initial} : {kind:'unavailable'});
  const [zoom, setZoom] = useState(false);
  const [asText, setAsText] = useState(false);
  const active = useRef(false);
  const locked = useRef(false);
  useLayoutEffect(() => { active.current = true; return () => { active.current = false; }; }, []);

  async function move(next: number) {
    if (locked.current || !file.documentPage) return;
    locked.current = true;
    setReader({kind:'loading',index:next});
    try {
      await verify();
      if (!active.current) return;
      const nextPage = await file.documentPage(format, next);
      await verify();
      if (active.current) setReader({kind:'ready',index:next,page:nextPage});
    } catch (cause) {
      if (active.current) {
        if (cause instanceof AuthError && ['missing', 'forbidden', 'signedOut', 'sessionChange'].includes(cause.kind)) denied();
        else setReader({kind:'error',index:next});
      }
    } finally { locked.current = false; }
  }

  const page = reader.kind==='ready' ? reader.page : undefined;
  const pageNumber = reader.kind==='ready' ? reader.index : 0;
  const busy = reader.kind==='loading';
  const imageWidth = Math.max(160, Math.min(width - 48, 760)) * (zoom ? 1.8 : 1);
  return <View style={styles.field}>
    {page ? <>
      <Text accessibilityLiveRegion="polite" style={styles.rowCaption}>
        {page.title ? page.title + ' · ' : ''}第 {pageNumber + 1} / {page.total} 页
      </Text>
      {page.total > 1 && <View style={styles.actions}>
        <Button secondary title="上一页" disabled={busy || !pageNumber} onPress={() => void move(pageNumber - 1)} />
        <Button secondary title="下一页" disabled={busy || pageNumber + 1 >= page.total} onPress={() => void move(pageNumber + 1)} />
      </View>}
      {page.image && <View style={styles.actions}>
        {!asText && <Button secondary title={zoom ? '还原大小' : '放大页面'} onPress={() => setZoom(!zoom)} />}
        {!!page.text && <Button secondary title={asText ? '显示页面' : '阅读本页文字'} onPress={() => setAsText(!asText)} />}
      </View>}
      {page.image && !asText ? <ScrollView horizontal>
        <Image accessibilityLabel={'PDF 第 ' + (pageNumber + 1) + ' 页'} source={{ uri: page.image }} resizeMode="contain"
          style={{ width: imageWidth, height: imageWidth / (page.ratio || 1) }} />
      </ScrollView> : <Text selectable style={styles.prose}>{page.text || '本页没有可提取的文字。'}</Text>}
    </> : reader.kind==='loading' ? <Text style={styles.body} accessibilityLiveRegion="polite">正在读取页面…</Text> :
      reader.kind==='error' ? <><Text style={styles.notice} accessibilityRole="alert">暂时无法显示这一页。</Text>
        <Button secondary title="重新读取此页" onPress={()=>void move(reader.index)} /></> :
      <Text style={styles.body}>{open ? '此文档无法在应用内预览，可使用其他应用查看。' : '此文档无法在聊天室内预览。可下载到所选位置。'}</Text>}
    {open && <Button secondary title="用其他应用打开" disabled={busy} onPress={open} />}
  </View>;
}
