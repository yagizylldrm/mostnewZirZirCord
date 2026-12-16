import { type ComponentRef, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Animated,
  Easing,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  type TextInputProps,
  View,
} from 'react-native';
import { P } from '../theme';

export type Method = 'guest' | 'login' | 'register';
export const methodName: Record<Method, string> = { guest: 'Guest', login: 'Login', register: 'Register' };

const W = 264;
const H = 300;
const PIXEL = Platform.select({ ios: 'Menlo', default: 'monospace' });

const KEYS: Array<[string, string]> = [
  ['1', ''],
  ['2', 'abc'],
  ['3', 'def'],
  ['4', 'ghi'],
  ['5', 'jkl'],
  ['6', 'mno'],
  ['7', 'pqrs'],
  ['8', 'tuv'],
  ['9', 'wxyz'],
  ['*', ''],
  ['0', '+'],
  ['#', ''],
];

type Field = { key: string; label: string; props: TextInputProps };

type Props = {
  method: Method;
  open: boolean;
  busy: boolean;
  /** Signed in: the phone rings before the app opens. */
  connected: boolean;
  /** No motion: the Animations switch is off, or the system's Reduce Motion is on. Open, close and ring without moving. */
  still: boolean;
  error: string;
  message: string;
  fields: Field[];
  onPick: (m: Method) => void;
  onOk: () => void;
  onEnd: () => void;
};

function useClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 15_000);
    return () => clearInterval(t);
  }, []);
  return now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

/** An early-2000s flip phone: three keys on the lid open it, and the form lives on its inner screen. */
export function FlipPhone({ method, open, busy, connected, still, error, message, fields, onPick, onOk, onEnd }: Props) {
  const v = useRef(new Animated.Value(open ? 1 : 0)).current;
  // Height runs on the JS driver (layout), the flip itself on the native one.
  const h = useRef(new Animated.Value(open ? H * 2 : H)).current;
  const [focused, setFocused] = useState<string | null>(null);
  const firstInput = useRef<ComponentRef<typeof TextInput>>(null);
  const clock = useClock();
  const shake = useRef(new Animated.Value(0)).current;

  // Ringing: the whole phone buzzes side to side.
  useEffect(() => {
    if (!connected || still) return;
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(shake, { toValue: 1, duration: 50, useNativeDriver: true }),
        Animated.timing(shake, { toValue: -1, duration: 100, useNativeDriver: true }),
        Animated.timing(shake, { toValue: 0, duration: 50, useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [connected, shake, still]);

  useEffect(() => {
    const timing = { duration: still ? 0 : 620, easing: Easing.bezier(0.3, 0.8, 0.25, 1) };
    const height = Animated.timing(h, { ...timing, toValue: open ? H * 2 : H, useNativeDriver: false });
    const flip = Animated.timing(v, { ...timing, toValue: open ? 1 : 0, useNativeDriver: true });
    height.start();
    flip.start(({ finished }) => {
      if (finished && open) firstInput.current?.focus();
    });
    return () => {
      height.stop();
      flip.stop();
    };
  }, [open, v, h, still]);

  // The lid turns about the hinge in two halves: the outside face folds away,
  // then the screen face swings up into place.
  const outerStyle = {
    opacity: v.interpolate({ inputRange: [0, 0.5, 0.501, 1], outputRange: [1, 1, 0, 0] }),
    transform: [{ perspective: 1200 }, { rotateX: v.interpolate({ inputRange: [0, 0.5, 1], outputRange: ['0deg', '90deg', '90deg'] }) }],
  };
  const innerStyle = {
    opacity: v.interpolate({ inputRange: [0, 0.5, 0.501, 1], outputRange: [0, 0, 1, 1] }),
    transform: [{ perspective: 1200 }, { rotateX: v.interpolate({ inputRange: [0, 0.5, 1], outputRange: ['-90deg', '-90deg', '0deg'] }) }],
  };
  return (
    <Animated.View style={{ width: W, height: h }}>
      <Animated.View
        style={{
          flex: 1,
          transform: [{ rotate: shake.interpolate({ inputRange: [-1, 1], outputRange: ['-2.5deg', '2.5deg'] }) }],
        }}
      >
        {/* keypad half */}
        {/* Hidden faces are taken out of the accessibility tree on both platforms: accessibilityElementsHidden is iOS-only, importantForAccessibility is Android's. */}
        <View
          style={[st.shell, st.base]}
          pointerEvents={open ? 'auto' : 'none'}
          accessibilityElementsHidden={!open}
          importantForAccessibility={open ? 'auto' : 'no-hide-descendants'}
        >
          <View style={st.hinge} />
          <View style={st.nav}>
            <Pressable
              onPress={onOk}
              disabled={busy}
              accessibilityRole="button"
              accessibilityLabel={method === 'guest' ? 'Continue as guest' : method === 'login' ? 'Sign in' : 'Create account'}
              style={({ pressed }) => [st.pill, { backgroundColor: P.ok }, pressed && st.pressed, busy && { opacity: 0.6 }]}
            >
              {busy ? <ActivityIndicator color="#fff" /> : <Text style={st.pillText}>OK</Text>}
            </Pressable>
            <View style={st.dpad}>
              <View style={st.dpadDot} />
            </View>
            <Pressable
              onPress={onEnd}
              accessibilityRole="button"
              accessibilityLabel="Close phone"
              style={({ pressed }) => [st.pill, { backgroundColor: P.end }, pressed && st.pressed]}
            >
              <Text style={st.pillText}>End</Text>
            </Pressable>
          </View>
          <View style={st.keys} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
            {KEYS.map(([n, l]) => (
              <View key={n} style={st.key}>
                <Text style={st.keyNum}>{n}</Text>
                {l ? <Text style={st.keyLetters}>{l}</Text> : null}
              </View>
            ))}
          </View>
          <View style={st.mic} />
        </View>

        {/* lid, outside face (closed) */}
        <Animated.View
          style={[st.shell, st.lidClosed, { transformOrigin: 'top' }, outerStyle]}
          pointerEvents={open ? 'none' : 'auto'}
          accessibilityElementsHidden={open}
          importantForAccessibility={open ? 'no-hide-descendants' : 'auto'}
        >
          <View style={st.speaker} />
          <View style={st.miniLcd}>
            <Text style={[st.lcdText, { fontSize: 24 }]}>{clock}</Text>
            <Text style={[st.lcdText, { fontSize: 13 }]}>ZirZirCord</Text>
          </View>
          <View style={st.sideKeys}>
            {(['register', 'login', 'guest'] as Method[]).map((k) => (
              <Pressable
                key={k}
                onPress={() => onPick(k)}
                accessibilityRole="button"
                style={({ pressed }) => [st.sideKey, pressed && st.pressed]}
              >
                <Text style={st.sideKeyText}>{methodName[k]}</Text>
              </Pressable>
            ))}
          </View>
        </Animated.View>

        {/* lid, screen face (open) */}
        <Animated.View
          style={[st.shell, st.lidOpen, { transformOrigin: 'bottom' }, innerStyle]}
          pointerEvents={open ? 'auto' : 'none'}
          accessibilityElementsHidden={!open}
          importantForAccessibility={open ? 'auto' : 'no-hide-descendants'}
        >
          <View style={st.speaker} />
          <View style={st.lcd}>
            <View style={st.status}>
              <Text style={st.statusText}>▂▄▆</Text>
              <Text style={st.statusText}>{clock}</Text>
              <Text style={st.statusText}>▮▮▮</Text>
            </View>
            <Text style={st.title}>{connected ? 'Connected' : busy ? 'Calling…' : methodName[method]}</Text>
            {fields.map((f, i) => {
              const on = focused === f.key;
              return (
                <View key={f.key} style={st.field}>
                  <Text style={st.fieldLabel}>{f.label}</Text>
                  <TextInput
                    ref={i === 0 ? firstInput : undefined}
                    {...f.props}
                    accessibilityLabel={f.props.accessibilityLabel ?? f.label}
                    onFocus={() => setFocused(f.key)}
                    onBlur={() => setFocused((c) => (c === f.key ? null : c))}
                    selectionColor={on ? P.lcd : P.lcdInk}
                    style={[st.input, on && st.inputOn]}
                  />
                </View>
              );
            })}
            {error ? (
              <Text style={[st.msg, st.msgErr]} accessibilityLiveRegion="polite">
                {error}
              </Text>
            ) : (
              <Text style={st.msg}>{message}</Text>
            )}
            <View style={st.softkeys}>
              <Text style={st.statusText}>OK</Text>
              <Text style={st.statusText}>End</Text>
            </View>
          </View>
        </Animated.View>
      </Animated.View>
    </Animated.View>
  );
}

const st = StyleSheet.create({
  shell: {
    position: 'absolute',
    left: 0,
    right: 0,
    height: H,
    backgroundColor: P.bakelite,
    borderTopColor: P.bakeliteLight,
    borderBottomColor: P.bakeliteDark,
    borderTopWidth: 2,
    borderBottomWidth: 4,
  },
  base: {
    bottom: 0,
    borderTopLeftRadius: 10,
    borderTopRightRadius: 10,
    borderBottomLeftRadius: 40,
    borderBottomRightRadius: 40,
    paddingTop: 28,
    paddingHorizontal: 22,
    paddingBottom: 14,
    gap: 12,
    shadowColor: '#000',
    shadowOpacity: 0.5,
    shadowRadius: 22,
    shadowOffset: { width: 0, height: 18 },
    elevation: 14,
  },
  lidClosed: {
    bottom: 0,
    borderTopLeftRadius: 10,
    borderTopRightRadius: 10,
    borderBottomLeftRadius: 40,
    borderBottomRightRadius: 40,
    alignItems: 'center',
    paddingTop: 20,
    paddingHorizontal: 24,
    paddingBottom: 26,
    elevation: 15,
  },
  lidOpen: {
    top: 0,
    borderTopLeftRadius: 40,
    borderTopRightRadius: 40,
    borderBottomLeftRadius: 10,
    borderBottomRightRadius: 10,
    alignItems: 'center',
    paddingTop: 18,
    paddingHorizontal: 16,
    paddingBottom: 18,
    gap: 10,
    elevation: 15,
  },
  hinge: {
    position: 'absolute',
    top: -10,
    alignSelf: 'center',
    width: 140,
    height: 18,
    borderRadius: 9,
    backgroundColor: P.chrome,
    borderTopWidth: 2,
    borderTopColor: '#f6f7f9',
    borderBottomWidth: 2,
    borderBottomColor: '#868c94',
  },
  nav: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  pill: { flex: 1, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', borderBottomWidth: 3, borderBottomColor: 'rgba(0,0,0,0.25)' },
  pillText: { color: '#fff', fontSize: 15, fontWeight: '700' },
  pressed: { transform: [{ translateY: 1 }], opacity: 0.9 },
  dpad: { width: 52, height: 52, borderRadius: 26, backgroundColor: P.chrome, alignItems: 'center', justifyContent: 'center', borderBottomWidth: 3, borderBottomColor: '#868c94' },
  dpadDot: { width: 20, height: 20, borderRadius: 10, backgroundColor: '#9aa0a8' },
  keys: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', rowGap: 8 },
  key: {
    width: '31%',
    height: 32,
    borderRadius: 11,
    backgroundColor: P.cream,
    borderBottomWidth: 3,
    borderBottomColor: '#cdbb94',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
  },
  keyNum: { color: P.ink, fontSize: 17, fontWeight: '700' },
  keyLetters: { color: '#7a6a55', fontSize: 9, fontWeight: '600' },
  mic: { marginTop: 'auto', alignSelf: 'center', width: 28, height: 4, borderRadius: 2, backgroundColor: 'rgba(0,0,0,0.3)' },
  speaker: { width: 48, height: 6, borderRadius: 3, backgroundColor: 'rgba(0,0,0,0.35)' },
  miniLcd: {
    marginTop: 16,
    width: 140,
    height: 70,
    borderRadius: 12,
    borderWidth: 5,
    borderColor: '#2b2b2b',
    backgroundColor: P.lcdDim,
    alignItems: 'center',
    justifyContent: 'center',
  },
  lcdText: { color: P.lcdInk, fontFamily: PIXEL },
  sideKeys: { marginTop: 'auto', alignSelf: 'stretch', gap: 10 },
  sideKey: {
    height: 40,
    borderRadius: 20,
    backgroundColor: P.chrome,
    borderTopWidth: 1,
    borderTopColor: '#fff',
    borderBottomWidth: 3,
    borderBottomColor: '#868c94',
    alignItems: 'center',
    justifyContent: 'center',
  },
  sideKeyText: { color: P.ink, fontSize: 16, fontWeight: '600' },
  lcd: {
    flex: 1,
    alignSelf: 'stretch',
    borderRadius: 8,
    borderWidth: 7,
    borderColor: '#262626',
    backgroundColor: P.lcd,
    paddingHorizontal: 8,
    paddingVertical: 6,
    gap: 5,
  },
  status: { flexDirection: 'row', justifyContent: 'space-between' },
  statusText: { color: P.lcdInk, fontFamily: PIXEL, fontSize: 12 },
  title: { backgroundColor: P.lcdInk, color: P.lcd, fontFamily: PIXEL, fontSize: 18, fontWeight: '700', paddingHorizontal: 4, paddingVertical: 2 },
  field: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  fieldLabel: { width: 46, color: P.lcdInk, fontFamily: PIXEL, fontSize: 14 },
  input: {
    flex: 1,
    height: 26,
    paddingVertical: 0,
    paddingHorizontal: 4,
    color: P.lcdInk,
    fontFamily: PIXEL,
    fontSize: 15,
    borderBottomWidth: 2,
    borderBottomColor: P.lcdInk,
  },
  inputOn: { backgroundColor: P.lcdInk, color: P.lcd },
  msg: { color: P.lcdInk, fontFamily: PIXEL, fontSize: 12, lineHeight: 15 },
  msgErr: { borderWidth: 2, borderColor: P.lcdInk, paddingHorizontal: 4, paddingVertical: 2 },
  softkeys: { marginTop: 'auto', flexDirection: 'row', justifyContent: 'space-between', borderTopWidth: 1, borderTopColor: 'rgba(31,43,26,0.35)', paddingTop: 2 },
});
