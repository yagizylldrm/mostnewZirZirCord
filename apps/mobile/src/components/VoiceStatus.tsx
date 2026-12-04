import { Text, View } from 'react-native';
import { C } from '../theme';

/** An emoji with a diagonal line through it (React Native has no crossed mic / headphone glyphs). */
function Crossed({ glyph, color, label }: { glyph: string; color: string; label: string }) {
  return (
    <View accessible accessibilityLabel={label} style={{ width: 18, height: 18, alignItems: 'center', justifyContent: 'center' }}>
      <Text style={{ fontSize: 13, opacity: 0.85 }}>{glyph}</Text>
      <View style={{ position: 'absolute', width: 20, height: 2, borderRadius: 1, backgroundColor: color, transform: [{ rotate: '-45deg' }] }} />
    </View>
  );
}

/**
 * Discord-style status next to someone in a voice channel: crossed mic when muted, crossed
 * headphones when deafened. Grey when they did it themselves, red when a moderator muted them.
 */
export function VoiceStatusIcons({ muted, deafened, serverMuted }: { muted?: boolean; deafened?: boolean; serverMuted?: boolean }) {
  if (!muted && !deafened && !serverMuted) return null;
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 2 }}>
      {serverMuted ? <Crossed glyph="🎙️" color={C.danger} label="Muted by a moderator" /> : muted && <Crossed glyph="🎙️" color={C.muted} label="Muted" />}
      {deafened && <Crossed glyph="🎧" color={C.muted} label="Deafened" />}
    </View>
  );
}
