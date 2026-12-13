import { View } from 'react-native';
import { useRouter } from 'expo-router';
import { useOnline } from '@/ask/OnlineProvider';
import { reasonText } from '@/ask/api';
import { formatWhen } from '@/lib/format';
import { useTheme } from '@/theme/ThemeProvider';
import { AppText } from '@/ui/AppText';
import { Button } from '@/ui/Button';
import { Icon } from '@/ui/Icon';
import { Card, LinkRow, SectionTitle, StatusPill } from '@/ui/parts';
import { Screen } from '@/ui/Screen';
import { languageInfo } from '@/voice/languages';

function OnlineStatus() {
  const t = useTheme();
  const online = useOnline();
  const lang = t.profile.language;
  const langCaps = online.caps?.languages.find((l) => l.code === lang);

  if (online.status === 'not_configured') {
    return (
      <Card>
        <StatusPill ok={false} label="Not set up in this version" />
        <AppText>Scanning, reading, saving and reading aloud with the phone's voice all work without it.</AppText>
      </Card>
    );
  }
  if (online.status === 'offline') {
    return (
      <Card>
        <StatusPill ok={null} label="You are offline" />
        <AppText>Scanning and reading still work. Ask LUMA and LUMA's voices come back when you connect.</AppText>
      </Card>
    );
  }
  if (online.status === 'checking') {
    return (
      <Card>
        <StatusPill ok={null} label="Connecting to LUMA…" />
        <AppText>The first connection of the day can take up to a minute while the server wakes up.</AppText>
      </Card>
    );
  }
  if (online.status === 'unreachable') {
    return (
      <Card>
        <StatusPill ok={false} label="Can't reach LUMA" />
        <AppText>{online.error ?? 'Check your connection.'}</AppText>
        <Button icon="refresh" variant="secondary" label="Check again" onPress={online.refresh} />
      </Card>
    );
  }
  const rows: { label: string; ok: boolean; reason?: string }[] = [
    { label: `Ask LUMA in ${languageInfo(lang).nativeName}`, ok: langCaps?.answers.available === true, reason: langCaps?.answers.reason },
    { label: 'Ask LUMA to read handwriting and maths', ok: online.pageReading.available, reason: online.pageReading.reason },
    { label: 'Spoken questions', ok: langCaps?.transcription.available === true, reason: langCaps?.transcription.reason },
    { label: "LUMA's voices", ok: langCaps?.speech.available === true, reason: langCaps?.speech.reason },
  ];
  return (
    <Card>
      <StatusPill ok label={online.caps?.mode === 'preview-fixtures' ? 'Connected (test mode)' : 'Connected'} />
      {rows.map((r) => (
        <View
          key={r.label}
          accessible
          accessibilityLabel={`${r.label}: ${r.ok ? 'available' : reasonText(r.reason, r.label)}`}
          style={{ flexDirection: 'row', gap: t.space(2), alignItems: 'flex-start' }}
        >
          <View style={{ paddingTop: 2 }}>
            <Icon name={r.ok ? 'check' : 'close'} size={Math.round(t.size.body * 1.1)} color={r.ok ? t.palette.accent : t.palette.textMuted} strokeWidth={2.5} />
          </View>
          <View style={{ flex: 1, gap: 2 }}>
            <AppText weight="semibold">{r.label}</AppText>
            {!r.ok ? (
              <AppText variant="small" tone="muted">
                {reasonText(r.reason, r.label)}
              </AppText>
            ) : null}
          </View>
        </View>
      ))}
      {online.checkedAt ? (
        <AppText variant="small" tone="muted">
          Checked {formatWhen(online.checkedAt)}.
        </AppText>
      ) : null}
      <Button icon="refresh" variant="secondary" label="Check again" onPress={online.refresh} />
    </Card>
  );
}

export default function SettingsTab() {
  const t = useTheme();
  const router = useRouter();
  return (
    <Screen title="Settings" tab>
      <View style={{ gap: t.space(2) }}>
        <SectionTitle>Reading</SectionTitle>
        <LinkRow icon="eye" label="My vision profile" description="Text size, spacing, colours and reading speed" onPress={() => router.push('/profile')} />
        <LinkRow icon="globe" label="Languages and voices" description={`Answers in ${languageInfo(t.profile.language).nativeName}. What works offline.`} onPress={() => router.push('/voices')} />
      </View>
      <View style={{ gap: t.space(2) }}>
        <SectionTitle>Tools</SectionTitle>
        <LinkRow icon="sun" label="SunSafe" description="Sun protection reminders and UV forecast" onPress={() => router.push('/sunsafe')} />
      </View>
      <View style={{ gap: t.space(2) }}>
        <SectionTitle>Online features</SectionTitle>
        <OnlineStatus />
      </View>
      <View style={{ gap: t.space(2) }}>
        <SectionTitle>About</SectionTitle>
        <LinkRow icon="lock" label="Privacy and about" description="What stays on your phone and what is sent" onPress={() => router.push('/privacy')} />
      </View>
    </Screen>
  );
}
