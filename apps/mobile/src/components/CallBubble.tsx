import { AudioSession } from '@livekit/react-native';
import { memberName } from '@zirzircord/client-core';
import { useRef, useState } from 'react';
import { Animated, PanResponder, Pressable, Text, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { goToTab, useNav } from '../nav';
import { C } from '../theme';
import { call, useApp, useCall, zz } from '../zz';
import { Avatar } from './ui';

const SIZE = 60;
const BTN = 44;

/**
 * In-app call bubble: while you're in a call but on another screen, a draggable bubble shows
 * whoever spoke last. Tap it for small round buttons (leave, mute, deafen, back to the call,
 * hold-to-talk); tap again to close them. (Outside the app, Android shows the system bubble.)
 */
export function CallBubble() {
  const c = useCall((c) => ({
    status: c.status,
    sessionId: c.sessionId,
    participants: c.participants,
    mic: c.micEnabled,
    deaf: c.deafened,
    ptt: c.pttMode,
    pttPressed: c.pttPressed,
    serverMuted: c.serverMuted,
    lastSpeakerId: c.lastSpeakerId,
  }));
  const activeSessionId = useApp((st) => st.activeSessionId);
  const view = useApp((st) => (c.sessionId ? st.sessions[c.sessionId] : undefined));
  const visibleTab = useNav((n) => n.visibleTab);
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [open, setOpen] = useState(false);
  const [side, setSide] = useState<'left' | 'right'>('right');
  const pos = useRef(new Animated.ValueXY({ x: width - SIZE - 12, y: height * 0.55 })).current;
  const last = useRef({ x: width - SIZE - 12, y: height * 0.55 });

  const pan = useRef(
    PanResponder.create({
      // Only take over when the finger actually moves (a plain tap opens the buttons).
      onMoveShouldSetPanResponder: (_e, g) => Math.abs(g.dx) + Math.abs(g.dy) > 6,
      onPanResponderGrant: () => pos.setOffset({ x: last.current.x, y: last.current.y }),
      onPanResponderMove: (_e, g) => pos.setValue({ x: g.dx, y: g.dy }),
      onPanResponderRelease: (_e, g) => {
        pos.flattenOffset();
        const x = last.current.x + g.dx;
        const y = Math.min(Math.max(last.current.y + g.dy, insets.top + 8), height - insets.bottom - SIZE - 8);
        const toLeft = x + SIZE / 2 < width / 2;
        const target = { x: toLeft ? 12 : width - SIZE - 12, y };
        last.current = target;
        setSide(toLeft ? 'left' : 'right');
        Animated.spring(pos, { toValue: target, useNativeDriver: false, friction: 7 }).start();
      },
    }),
  ).current;

  if (c.status === 'idle' || !c.sessionId || !view) return null;
  if (activeSessionId === c.sessionId && visibleTab === 'voice') return null; // the call screen is showing

  const speaker = c.participants.find((p) => p.id === c.lastSpeakerId) ?? c.participants.find((p) => !p.isLocal) ?? c.participants[0];
  const member = speaker ? view.members[speaker.id] : undefined;
  const speaking = c.participants.some((p) => p.speaking);

  const leave = async () => {
    setOpen(false);
    await call.leave();
    await AudioSession.stopAudioSession();
  };
  const backToCall = () => {
    setOpen(false);
    zz.setActiveSession(c.sessionId);
    goToTab('voice');
  };

  const actions: { key: string; label: string; glyph: string; onPress?: () => void; danger?: boolean; off?: boolean; hold?: boolean }[] = [
    { key: 'leave', label: 'Leave call', glyph: '📵', onPress: leave, danger: true },
    { key: 'mic', label: c.mic ? 'Mute' : 'Unmute', glyph: c.mic ? '🎙️' : '🔇', onPress: () => call.toggleMic(), off: !c.mic },
    { key: 'deaf', label: c.deaf ? 'Undeafen' : 'Deafen', glyph: c.deaf ? '🙉' : '🎧', onPress: () => call.toggleDeafen(), off: c.deaf },
    { key: 'back', label: 'Back to the call', glyph: '↩︎', onPress: backToCall },
    ...(c.ptt && !c.serverMuted ? [{ key: 'ptt', label: 'Hold to talk', glyph: '🗣️', hold: true }] : []),
  ];

  return (
    <Animated.View
      {...pan.panHandlers}
      style={{ position: 'absolute', left: 0, top: 0, transform: pos.getTranslateTransform(), zIndex: 50, elevation: 12, flexDirection: side === 'right' ? 'row-reverse' : 'row', alignItems: 'center' }}
      pointerEvents="box-none"
    >
      <Pressable
        onPress={() => setOpen((o) => !o)}
        accessibilityRole="button"
        accessibilityLabel={`Call bubble: ${speaker ? memberName(view, speaker.id) : 'call'}. ${open ? 'Close buttons' : 'Show buttons'}`}
        style={{ width: SIZE, height: SIZE, borderRadius: SIZE / 2, borderWidth: 3, borderColor: speaking ? C.ok : C.elev, backgroundColor: C.elev, alignItems: 'center', justifyContent: 'center', shadowColor: '#000', shadowOpacity: 0.4, shadowRadius: 8 }}
      >
        <Avatar name={speaker ? memberName(view, speaker.id) : '?'} url={member?.user.avatarUrl} staticUrl={member?.user.avatarStaticUrl} size={SIZE - 8} />
        {!c.mic && (
          <View style={{ position: 'absolute', right: -4, bottom: -4, backgroundColor: C.danger, borderRadius: 10, paddingHorizontal: 3 }}>
            <Text style={{ fontSize: 11 }}>🔇</Text>
          </View>
        )}
      </Pressable>
      {open && (
        <View style={{ flexDirection: side === 'right' ? 'row-reverse' : 'row', gap: 8, marginHorizontal: 8 }}>
          {actions.map((a) => (
            <Pressable
              key={a.key}
              accessibilityRole="button"
              accessibilityLabel={a.label}
              onPress={a.hold ? undefined : a.onPress}
              onPressIn={a.hold ? () => call.setPttPressed(true) : undefined}
              onPressOut={a.hold ? () => call.setPttPressed(false) : undefined}
              style={({ pressed }) => ({
                width: BTN,
                height: BTN,
                borderRadius: BTN / 2,
                alignItems: 'center',
                justifyContent: 'center',
                backgroundColor: a.danger ? C.danger : a.off ? 'white' : a.hold && (pressed || c.pttPressed) ? C.ok : C.field,
                elevation: 8,
              })}
            >
              <Text style={{ fontSize: 18 }}>{a.glyph}</Text>
            </Pressable>
          ))}
        </View>
      )}
    </Animated.View>
  );
}
