import { nameProblem } from '@zirzircord/shared';
import { useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { FlipPhone, type Method } from '../components/FlipPhone';
import { RING_MS, getPhonePrefs, playPhone, setPhonePrefs, setRinging, usePhonePrefs } from '../phoneSounds';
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
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [connected, setConnected] = useState(false);
  const prefs = usePhonePrefs();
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
    if (busy) return;
    const problem = check();
    if (problem) return setError(problem);
    setBusy(true);
    setError('');
    // Hold the app back until the phone has rung.
    setRinging(true);
    try {
      if (server.replace(/\/$/, '') !== zz.api.baseUrl) await initClient(server.trim());
      if (method === 'guest') await zz.guest(name.trim());
      else if (method === 'login') await zz.login(email.trim(), password);
      else await zz.register(name.trim(), email.trim(), password);
    } catch (e) {
      setRinging(false);
      setBusy(false);
      setError(e instanceof Error ? e.message : String(e));
      return;
    }
    // Animations off: straight into the app, no ring.
    if (!getPhonePrefs().motion) return setRinging(false);
    setConnected(true);
    playPhone('ring-cell');
    setTimeout(() => setRinging(false), RING_MS);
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
          <Pressable onPress={() => zz.cancelAddAccount()} style={{ alignSelf: 'flex-start', marginBottom: 12 }} accessibilityRole="button">
            <Text style={{ color: P.cream, fontFamily: TYPED, fontSize: 15 }}>‹ Back to {current}</Text>
          </Pressable>
        )}
        <FlipPhone
          method={method}
          open={open}
          busy={busy}
          connected={connected}
          still={!prefs.motion}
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
        <Pressable onPress={() => setShowServer((v) => !v)} accessibilityRole="button" style={{ marginTop: 14, padding: 6 }}>
          <Text style={{ color: P.cream, opacity: 0.55, fontFamily: TYPED, fontSize: 12, textAlign: 'center' }}>
            Server: {zz.api.baseUrl} {showServer ? '▲' : '▼'}
          </Text>
        </Pressable>
        {showServer && (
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
