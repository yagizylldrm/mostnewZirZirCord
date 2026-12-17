import { type SignInFlow, type SignInFlowView, createSignInFlow } from '@zirzircord/client-core';
import { nameProblem } from '@zirzircord/shared';
import { useEffect, useRef, useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { FlipPhone, type Method } from '../components/FlipPhone';
import { RING_MS, phoneStill, playPhone, setPhonePrefs, setRinging, usePhonePrefs, usePhoneStill } from '../phoneSounds';
import { C, P } from '../theme';
import { initClient, useApp, zz } from '../zz';

const TYPED = Platform.select({ ios: 'Courier', default: 'monospace' });

export function AuthScreen() {
  const insets = useSafeAreaInsets();
  const [method, setMethod] = useState<Method>('guest');
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [server, setServer] = useState(zz.api.baseUrl);
  const [showServer, setShowServer] = useState(false);
  // busy: request in flight or phone ringing. connected: signed in, the phone is ringing before the app opens.
  const [{ busy, connected, error }, setView] = useState<SignInFlowView>({ busy: false, connected: false, error: '' });
  const setError = (e: string) => setView((v) => ({ ...v, error: e }));
  const prefs = usePhonePrefs();
  const still = usePhoneStill(); // the Animations switch, or the system's Reduce Motion

  // The sequence itself (one attempt at a time, cancel, timers, ring) lives in client-core, shared with the web app.
  // `zz` is looked up at call time: initClient() replaces it when the user points the app at another server.
  const flowRef = useRef<SignInFlow | null>(null);
  flowRef.current ??= createSignInFlow({
    ringMs: RING_MS,
    isSignedIn: () => !!zz.state.me,
    subscribe: (l) => zz.store.subscribe(l),
    setRinging,
    still: phoneStill,
    playRing: () => playPhone('ring-cell'),
    onChange: setView,
  });
  const flow = flowRef.current;
  // Leaving the screen drops an unfinished attempt: no late timer, ring or hold on the app.
  useEffect(() => () => flow.cancel(), [flow]);
  const { adding, current } = useApp((st) => ({ adding: st.addingAccount && !!st.me, current: st.me?.displayName }));

  function check(): string | null {
    if (method !== 'login') {
      const p = nameProblem(name);
      if (p) return p;
    }
    if (method === 'guest') return null;
    if (!email.trim()) return 'Enter your email.';
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) return 'That email address looks incomplete.';
    if (!password) return 'Enter your password.';
    if (method === 'register' && password.length < 8) return 'Use at least 8 characters for the password.';
    return null;
  }

  const submit = async () => {
    if (flow.active) return;
    const problem = check();
    if (problem) return setError(problem);
    // Adding an account stays on the current server: replacing the client while Back may be pressed would strand the user on another one.
    const switchServer = !adding && server.replace(/\/$/, '') !== zz.api.baseUrl;
    await flow.submit(async (signal) => {
      if (switchServer) await initClient(server.trim());
      if (signal.aborted) return false; // Back was pressed while the server was being switched
      if (method === 'guest') return zz.guest(name.trim());
      if (method === 'login') return zz.login(email.trim(), password);
      return zz.register(name.trim(), email.trim(), password);
    });
  };

  const nameField = {
    key: 'name',
    label: 'Name',
    props: { value: name, onChangeText: setName, maxLength: 32, autoCapitalize: 'none' as const, autoCorrect: false, textContentType: 'nickname' as const },
  };
  const emailField = {
    key: 'email',
    label: 'Email',
    props: {
      value: email,
      onChangeText: setEmail,
      autoCapitalize: 'none' as const,
      autoCorrect: false,
      keyboardType: 'email-address' as const,
      textContentType: 'emailAddress' as const,
      autoComplete: 'email' as const,
    },
  };
  const passField = {
    key: 'pass',
    label: 'Pass',
    props: {
      value: password,
      onChangeText: setPassword,
      secureTextEntry: true,
      accessibilityLabel: 'Password',
      textContentType: method === 'register' ? ('newPassword' as const) : ('password' as const),
      returnKeyType: 'go' as const,
      onSubmitEditing: submit,
    },
  };
  const fields = method === 'guest' ? [nameField] : method === 'login' ? [emailField, passField] : [nameField, emailField, passField];
  const message =
    method === 'guest'
      ? 'Temporary ID on this device. Name: 6+ characters, no spaces.'
      : method === 'register'
        ? 'Name: 6+ characters, no spaces. Email stays private.'
        : 'Press OK to sign in.';

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: C.side }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView
        contentContainerStyle={{ flexGrow: 1, alignItems: 'center', justifyContent: 'center', padding: 20, paddingTop: insets.top + 20, paddingBottom: insets.bottom + 20 }}
        keyboardShouldPersistTaps="handled"
      >
        <View style={{ alignSelf: 'flex-end', flexDirection: 'row', gap: 6, marginBottom: 12 }} accessibilityRole="toolbar" accessibilityLabel="Login screen effects">
          {(
            [
              ['sound', 'Sound'],
              ['motion', 'Animations'],
            ] as const
          ).map(([key, label]) => {
            const on = prefs[key];
            return (
              <Pressable
                key={key}
                onPress={() => setPhonePrefs({ [key]: !on })}
                accessibilityRole="switch"
                accessibilityState={{ checked: on }}
                style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 6, paddingHorizontal: 8, opacity: on ? 0.9 : 0.6 }}
              >
                <View style={{ width: 26, height: 14, borderRadius: 7, backgroundColor: on ? P.bakelite : 'rgba(255,255,255,0.18)', padding: 2, alignItems: on ? 'flex-end' : 'flex-start' }}>
                  <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: P.cream }} />
                </View>
                <Text style={{ color: P.cream, fontFamily: TYPED, fontSize: 13 }}>{label}</Text>
              </Pressable>
            );
          })}
        </View>
        {adding && (
          <Pressable
            // Back drops a sign-in that is still in flight, then returns to the current account. Too late once the new account is being activated.
            onPress={() => {
              if (zz.cancelAddAccount()) flow.cancel();
              else zz.notify('Switching accounts: one moment.');
            }}
            style={{ alignSelf: 'flex-start', marginBottom: 12 }}
            accessibilityRole="button"
          >
            <Text style={{ color: P.cream, fontFamily: TYPED, fontSize: 15 }}>‹ Back to {current}</Text>
          </Pressable>
        )}
        <FlipPhone
          method={method}
          open={open}
          busy={busy}
          connected={connected}
          still={still}
          error={error}
          message={message}
          fields={fields}
          onPick={(m) => {
            if (!open) playPhone('flip-open');
            setMethod(m);
            setError('');
            setOpen(true);
          }}
          onOk={submit}
          onEnd={() => {
            playPhone('flip-close');
            setOpen(false);
            setError('');
          }}
        />
        <Text style={{ marginTop: 18, color: P.cream, opacity: 0.72, fontFamily: TYPED, fontSize: 14, textAlign: 'center' }}>
          {open ? 'End closes the phone.' : 'Press a key to open the phone.'}
        </Text>
        {adding ? (
          <Text style={{ marginTop: 14, padding: 6, color: P.cream, opacity: 0.55, fontFamily: TYPED, fontSize: 12, textAlign: 'center' }}>Server: {zz.api.baseUrl}</Text>
        ) : (
          <Pressable onPress={() => setShowServer((v) => !v)} accessibilityRole="button" style={{ marginTop: 14, padding: 6 }}>
            <Text style={{ color: P.cream, opacity: 0.55, fontFamily: TYPED, fontSize: 12, textAlign: 'center' }}>
              Server: {zz.api.baseUrl} {showServer ? '▲' : '▼'}
            </Text>
          </Pressable>
        )}
        {showServer && !adding && (
          <TextInput
            style={{
              alignSelf: 'stretch',
              maxWidth: 320,
              width: '100%',
              marginTop: 6,
              backgroundColor: 'rgba(0,0,0,0.25)',
              color: P.cream,
              borderRadius: 8,
              paddingHorizontal: 12,
              paddingVertical: 10,
              fontFamily: TYPED,
              fontSize: 14,
            }}
            value={server}
            onChangeText={setServer}
            autoCapitalize="none"
            autoCorrect={false}
            placeholder="https://your-server"
            placeholderTextColor={C.faint}
            accessibilityLabel="Server address"
          />
        )}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
