import {
  useCallback,
  useContext,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type Ref,
} from 'react';
import { Keyboard, View } from 'react-native';
import { Button, EmptyState, ReadStatus, Text, ThemeContext } from './controls';
import { IssueDetailScroll, ReadingRow } from './IssueDetailScroll';
import { MemberChatAttachment } from './MemberChatAttachment';
import { MemberChatComposer } from './MemberChatComposer';
import { memberRoomTitle } from './MemberChatPeople';
import type { MemberChatContext, MemberChatHeader, MemberChatNavigation } from './MemberChatScreen';
import { MemberRoomMembers } from './MemberRoomMembers';
import { listRoomMessages, readMemberRoom } from './memberChat';
import { MessageMetadata } from './MessageMetadata';
import { ChatMessageBody } from './ChatMessageBody';
import ArrowDown from 'lucide-react-native/icons/arrow-down';
import Users from 'lucide-react-native/icons/users';
import { useMemberChatRead } from './useMemberChatRead';

export function MemberChatHistory({
  ref,
  scope,
  roomId,
  invalidation,
  fontScale,
  onOpen,
  onHeader,
}: {
  ref?: Ref<MemberChatNavigation>;
  scope: MemberChatContext;
  roomId: string;
  invalidation: number;
  fontScale: number;
  onOpen: (id: string) => void;
  onHeader?: (header?: MemberChatHeader) => void;
}) {
  const { styles } = useContext(ThemeContext);
  const [members, setMembers] = useState(false),
    [pages, setPages] = useState<string[]>([]);
  const [nearEnd, setNearEnd] = useState(true);
  const [showKeyboard, setShowKeyboard] = useState(false),
    [overlap, setOverlap] = useState(0);
  const scroll = useRef<IssueDetailScroll>(null),
    frame = useRef<View>(null),
    people = useRef<MemberChatNavigation>(null);
  const cursor = pages.at(-1);
  const read = useCallback(async () => {
    const room = await readMemberRoom(scope, roomId);
    const page = await listRoomMessages(scope, roomId, cursor);
    return { room, ...page };
  }, [scope, roomId, cursor]);
  const snapshot = useMemberChatRead(read, 15_000, invalidation);
  const { data, error, refresh, revoke } = snapshot;
  const content = snapshot.retained;
  const room = data?.room,
    title = room && memberRoomTitle(room, scope.userId);
  const status = room?.kind === 'group' ? '群聊 · ' + room.members.length + ' 人' : room ? '成员私信' : undefined;
  const denied = useCallback(() => {
    revoke('forbidden');
    setMembers(false);
    void refresh();
  }, [revoke, refresh]);
  useLayoutEffect(() => {
    onHeader?.({ id: roomId, title, status, refresh: () => void refresh() });
    return () => onHeader?.();
  }, [onHeader, roomId, title, status, refresh]);
  useImperativeHandle(
    ref,
    () => ({
      back() {
        if (members) {
          if (!people.current?.back()) setMembers(false);
          return true;
        }
        return false;
      },
    }),
    [members],
  );
  const fitKeyboard = useCallback(() => {
    const keyboard = Keyboard.metrics();
    const bottom = frame.current?.getBoundingClientRect?.().bottom;
    setShowKeyboard(!!keyboard);
    setOverlap(keyboard && bottom ? Math.max(0, bottom - keyboard.screenY) : 0);
  }, []);
  useEffect(() => {
    const shown = Keyboard.addListener('keyboardDidShow', fitKeyboard),
      hidden = Keyboard.addListener('keyboardDidHide', fitKeyboard);
    return () => {
      shown.remove();
      hidden.remove();
    };
  }, [fitKeyboard]);
  function latest() {
    if (cursor) setPages([]);
    else {
      scroll.current?.scrollToEnd();
      void refresh();
    }
    setNearEnd(true);
  }
  const managing = members && !!room;
  return (
    <>
      {(!data || error) && <ReadStatus {...snapshot} label="聊天记录" onRefresh={() => void refresh()} />}
      {managing && (
        <MemberRoomMembers
          ref={people}
          scope={scope}
          room={room}
          invalidation={invalidation}
          refresh={refresh}
          back={() => setMembers(false)}
          left={() => onOpen('')}
          denied={denied}
          writable={!error}
        />
      )}
      <View
        style={[styles.workspaceFrame, { paddingBottom: overlap }, (managing || !data) && { display: 'none' }]}
        importantForAccessibility={managing || !data ? 'no-hide-descendants' : 'auto'}
        accessibilityElementsHidden={managing || !data}
        ref={frame}
        onLayout={fitKeyboard}
        collapsable={false}
      >
        {!onHeader && title && (
          <Text accessibilityRole="header" style={styles.workspaceTitle}>
            {title}
          </Text>
        )}
        {data && !onHeader && <ReadStatus {...snapshot} label="聊天记录" onRefresh={() => void refresh()} />}
        {room && !showKeyboard && (
          <View style={[styles.actions, { paddingHorizontal: 16 }]}>
            <Button
              secondary
              icon={Users}
              title={room.kind === 'group' ? '查看群成员' : '查看会话成员'}
              disabled={!!error}
              onPress={() => setMembers(true)}
            />
          </View>
        )}
        {content ? (
          <IssueDetailScroll
            key={cursor ?? 'latest'}
            ref={scroll}
            issueId={roomId}
            runId=""
            fontScale={fontScale}
            startAtEnd
            lastMessageId={cursor ? undefined : content.messages.at(-1)?.id}
            onNearEndChange={setNearEnd}
            style={styles.workspaceFrame}
            contentContainerStyle={[styles.paneContent, styles.chatThread]}
          >
            {content.nextCursor && !pages.includes(content.nextCursor) && (
              <Button
                secondary
                title="更早的消息"
                disabled={!!error || snapshot.loading}
                onPress={() => setPages([...pages, content.nextCursor!])}
              />
            )}
            {!content.messages.length && <EmptyState>{cursor ? '这页没有消息。' : '暂无消息。'}</EmptyState>}
            {content.messages.map((message, index) => {
              const own = message.senderId === scope.userId;
              const author = own
                ? '你'
                : content.room.members.find((p) => p.id === message.senderId)?.name || '已离开的成员';
              return (
                <ReadingRow
                  id={message.id}
                  key={message.id}
                  style={[styles.chatEntry, own && styles.chatOwnEntry]}
                >
                  <MessageMetadata author={author} createdAt={message.createdAt} previousAt={content.messages[index - 1]?.createdAt} />
                  {!!message.content && (
                    <ChatMessageBody
                      item={'member-chat:' + roomId + ':' + message.id}
                      label="成员消息"
                      source={message.content}
                    />
                  )}
                  {message.attachments.map((file) => (
                    <MemberChatAttachment
                      key={file.id}
                      scope={scope}
                      roomId={roomId}
                      messageId={message.id}
                      file={file}
                      fontScale={fontScale}
                      disabled={!!error}
                      onAccessLost={denied}
                    />
                  ))}
                </ReadingRow>
              );
            })}
            {!!cursor && <Button secondary title="较新的消息" onPress={() => setPages(pages.slice(0, -1))} />}
          </IssueDetailScroll>
        ) : (
          <View style={styles.workspaceFrame} />
        )}
        {room && !showKeyboard && (cursor || !nearEnd) && (
          <View style={{ alignSelf: 'center' }}>
            <Button secondary icon={ArrowDown} title="回到最新消息" onPress={latest} />
          </View>
        )}
        {content && (
          <MemberChatComposer
            scope={scope}
            roomId={roomId}
            canSend={!!data && !error && !managing}
            afterSent={latest}
            denied={denied}
          />
        )}
      </View>
    </>
  );
}
