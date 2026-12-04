import { Image } from 'expo-image';
import { AudioSession, VideoView } from '@livekit/react-native';
import { type CallParticipant, type LocalMessage, isChannelMuted, isSessionMuted, listedMembers, memberName, mentionsToText, sessionUnread, mediaLabel, myActor, actorOf, memberColor } from '@zirzircord/client-core';
import { NOTIFY_LEVELS, NOTIFY_LEVEL_INFO, type NotifyLevel, QUICK_REACTIONS, can, canCreateChannel, canModerate, formatPlainText, formatSessionCode, isJumboEmoji, nameProblem, splitMentions, canDeleteMessage, type MessageDTO } from '@zirzircord/shared';
import * as Clipboard from 'expo-clipboard';
import { type ComponentRef, useEffect, useMemo, useState, useRef } from 'react';
import { AppState as RNAppState } from 'react-native';
import { Alert, FlatList, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, Text, TextInput, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AttachmentView } from '../components/Attachments';
import { Composer } from '../components/Composer';
import { FormattedText } from '../components/FormattedText';
import { VoiceStatusIcons } from '../components/VoiceStatus';
import { Avatar, Banner, BotBadge, Btn, RoleBadge, RoundBtn, Sheet, showActions, type SheetAction } from '../components/ui';
import { C, s } from '../theme';
import { call, useApp, useCall, zz } from '../zz';
import { NotificationSheet } from './NotificationSheet';
import { SessionSettingsSheet } from './SessionSettingsSheet';
import { nav, useNav } from '../nav';
import { MemberRolesRow } from './RolesSection';

type Tab = 'chat' | 'voice' | 'members';

export function SessionScreen({ sessionId }: { sessionId: string }) {
  const insets = useSafeAreaInsets();
  const view = useApp((st) => st.sessions[sessionId]);
  const [tab, setTab] = useState<Tab>(() => nav.getState().wantTab ?? 'chat');
  // Tell the call bubble which tab is showing; follow requests from the bubble / notifications.
  useEffect(() => {
    nav.setState({ visibleTab: tab, wantTab: null });
    return () => nav.setState({ visibleTab: null });
  }, [tab]);
  const wantTab = useNav((n) => n.wantTab);
  useEffect(() => {
    if (wantTab) setTab(wantTab);
  }, [wantTab]);
  const [settings, setSettings] = useState(false);
  const [notifs, setNotifs] = useState(false);
  const chatUnread = useApp((st) => {
    if (isSessionMuted(st, sessionId)) return 0;
    return (st.sessions[sessionId]?.channels ?? []).reduce((n, c) => n + (isChannelMuted(st, sessionId, c.id) ? 0 : (st.unread[c.id]?.mentions ?? 0)), 0);
  });
  const [menu, setMenu] = useState(false);
  const inCall = useCall((c) => c.sessionId === sessionId && c.status !== 'idle');
  if (!view) return null;
  const hostName = view.presence.hostId ? memberName(view, view.presence.hostId) : '—';

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: C.main }} behavior="padding">
      <View style={{ paddingTop: insets.top, backgroundColor: C.side }}>
        <View style={[s.row, { paddingHorizontal: 12, paddingVertical: 8, gap: 10 }]}>
          <Pressable onPress={() => zz.setActiveSession(null)} hitSlop={12}>
            <Text style={{ color: C.fg, fontSize: 30, lineHeight: 32 }}>‹</Text>
          </Pressable>
          <Pressable style={s.flex} onPress={() => setMenu(true)}>
            <Text style={s.h2} numberOfLines={1}>
              {view.session.name} ▾
            </Text>
            <Text style={s.muted} numberOfLines={1}>
              👑 Host: {hostName} · {view.presence.present.length} here
            </Text>
          </Pressable>
          <Pressable
            onPress={async () => {
              await Clipboard.setStringAsync(formatSessionCode(view.session.code));
              zz.notify('Invite code copied', 'success');
            }}
            style={{ backgroundColor: C.rail, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 6 }}
          >
            <Text style={[s.label, { fontSize: 9 }]}>CODE</Text>
            <Text style={{ color: C.fg, fontFamily: 'Menlo', fontWeight: '700' }}>{formatSessionCode(view.session.code)}</Text>
          </Pressable>
        </View>
        <View style={{ flexDirection: 'row' }}>
          {(['chat', 'voice', 'members'] as Tab[]).map((t) => (
            <Pressable key={t} onPress={() => setTab(t)} style={{ flex: 1, paddingVertical: 10, borderBottomWidth: 2, borderColor: tab === t ? C.brand : 'transparent' }}>
              <Text style={{ textAlign: 'center', color: tab === t ? C.fg : C.muted, fontWeight: '600' }}>
                {t === 'chat' ? `# Chat${chatUnread && tab !== 'chat' ? ` (${chatUnread})` : ''}` : t === 'voice' ? `🔊 Voice${inCall ? ' ●' : ''}` : `👥 ${view.presence.present.length}`}
              </Text>
            </Pressable>
          ))}
        </View>
      </View>
      <View style={{ flex: 1, paddingBottom: tab === 'chat' ? insets.bottom + 6 : 0 }}>
        {tab === 'chat' && <ChatTab sessionId={sessionId} />}
        {tab === 'voice' && <VoiceTab sessionId={sessionId} />}
        {tab === 'members' && <MembersTab sessionId={sessionId} />}
      </View>

      <Sheet visible={menu} title={view.session.name} onClose={() => setMenu(false)}>
        {can(myActor(view, zz.state.me?.id), 'session.editSettings') && <Btn variant="secondary" title="⚙️ Session settings" onPress={() => (setMenu(false), setSettings(true))} />}
        <Btn variant="secondary" title="🔔 Notification settings" onPress={() => (setMenu(false), setNotifs(true))} />
        <NicknameEditor sessionId={sessionId} />
        <Btn
          variant="danger"
          title="Leave session"
          onPress={() => {
            setMenu(false);
            zz.leaveSession(sessionId);
          }}
        />
      </Sheet>
      <SessionSettingsSheet sessionId={sessionId} visible={settings} onClose={() => setSettings(false)} />
      <NotificationSheet sessionId={sessionId} visible={notifs} onClose={() => setNotifs(false)} />
    </KeyboardAvoidingView>
  );
}

function NicknameEditor({ sessionId }: { sessionId: string }) {
  const { nick, me } = useApp((st) => ({ nick: st.sessions[sessionId]?.members[st.me!.id]?.nickname ?? '', me: st.me! }));
  const [value, setValue] = useState(nick);
  return (
    <View style={{ gap: 6 }}>
      <Text style={s.label}>Nickname in this session (6+ characters, no spaces)</Text>
      <View style={[s.row, { gap: 8 }]}>
        <TextInput style={[s.input, s.flex]} value={value} onChangeText={setValue} placeholder={me.displayName} placeholderTextColor={C.faint} maxLength={32} />
        <Btn
          title="Save"
          onPress={() => {
            const next = value.trim();
            // Clearing is always fine; a new nickname follows the naming rules (an older one can stay).
            const problem = next && next !== nick ? nameProblem(next) : null;
            if (problem) return zz.notify(problem, 'error');
            void zz.attempt(() => zz.api.setNickname(sessionId, next || null)).then((r) => r !== undefined && zz.notify('Saved', 'success'));
          }}
        />
      </View>
    </View>
  );
}

// ------------------------------------------------------------------- chat

function ChatTab({ sessionId }: { sessionId: string }) {
  const { view, active, unread, mutedKey, sessionMuted } = useApp((st) => ({
    view: st.sessions[sessionId],
    active: st.activeChannel[sessionId],
    unread: st.unread,
    mutedKey: (st.sessions[sessionId]?.channels ?? []).filter((c) => isChannelMuted(st, sessionId, c.id)).map((c) => c.id).join(','),
    sessionMuted: isSessionMuted(st, sessionId),
  }));
  const textChannels = view?.channels.filter((c) => c.type === 'TEXT') ?? [];
  const channel = textChannels.find((c) => c.id === active) ?? textChannels[0];
  const [newChannel, setNewChannel] = useState(false);
  // The message being replied to; belongs to one channel, so switching channels drops it.
  const [replyTo, setReplyTo] = useState<MessageDTO | null>(null);
  useEffect(() => setReplyTo(null), [channel?.id]);

  return (
    <View style={s.flex}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }} contentContainerStyle={{ padding: 8, gap: 6 }}>
        {textChannels.map((c) => (
          <Pressable
            key={c.id}
            onPress={() => zz.setActiveChannel(sessionId, c.id)}
            onLongPress={() => channelNotifyMenu(sessionId, c.id, c.name, mutedKey.split(',').includes(c.id))}
            style={[s.row, { gap: 6, backgroundColor: c.id === channel?.id ? C.field : C.side, borderRadius: 16, paddingHorizontal: 12, paddingVertical: 6, opacity: mutedKey.split(',').includes(c.id) ? 0.5 : 1 }]}
          >
            <Text style={{ color: c.id === channel?.id || (unread[c.id]?.count && !sessionMuted) ? C.fg : C.muted, fontWeight: '600' }}>
              # {c.name}
              {mutedKey.split(',').includes(c.id) ? ' 🔕' : ''}
            </Text>
            {c.id !== channel?.id && !!unread[c.id]?.mentions && !sessionMuted && !mutedKey.split(',').includes(c.id) && (
              <View style={{ backgroundColor: C.danger, borderRadius: 9, paddingHorizontal: 6, minWidth: 18, alignItems: 'center' }}>
                <Text style={{ color: 'white', fontSize: 11, fontWeight: '800' }}>{unread[c.id].mentions}</Text>
              </View>
            )}
          </Pressable>
        ))}
        {view && canCreateChannel(myActor(view, zz.state.me?.id), 'TEXT', view.session) && (
          <Pressable onPress={() => setNewChannel(true)} style={{ backgroundColor: C.side, borderRadius: 16, paddingHorizontal: 12, paddingVertical: 6 }}>
            <Text style={{ color: C.ok, fontWeight: '700' }}>＋</Text>
          </Pressable>
        )}
      </ScrollView>
      {channel ? <Messages key={channel.id} sessionId={sessionId} channelId={channel.id} onReply={setReplyTo} /> : <Text style={[s.muted, { padding: 20 }]}>No text channels.</Text>}
      {channel && (
        <TimeoutGate sessionId={sessionId}>
          <Composer sessionId={sessionId} channelId={channel.id} channelName={channel.name} replyTo={replyTo} onClearReply={() => setReplyTo(null)} />
        </TimeoutGate>
      )}
      <NewChannelSheet sessionId={sessionId} type="TEXT" visible={newChannel} onClose={() => setNewChannel(false)} />
    </View>
  );
}

/** Long-press a channel: its own notification level (or the session default), or mute it. */
function channelNotifyMenu(sessionId: string, channelId: string, name: string, muted: boolean) {
  const st = zz.state;
  const current = st.channelNotify[sessionId]?.[channelId] ?? null;
  const sessionLevel = st.notify[sessionId]?.level ?? 'ALL';
  const mark = (lvl: NotifyLevel | null) => (current === lvl ? ' ✓' : '');
  showActions(`#${name} notifications`, [
    { text: `Session default (${NOTIFY_LEVEL_INFO[sessionLevel].title})${mark(null)}`, onPress: () => void zz.attempt(() => zz.setChannelNotify(sessionId, channelId, null)) },
    ...NOTIFY_LEVELS.map((lvl) => ({ text: `${NOTIFY_LEVEL_INFO[lvl].title}${mark(lvl)}`, onPress: () => void zz.attempt(() => zz.setChannelNotify(sessionId, channelId, lvl)) })),
    {
      text: muted ? 'Unmute channel' : 'Mute channel',
      onPress: () =>
        void zz.attempt(() => zz.setChannelMute(sessionId, channelId, muted ? 'unmute' : null)).then(() => zz.notify(muted ? `#${name} unmuted` : `#${name} muted`, 'success')),
    },
  ]);
}

function Messages({ sessionId, channelId, onReply }: { sessionId: string; channelId: string; onReply: (m: MessageDTO) => void }) {
  const { cm, view, meId, typing } = useApp((st) => ({ cm: st.messages[channelId], view: st.sessions[sessionId], meId: st.me!.id, typing: st.typing[channelId] }));
  useEffect(() => {
    zz.loadMessages(channelId).catch((e) => zz.notify(e.message, 'error'));
  }, [channelId]);
  // Tell the client what's on screen (unread counts / notifications).
  useEffect(() => {
    zz.setViewing(channelId, RNAppState.currentState === 'active');
    const sub = RNAppState.addEventListener('change', (st) => zz.setViewing(channelId, st === 'active'));
    return () => {
      sub.remove();
      zz.setViewing(null, false);
    };
  }, [channelId]);
  const data = useMemo(() => [...(cm?.items ?? [])].reverse(), [cm?.items]);
  const typers = Object.entries(typing ?? {})
    .filter(([u, exp]) => exp > Date.now() && u !== meId)
    .map(([u]) => memberName(view, u));

  const [actions, setActions] = useState<MessageDTO | null>(null);
  const listRef = useRef<ComponentRef<typeof FlatList<LocalMessage>>>(null);
  const timedOut = isTimedOut(view?.members[meId]?.timeoutUntil);
  const onLongPress = (m: MessageDTO) => setActions(m);

  return (
    <View style={s.flex}>
      <FlatList
        ref={listRef}
        inverted
        data={data}
        onScrollToIndexFailed={() => {}}
        keyExtractor={(m) => m.id}
        onEndReached={() => zz.loadOlder(channelId).catch(() => {})}
        onEndReachedThreshold={0.4}
        contentContainerStyle={{ paddingVertical: 8 }}
        renderItem={({ item: m, index }) => {
          const prev = data[index + 1];
          const grouped = prev && prev.authorId === m.authorId && new Date(m.createdAt).getTime() - new Date(prev.createdAt).getTime() < 5 * 60_000;
          const member = m.authorId ? view?.members[m.authorId] : undefined;
          const color = !m.authorId ? C.muted : (memberColor(view, m.authorId) ?? (member?.role === 'OWNER' ? C.owner : member?.role === 'MOD' ? C.mod : C.fg));
          return (
            <Pressable
              onLongPress={() => !m.pending && onLongPress(m)}
              style={[
                m.pending && !m.failed && { opacity: 0.6 },
                { flexDirection: 'row', paddingHorizontal: 12, paddingTop: grouped ? 2 : 10, gap: 10 },
                (m.mentions.includes(meId) || m.mentionsEveryone) && { backgroundColor: C.brand + '14', borderLeftWidth: 2, borderLeftColor: C.brand },
              ]}
            >
              <View style={{ width: 38 }}>{!grouped && <Avatar name={memberName(view, m.authorId)} url={member?.user.avatarUrl} staticUrl={member?.user.avatarStaticUrl} size={38} />}</View>
              <View style={[s.flex, { gap: 4 }]}>
                {!grouped && (
                  <View style={[s.row, { gap: 8 }]}>
                    <Text style={{ color, fontWeight: '700' }}>{memberName(view, m.authorId)}</Text>
                    {member?.user.isBot && <BotBadge />}
                    <Text style={{ color: C.faint, fontSize: 11 }}>{new Date(m.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</Text>
                  </View>
                )}
                {!!m.replyToId && (
                  <ReplyQuote
                    original={data.find((x) => x.id === m.replyToId)}
                    view={view}
                    onPress={() => {
                      const index = data.findIndex((x) => x.id === m.replyToId);
                      if (index >= 0) listRef.current?.scrollToIndex({ index, animated: true, viewPosition: 0.5 });
                    }}
                  />
                )}
                {m.content ? (
                  isJumboEmoji(m.content) ? (
                    <Text style={{ fontSize: 44, lineHeight: 54 }}>{m.content}</Text>
                  ) : (
                    <FormattedText text={m.content} view={view} trailing={m.editedAt ? <Text style={{ color: C.faint, fontSize: 10 }}> (edited)</Text> : undefined} />
                  )
                ) : null}
                {m.gif && (
                  <Image
                    source={{ uri: m.gif.url }}
                    accessibilityLabel={m.gif.title || 'GIF'}
                    style={{ width: Math.min(260, m.gif.width), aspectRatio: m.gif.width / m.gif.height, borderRadius: 8, backgroundColor: C.side }}
                    contentFit="cover"
                  />
                )}
                {m.attachments.map((a) => (
                  <AttachmentView key={a.id} a={a} />
                ))}
                {m.localFiles?.map((f, i) => (
                  <Text key={i} style={s.muted}>
                    {f.kind === 'VOICE_MESSAGE' ? '🎙️ Voice message' : `📎 ${f.filename}`}
                  </Text>
                ))}
                {!!m.reactions?.length && <ReactionChips m={m} meId={meId} disabled={timedOut} />}
                {m.pending && !m.failed && <Text style={{ color: C.faint, fontSize: 11 }}>Sending…</Text>}
                {m.failed && (
                  <View style={[s.row, { gap: 12 }]}>
                    <Text style={{ color: C.danger, fontSize: 12 }}>Couldn’t send.</Text>
                    <Pressable onPress={() => zz.retrySend(m.channelId, m.nonce!)} hitSlop={8}>
                      <Text style={{ color: C.danger, fontWeight: '700', fontSize: 12 }}>Retry</Text>
                    </Pressable>
                    <Pressable onPress={() => zz.discardFailed(m.channelId, m.nonce!)} hitSlop={8}>
                      <Text style={{ color: C.muted, fontSize: 12 }}>Delete</Text>
                    </Pressable>
                  </View>
                )}
              </View>
            </Pressable>
          );
        }}
        ListFooterComponent={cm?.loaded && !cm.hasMore ? <Text style={[s.muted, { textAlign: 'center', padding: 16 }]}>This is the start of the channel.</Text> : undefined}
      />
      <Text style={[s.muted, { paddingHorizontal: 14, height: 18, fontSize: 12 }]}>{typers.length ? `${typers.slice(0, 3).join(', ')} ${typers.length > 1 ? 'are' : 'is'} typing…` : ''}</Text>
      <Sheet visible={!!actions} title="Message" onClose={() => setActions(null)}>
        {actions && (
          <>
            {!timedOut && (
              <View style={[s.row, { justifyContent: 'space-between' }]}>
                {QUICK_REACTIONS.map((e) => (
                  <Pressable
                    key={e}
                    accessibilityLabel={`React with ${e}`}
                    onPress={() => (setActions(null), zz.toggleReaction(actions.channelId, actions.id, e))}
                    style={({ pressed }) => ({ padding: 8, borderRadius: 12, backgroundColor: pressed ? C.field : C.side })}
                  >
                    <Text style={{ fontSize: 26 }}>{e}</Text>
                  </Pressable>
                ))}
              </View>
            )}
            {!timedOut && <Btn variant="secondary" title="Reply" onPress={() => (setActions(null), onReply(actions))} />}
            {!!actions.content && <Btn variant="secondary" title="Copy text" onPress={async () => (setActions(null), await Clipboard.setStringAsync(actions.content), zz.notify('Copied', 'success'))} />}
            {canDeleteMessage(myActor(view, meId), meId, actions.authorId, actions.authorId && view?.members[actions.authorId] ? actorOf(view, actions.authorId) : null) && (
              <Btn
                variant="danger"
                title="Delete message"
                onPress={() => {
                  const m = actions;
                  setActions(null);
                  zz.attempt(() => zz.api.deleteMessage(m.id));
                }}
              />
            )}
          </>
        )}
      </Sheet>
    </View>
  );
}


/** The "↩ Name  text" line above a reply; tapping it jumps to the original when it is loaded. */
function ReplyQuote({ original, view, onPress }: { original?: MessageDTO; view: Parameters<typeof memberName>[0]; onPress: () => void }) {
  const preview = original ? formatPlainText(mentionsToText(original.content, view)).replace(/\s+/g, ' ') || mediaLabel(original) : 'Original message not loaded';
  return (
    <Pressable onPress={onPress} disabled={!original} style={[s.row, { gap: 6, borderLeftWidth: 2, borderLeftColor: C.line, paddingLeft: 8 }]}>
      <Text style={{ color: C.muted, fontSize: 12, flexShrink: 1 }} numberOfLines={1}>
        <Text style={{ fontWeight: '700' }}>{'↳ '}{original ? memberName(view, original.authorId) : 'Unknown'}</Text>
        {'  '}
        {preview}
      </Text>
    </Pressable>
  );
}

const isTimedOut = (until: string | null | undefined) => !!until && new Date(until).getTime() > Date.now();

function ReactionChips({ m, meId, disabled }: { m: LocalMessage; meId: string; disabled: boolean }) {
  return (
    <View style={[s.row, { flexWrap: 'wrap', gap: 6 }]}>
      {m.reactions.map((r) => {
        const mine = r.userIds.includes(meId);
        return (
          <Pressable
            key={r.emoji}
            disabled={disabled}
            accessibilityLabel={`${r.emoji} ${r.userIds.length}${mine ? ', including you' : ''}`}
            onPress={() => zz.toggleReaction(m.channelId, m.id, r.emoji)}
            style={[s.row, { gap: 4, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 10, borderWidth: 1, borderColor: mine ? C.brand : 'transparent', backgroundColor: mine ? C.brand + '33' : C.side }]}
          >
            <Text style={{ fontSize: 15 }}>{r.emoji}</Text>
            <Text style={{ color: mine ? C.fg : C.muted, fontWeight: '700', fontSize: 12 }}>{r.userIds.length}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** While I'm timed out, the composer becomes a countdown (reading still works). */
function TimeoutGate({ sessionId, children }: { sessionId: string; children: React.ReactNode }) {
  const until = useApp((st) => st.sessions[sessionId]?.members[st.me!.id]?.timeoutUntil ?? null);
  const end = until ? new Date(until).getTime() : 0;
  const [, tick] = useState(0);
  useEffect(() => {
    if (end <= Date.now()) return;
    const t = setInterval(() => tick((n) => n + 1), 1000); // re-render every second
    return () => clearInterval(t);
  }, [end]);
  const now = Date.now();
  if (end <= now) return <>{children}</>;
  const left = Math.ceil((end - now) / 1000);
  const mm = Math.floor(left / 60);
  const clock = mm >= 60 ? `${Math.floor(mm / 60)}h ${mm % 60}m` : `${mm}:${String(left % 60).padStart(2, '0')}`;
  return (
    <View style={{ margin: 10, padding: 12, borderRadius: 10, backgroundColor: C.warn + '26', flexDirection: 'row', gap: 10, alignItems: 'center' }}>
      <Text style={{ color: C.warn, flex: 1 }}>⏱ You are timed out and can’t send messages or react.</Text>
      <Text style={{ color: C.warn, fontWeight: '800', fontVariant: ['tabular-nums'] }}>{clock}</Text>
    </View>
  );
}

function NewChannelSheet({ sessionId, type, visible, onClose }: { sessionId: string; type: 'TEXT' | 'VOICE'; visible: boolean; onClose: () => void }) {
  const [name, setName] = useState('');
  return (
    <Sheet visible={visible} title={`New ${type === 'TEXT' ? 'text' : 'voice'} channel`} onClose={onClose}>
      <TextInput style={s.input} value={name} onChangeText={setName} placeholder={type === 'TEXT' ? 'new-channel' : 'Hangout'} placeholderTextColor={C.faint} maxLength={32} autoFocus />
      <Btn
        title="Create"
        disabled={!name.trim()}
        onPress={async () => {
          const c = await zz.attempt(() => zz.api.createChannel(sessionId, { name: name.trim(), type }));
          if (c) {
            if (type === 'TEXT') zz.setActiveChannel(sessionId, c.id);
            setName('');
            onClose();
          }
        }}
      />
    </Sheet>
  );
}

// ------------------------------------------------------------------ voice

function VoiceTab({ sessionId }: { sessionId: string }) {
  const view = useApp((st) => st.sessions[sessionId]);
  const c = useCall((c) => ({ status: c.status, sessionId: c.sessionId, channelId: c.channelId, mic: c.micEnabled, deaf: c.deafened }));
  const [newChannel, setNewChannel] = useState(false);
  if (!view) return null;
  const inThis = c.sessionId === sessionId && c.status !== 'idle';

  const join = async (channelId: string) => {
    await AudioSession.startAudioSession();
    await call.join(sessionId, channelId);
    if (call.state.status === 'idle') await AudioSession.stopAudioSession();
  };

  return (
    <View style={s.flex}>
      {inThis ? (
        <CallStage sessionId={sessionId} />
      ) : (
        <ScrollView contentContainerStyle={{ padding: 12, gap: 10 }}>
          {view.channels
            .filter((ch) => ch.type === 'VOICE')
            .map((ch) => {
              const occ = view.voice[ch.id] ?? [];
              return (
                <View key={ch.id} style={[s.card, { gap: 8 }]}>
                  <View style={[s.row, { gap: 8 }]}>
                    <Text style={[s.text, s.flex, { fontWeight: '600' }]}>🔊 {ch.name}</Text>
                    <Btn title={c.channelId === ch.id ? 'Connected' : 'Join'} onPress={() => join(ch.id)} style={{ paddingVertical: 7 }} />
                  </View>
                  {occ.length > 0 && (
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                      {occ.map((uid) => (
                        <Pressable
                          key={uid}
                          disabled={uid === zz.state.me?.id}
                          onPress={() => participantMenu(sessionId, uid, ch.id)}
                          accessibilityLabel={`${memberName(view, uid)}: volume and options`}
                          style={[s.row, { gap: 6 }]}
                        >
                          <Avatar name={memberName(view, uid)} url={view.members[uid]?.user.avatarUrl} staticUrl={view.members[uid]?.user.avatarStaticUrl} size={22} />
                          <Text style={s.muted}>{memberName(view, uid)}</Text>
                          <VoiceStatusIcons
                            muted={uid === zz.state.me?.id && c.channelId === ch.id ? !c.mic : view.voiceFlags?.[ch.id]?.[uid]?.muted}
                            deafened={uid === zz.state.me?.id && c.channelId === ch.id ? c.deaf : view.voiceFlags?.[ch.id]?.[uid]?.deafened}
                            serverMuted={view.members[uid]?.serverMuted}
                          />
                          {(view.screens?.[ch.id] ?? []).includes(uid) && <LiveBadge />}
                        </Pressable>
                      ))}
                    </View>
                  )}
                </View>
              );
            })}
          {canCreateChannel(myActor(view, zz.state.me?.id), 'VOICE', view.session) && <Btn variant="secondary" title="＋ New voice channel" onPress={() => setNewChannel(true)} />}
        </ScrollView>
      )}
      <NewChannelSheet sessionId={sessionId} type="VOICE" visible={newChannel} onClose={() => setNewChannel(false)} />
    </View>
  );
}

function CallStage({ sessionId }: { sessionId: string }) {
  const insets = useSafeAreaInsets();
  const view = useApp((st) => st.sessions[sessionId]);
  const c = useCall((c) => ({ participants: c.participants, mic: c.micEnabled, deaf: c.deafened, cam: c.cameraEnabled, screen: c.screenSharing, v: c.trackVersion, status: c.status, ptt: c.pttMode, channelId: c.channelId, micError: c.micError, serverMuted: c.serverMuted }));
  const sharer = c.participants.find((p) => p.screenSharing && !p.isLocal) ?? c.participants.find((p) => p.screenSharing);
  const channel = view?.channels.find((ch) => ch.id === c.channelId);
  const [mini, setMini] = useState(false);
  // Fullscreen viewer: swipe between every camera and screen share.
  const streams = [
    ...c.participants.filter((p) => p.screenSharing).map((p) => ({ key: `screen:${p.id}`, id: p.id, source: 'screen' as const })),
    ...c.participants.filter((p) => p.cameraOn).map((p) => ({ key: `camera:${p.id}`, id: p.id, source: 'camera' as const })),
  ];
  const [viewer, setViewer] = useState<string | null>(null);

  const leave = async () => {
    await call.leave();
    await AudioSession.stopAudioSession();
  };

  return (
    <View style={[s.flex, { backgroundColor: C.rail }]}>
      <Text style={[s.muted, { padding: 10 }]}>
        🔊 {channel?.name} · {c.status === 'connected' ? `${c.participants.length} connected` : c.status}
      </Text>
      {c.serverMuted && (
        <View style={{ marginHorizontal: 8, marginBottom: 8, padding: 10, borderRadius: 10, backgroundColor: C.danger + '26' }}>
          <Text style={{ color: C.danger }}>🔇 A moderator muted you in this session. You can still listen.</Text>
        </View>
      )}
      {c.micError && (
        <Pressable onPress={() => call.toggleMic()} style={{ marginHorizontal: 8, marginBottom: 8, padding: 10, borderRadius: 10, backgroundColor: C.warn + '26' }}>
          <Text style={{ color: C.warn }}>{c.micError} You can still hear everyone. Tap to retry.</Text>
        </Pressable>
      )}
      {sharer && !mini && (
        <View style={{ aspectRatio: 16 / 9, backgroundColor: 'black', marginHorizontal: 8, borderRadius: 10, overflow: 'hidden' }}>
          <VideoView key={`${sharer.id}-${c.v}`} videoTrack={call.getVideoTrack(sharer.id, 'screen')} objectFit="contain" style={{ flex: 1 }} />
          <Text style={{ position: 'absolute', left: 8, bottom: 6, color: 'white', backgroundColor: '#0009', paddingHorizontal: 6, borderRadius: 4 }}>
            {sharer.isLocal ? 'Your screen' : `${memberName(view, sharer.id)}'s screen`}
            {sharer.screenAudioMuted ? ' · 🔇' : ''}
          </Text>
          <View style={{ position: 'absolute', top: 6, right: 6, flexDirection: 'row', gap: 6 }}>
            <ScreenSoundBtn p={sharer} />
            <StageBtn label="Fullscreen" glyph="⛶" onPress={() => setViewer(`screen:${sharer.id}`)} />
            <StageBtn label="Minimize" glyph="↘︎" onPress={() => setMini(true)} />
          </View>
        </View>
      )}
      <ScrollView contentContainerStyle={{ flexDirection: 'row', flexWrap: 'wrap', padding: 8, gap: 8 }}>
        {c.participants.map((p) => {
          const member = view?.members[p.id];
          const camTrack = p.cameraOn ? call.getVideoTrack(p.id, 'camera') : undefined;
          return (
            <Pressable
              key={p.id}
              onPress={() => p.cameraOn && setViewer(`camera:${p.id}`)}
              onLongPress={() => !p.isLocal && participantMenu(sessionId, p.id, c.channelId!)}
              style={{ width: '48%', aspectRatio: 1.2, backgroundColor: C.side, borderRadius: 12, overflow: 'hidden', alignItems: 'center', justifyContent: 'center', borderWidth: 2, borderColor: p.speaking ? C.ok : 'transparent' }}
            >
              {camTrack ? (
                <VideoView key={`${p.id}-cam-${c.v}`} videoTrack={camTrack} objectFit="cover" mirror={p.isLocal} style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }} />
              ) : (
                <Avatar name={memberName(view, p.id)} url={member?.user.avatarUrl} staticUrl={member?.user.avatarStaticUrl} size={56} speaking={p.speaking} />
              )}
              <View style={{ position: 'absolute', left: 6, bottom: 6, flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: '#0009', paddingHorizontal: 6, borderRadius: 4 }}>
                <VoiceStatusIcons
                  muted={p.micMuted}
                  deafened={p.isLocal ? c.deaf : !!view?.voiceFlags?.[c.channelId ?? '']?.[p.id]?.deafened}
                  serverMuted={p.serverMuted}
                />
                <Text style={{ color: 'white', fontSize: 12 }}>{memberName(view, p.id)}</Text>
              </View>
            </Pressable>
          );
        })}
      </ScrollView>
      {sharer && mini && (
        <Pressable
          accessibilityLabel="Expand screen share"
          onPress={() => setMini(false)}
          style={{ position: 'absolute', right: 10, top: 44, width: 168, aspectRatio: 16 / 9, backgroundColor: 'black', borderRadius: 10, overflow: 'hidden', zIndex: 10, elevation: 8, borderWidth: 1, borderColor: '#fff3' }}
        >
          <VideoView key={`${sharer.id}-mini-${c.v}`} videoTrack={call.getVideoTrack(sharer.id, 'screen')} objectFit="contain" style={{ flex: 1 }} />
          <View style={{ position: 'absolute', top: 4, right: 4 }}>
            <ScreenSoundBtn p={sharer} small />
          </View>
        </Pressable>
      )}
      {c.ptt && !c.serverMuted && (
        <Pressable
          onPressIn={() => call.setPttPressed(true)}
          onPressOut={() => call.setPttPressed(false)}
          style={({ pressed }) => ({ marginHorizontal: 16, marginBottom: 8, borderRadius: 14, paddingVertical: 16, backgroundColor: pressed ? C.ok : C.field, alignItems: 'center' })}
        >
          <Text style={{ color: 'white', fontWeight: '700' }}>Hold to talk</Text>
        </Pressable>
      )}
      {viewer && <StreamViewer sessionId={sessionId} streams={streams} start={viewer} version={c.v} onClose={() => setViewer(null)} />}
      <View style={[s.row, { justifyContent: 'center', gap: 12, paddingTop: 8, paddingBottom: insets.bottom + 10 }]}>
        <RoundBtn label="Mute" icon={<Text style={{ fontSize: 20 }}>{c.mic ? '🎙️' : '🔇'}</Text>} off={!c.mic} onPress={() => call.toggleMic()} />
        <RoundBtn label="Deafen" icon={<Text style={{ fontSize: 20 }}>{c.deaf ? '🙉' : '🎧'}</Text>} off={c.deaf} onPress={() => call.toggleDeafen()} />
        <RoundBtn label="Camera" icon={<Text style={{ fontSize: 20 }}>📷</Text>} active={c.cam} onPress={() => call.toggleCamera()} />
        <RoundBtn label="Share screen" icon={<Text style={{ fontSize: 20 }}>🖥️</Text>} active={c.screen} onPress={() => call.toggleScreenShare()} />
        {Platform.OS === 'ios' && <RoundBtn label="Audio output" icon={<Text style={{ fontSize: 20 }}>🔈</Text>} onPress={() => AudioSession.showAudioRoutePicker()} />}
        <RoundBtn label="Leave" icon={<Text style={{ fontSize: 20 }}>📵</Text>} danger onPress={leave} />
      </View>
    </View>
  );
}

function StageBtn({ label, glyph, onPress, small }: { label: string; glyph: string; onPress: () => void; small?: boolean }) {
  return (
    <Pressable accessibilityLabel={label} onPress={onPress} hitSlop={8} style={{ backgroundColor: '#0009', borderRadius: 6, paddingHorizontal: small ? 5 : 8, paddingVertical: small ? 2 : 4 }}>
      <Text style={{ color: 'white', fontSize: small ? 12 : 15 }}>{glyph}</Text>
    </Pressable>
  );
}

/** Mute / unmute a screen share's sound for me only. */
function ScreenSoundBtn({ p, small }: { p: CallParticipant; small?: boolean }) {
  if (p.isLocal || !p.screenHasAudio) return null;
  return (
    <StageBtn
      small={small}
      label={p.screenAudioMuted ? 'Unmute stream sound' : 'Mute stream sound'}
      glyph={p.screenAudioMuted ? '🔇' : '🔊'}
      onPress={() => call.setScreenAudioMuted(p.id, !p.screenAudioMuted)}
    />
  );
}

/** Volume (saved, also before joining their call) and moderation for someone in a voice channel. */
function participantMenu(sessionId: string, userId: string, channelId: string) {
  const view = zz.state.sessions[sessionId];
  const target = view?.members[userId];
  const volume = call.getUserVolume(userId);
  const pct = (v: number) => `${Math.round(v * 100)}%${Math.abs(volume - v) < 0.01 ? ' ✓' : ''}`;
  const buttons: SheetAction[] = [
    { text: volume > 0 ? 'Mute for me' : 'Unmute for me', onPress: () => call.setUserVolume(userId, volume > 0 ? 0 : 1) },
    { text: `Volume ${pct(0.5)}`, onPress: () => call.setUserVolume(userId, 0.5) },
    { text: `Volume ${pct(1)}`, onPress: () => call.setUserVolume(userId, 1) },
    { text: `Volume ${pct(2)}`, onPress: () => call.setUserVolume(userId, 2) },
  ];
  if (view && canModerate(myActor(view, zz.state.me?.id), actorOf(view, userId)) && can(myActor(view, zz.state.me?.id), 'voice.serverMute')) {
    const muted = !!target?.serverMuted;
    buttons.push({ text: muted ? 'Remove server mute' : 'Server mute (in this session)', onPress: () => zz.attempt(() => zz.api.serverMute(sessionId, userId, !muted)) });
    buttons.push({ text: 'Disconnect from channel', destructive: true, onPress: () => zz.attempt(() => zz.api.channelKick(channelId, userId)) });
  }
  showActions(memberName(view, userId), buttons);
}

function LiveBadge() {
  return (
    <View style={{ backgroundColor: C.danger, borderRadius: 4, paddingHorizontal: 4 }}>
      <Text style={{ color: 'white', fontSize: 10, fontWeight: '800' }}>🖥 LIVE</Text>
    </View>
  );
}

/** Fullscreen streams: swipe left/right between every camera and screen share. */
function StreamViewer({
  sessionId,
  streams,
  start,
  version,
  onClose,
}: {
  sessionId: string;
  streams: { key: string; id: string; source: 'screen' | 'camera' }[];
  start: string;
  version: number;
  onClose: () => void;
}) {
  const view = useApp((st) => st.sessions[sessionId]);
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const startIndex = Math.max(0, streams.findIndex((st) => st.key === start));
  const [index, setIndex] = useState(startIndex);
  useEffect(() => {
    if (!streams.length) onClose(); // everything stopped
  }, [streams.length, onClose]);
  if (!streams.length) return null;
  return (
    <Modal visible animationType="fade" onRequestClose={onClose} supportedOrientations={['portrait', 'landscape']}>
      <View style={{ flex: 1, backgroundColor: 'black' }}>
        <FlatList
          data={streams}
          keyExtractor={(st) => st.key}
          horizontal
          pagingEnabled
          showsHorizontalScrollIndicator={false}
          initialScrollIndex={startIndex}
          getItemLayout={(_, i) => ({ length: width, offset: width * i, index: i })}
          onMomentumScrollEnd={(e) => setIndex(Math.round(e.nativeEvent.contentOffset.x / width))}
          renderItem={({ item: st }) => (
            <View style={{ width, height }}>
              <VideoView key={`${st.key}-${version}`} videoTrack={call.getVideoTrack(st.id, st.source)} objectFit="contain" style={{ flex: 1 }} />
              <Text style={{ position: 'absolute', left: 12, bottom: insets.bottom + 40, color: 'white', backgroundColor: '#0009', paddingHorizontal: 8, paddingVertical: 2, borderRadius: 6 }}>
                {st.source === 'screen' ? '🖥 ' : '📷 '}
                {memberName(view, st.id)}
              </Text>
            </View>
          )}
        />
        <Pressable onPress={onClose} accessibilityLabel="Close" hitSlop={12} style={{ position: 'absolute', top: insets.top + 10, right: 14, backgroundColor: '#0009', borderRadius: 18, width: 36, height: 36, alignItems: 'center', justifyContent: 'center' }}>
          <Text style={{ color: 'white', fontSize: 18 }}>✕</Text>
        </Pressable>
        {streams.length > 1 && (
          <View style={{ position: 'absolute', bottom: insets.bottom + 14, alignSelf: 'center', flexDirection: 'row', gap: 6 }}>
            {streams.map((st, i) => (
              <View key={st.key} style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: i === index ? 'white' : '#fff6' }} />
            ))}
          </View>
        )}
      </View>
    </Modal>
  );
}

// ---------------------------------------------------------------- members

function MembersTab({ sessionId }: { sessionId: string }) {
  const { view, meId } = useApp((st) => ({ view: st.sessions[sessionId], meId: st.me!.id }));
  const [selected, setSelected] = useState<string | null>(null);
  if (!view) return null;
  const order = new Map(view.presence.present.map((p, i) => [p.userId, i]));
  const online = listedMembers(view).filter((m) => order.has(m.user.id)).sort((a, b) => order.get(a.user.id)! - order.get(b.user.id)!);
  const away = listedMembers(view).filter((m) => !order.has(m.user.id));
  const row = (m: (typeof online)[number], present: boolean) => (
    <Pressable key={m.user.id} onPress={() => setSelected(m.user.id)} style={[s.row, { gap: 10, paddingVertical: 8, opacity: present ? 1 : 0.45 }]}>
      <Avatar name={memberName(view, m.user.id)} url={m.user.avatarUrl} staticUrl={m.user.avatarStaticUrl} size={36} status={present ? m.user.status : null} />
      <Text style={[s.text, s.flex, { color: memberColor(view, m.user.id) ?? (m.role === 'OWNER' ? C.owner : m.role === 'MOD' ? C.mod : C.fg) }]} numberOfLines={1}>
        {memberName(view, m.user.id)} {view.presence.hostId === m.user.id ? '👑' : ''}
        {isTimedOut(m.timeoutUntil) ? ' ⏱' : ''}
      </Text>
      {m.user.isBot && <BotBadge />}
      <RoleBadge role={m.role} />
    </Pressable>
  );
  const sel = selected ? view.members[selected] : undefined;
  const mayMod = sel && sel.user.id !== meId && canModerate(myActor(view, zz.state.me?.id), actorOf(view, sel.user.id));
  const act = (fn: () => Promise<unknown>, msg: string) => async () => {
    setSelected(null);
    if ((await zz.attempt(fn)) !== undefined) zz.notify(msg, 'success');
  };

  return (
    <ScrollView contentContainerStyle={{ padding: 14 }}>
      <Text style={s.label}>Here now — {online.length}</Text>
      {online.map((m) => row(m, true))}
      {away.length > 0 && <Text style={[s.label, { marginTop: 14 }]}>Away — {away.length}</Text>}
      {away.map((m) => row(m, false))}
      <Sheet visible={!!sel} title={sel ? memberName(view, sel.user.id) : ''} onClose={() => setSelected(null)}>
        {sel && (
          <>
            <Banner user={sel.user} height={90} />
            <View style={[s.row, { gap: 12, marginTop: -30, paddingHorizontal: 10 }]}>
              <Avatar name={sel.user.displayName} url={sel.user.avatarUrl} staticUrl={sel.user.avatarStaticUrl} size={68} status={sel.user.status} animate />
            </View>
            <View style={[s.row, { gap: 8 }]}>
              <Text style={s.h1}>{sel.nickname || sel.user.displayName}</Text>
              <RoleBadge role={sel.role} />
            </View>
            <Pressable onPress={async () => (await Clipboard.setStringAsync(sel.user.publicId), zz.notify('ID copied', 'success'))}>
              <Text style={[s.muted, { fontFamily: 'Menlo' }]}>{sel.user.publicId} ⧉</Text>
            </Pressable>
            {sel.user.bio ? <Text style={[s.card, s.text]}>{sel.user.bio}</Text> : null}
            <MemberRolesRow view={view} userId={sel.user.id} canAssign={can(myActor(view, meId), 'session.manageRoles')} />
            {view.myRole === 'OWNER' && sel.user.id !== meId && sel.role !== 'OWNER' && (
              <Btn
                variant="secondary"
                title={sel.role === 'MOD' ? 'Remove moderator' : 'Make moderator'}
                onPress={sel.role === 'MOD' ? act(() => zz.api.removeMod(sessionId, sel.user.id), 'Moderator removed') : act(() => zz.api.addMod(sessionId, sel.user.publicId), 'Moderator added')}
              />
            )}
            {view.myRole === 'OWNER' && sel.user.id !== meId && (
              <Btn variant="secondary" title="Transfer ownership" onPress={act(() => zz.api.transferOwnership(sessionId, sel.user.publicId), 'Ownership transferred')} />
            )}
            {mayMod && can(myActor(view, zz.state.me?.id), 'voice.serverMute') && (
              <Btn
                variant="secondary"
                title={sel.serverMuted ? 'Remove server mute' : 'Server mute (can’t talk in voice)'}
                onPress={act(() => zz.api.serverMute(sessionId, sel.user.id, !sel.serverMuted), sel.serverMuted ? 'Server mute removed' : 'Server muted')}
              />
            )}
            {mayMod &&
              can(myActor(view, zz.state.me?.id), 'session.timeout') &&
              (isTimedOut(sel.timeoutUntil) ? (
                <Btn
                  variant="secondary"
                  title={`Remove timeout (until ${new Date(sel.timeoutUntil!).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })})`}
                  onPress={act(() => zz.api.timeoutMember(sessionId, sel.user.id, null), 'Timeout removed')}
                />
              ) : (
                <Btn
                  variant="secondary"
                  title="Time out…"
                  onPress={() =>
                    showActions(
                      'Time out',
                      (
                        [
                          ['10 minutes', 10],
                          ['1 hour', 60],
                          ['1 day', 1440],
                          ['1 week', 10080],
                        ] as const
                      ).map(([label, minutes]) => ({ text: label, onPress: act(() => zz.api.timeoutMember(sessionId, sel.user.id, minutes), `Timed out for ${label}`) })),
                      `${memberName(view, sel.user.id)} can read but not write or react.`,
                    )
                  }
                />
              ))}
            {mayMod && <Btn variant="danger" title="Kick from session" onPress={act(() => zz.api.kick(sessionId, sel.user.id), 'Kicked')} />}
            {mayMod && <Btn variant="danger" title="Ban from session" onPress={act(() => zz.api.ban(sessionId, { userId: sel.user.id }), 'Banned')} />}
          </>
        )}
      </Sheet>
    </ScrollView>
  );
}
