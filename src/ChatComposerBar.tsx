import Paperclip from 'lucide-react-native/icons/paperclip';
import Plus from 'lucide-react-native/icons/plus';
import Send from 'lucide-react-native/icons/send';
import Mic from 'lucide-react-native/icons/mic';
import X from 'lucide-react-native/icons/x';
import { useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { AccessibilityInfo, BackHandler, Keyboard, View } from 'react-native';
import { ActionPressable, Button, IconButton, Text, ThemeContext, UiIcon } from './controls';
import {dictate} from './dictation';
import { restoreScreenReaderFocus } from './sidebarFocus';

async function focusForReader(getControl: () => View | null) {
  if (await AccessibilityInfo.isScreenReaderEnabled().catch(() => false)) {
    const control = getControl();
    if (control) restoreScreenReaderFocus(control);
  }
}

export function ChatComposerBar({
  canAttach, disabled, attachmentLabel, choose, sendLabel, sendDisabled, busy, onSend, onToolsLayout, onDictation, children,
}: {
  canAttach: boolean;
  disabled: boolean;
  attachmentLabel: string;
  choose: () => Promise<void>;
  sendLabel: string;
  sendDisabled: boolean;
  busy: boolean;
  onSend: () => void;
  onToolsLayout?: () => void;
  onDictation?: (spoken:string)=>boolean;
  children: (closeTools: () => void) => ReactNode;
}) {
  const { colors, styles } = useContext(ThemeContext);
  const [open, setOpen] = useState(false);
  const toggle = useRef<View>(null);
  const attachment = useRef<View>(null);
  const hasTools=canAttach||!!onDictation;
  const expanded = open && hasTools && !disabled;
  const [speechNotice,setSpeechNotice]=useState('');
  const latest=useRef(onDictation);
  const listening=useRef(false);
  useLayoutEffect(()=>{
    latest.current=disabled?undefined:onDictation;
    return ()=>{latest.current=undefined;};
  },[disabled,onDictation]);

  async function listen(){
    if(listening.current||disabled||!onDictation)return;
    listening.current=true;setSpeechNotice('');setOpen(false);
    try{
      const spoken=await dictate();
      if(spoken&&latest.current&&!latest.current(spoken))setSpeechNotice('听写内容超过本条消息的字数上限，请分段听写。');
    }catch{
      if(latest.current)setSpeechNotice('无法打开系统语音服务。仍可使用键盘输入。');
    }finally{listening.current=false;}
  }

  useEffect(() => {
    if (!hasTools || disabled) setOpen(false);
  }, [hasTools, disabled]);

  useEffect(() => {
    if (!expanded) return;
    void focusForReader(() => attachment.current);
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      setOpen(false);
      toggle.current?.focus();
      void focusForReader(() => toggle.current);
      return true;
    });
    return () => back.remove();
  }, [expanded]);

  return <View style={{ gap: 4 }}>
    <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 5 }}>
      {children(() => setOpen(false))}
      {hasTools && <IconButton ref={toggle} icon={expanded ? X : Plus}
        label={expanded ? '收起聊天工具' : '展开聊天工具'} expanded={expanded} disabled={disabled}
        onPress={() => {
          if (!expanded) Keyboard.dismiss();
          setOpen(!expanded);
        }} />}
      <ActionPressable accessibilityRole="button" accessibilityLabel={sendLabel}
        accessibilityState={{ disabled: sendDisabled, busy }} disabled={sendDisabled} onPress={onSend}
        style={({ pressed }) => [styles.button, { width: 48, paddingHorizontal: 0, borderRadius: 12 },
          pressed && styles.pressed, sendDisabled && styles.disabled]}>
        <UiIcon icon={Send} color={colors.onPrimary} />
      </ActionPressable>
    </View>
    {expanded && <View style={styles.actions} onLayout={onToolsLayout}>
      {canAttach&&<Button ref={attachment} icon={Paperclip} secondary title="附件" accessibilityLabel={attachmentLabel}
        onPress={async () => {
          setOpen(false);
          await choose();
          void focusForReader(() => toggle.current);
        }} />}
      {onDictation&&<Button ref={canAttach?undefined:attachment} icon={Mic} secondary title="系统听写" onPress={()=>void listen()}/>}
    </View>}
    {!!speechNotice&&<Text accessibilityRole="alert" style={styles.rowCaption}>{speechNotice}</Text>}
  </View>;
}
