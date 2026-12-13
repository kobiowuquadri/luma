import { useCallback, useState } from 'react';
import { View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useOnline } from '@/ask/OnlineProvider';
import { reasonText } from '@/ask/api';
import { listReadings, type ReadingSummary } from '@/db/readings';
import { formatWhen } from '@/lib/format';
import { useTheme } from '@/theme/ThemeProvider';
import { AppText } from '@/ui/AppText';
import { Button } from '@/ui/Button';
import { Icon } from '@/ui/Icon';
import { Banner, Card, LinkRow, SectionTitle, StatusPill } from '@/ui/parts';
import { Screen } from '@/ui/Screen';
import { languageInfo } from '@/voice/languages';

/** Whether Ask LUMA can answer right now, and why not. */
function AskStatus() {
  const t = useTheme();
  const online = useOnline();
  const L = languageInfo(t.profile.language);
  const langCaps = online.caps?.languages.find((l) => l.code === t.profile.language);

  switch (online.status) {
    case 'not_configured':
      return <Banner tone="info" title="Ask LUMA is not set up in this version" message="Scanning, reading, saving and listening all work without it." />;
    case 'offline':
      return (
        <Banner
          tone="warning"
          title="You are offline"
          message="Ask LUMA needs the internet. Your pages are saved, so you can ask when you connect. Scanning and listening still work offline."
        />
      );
    case 'unreachable':
      return (
        <Banner
          tone="warning"
          title="Can't reach LUMA"
          message={online.error ?? 'Check your connection.'}
          action={{ label: 'Check again', icon: 'refresh', onPress: online.refresh }}
        />
      );
    case 'checking':
      return (
        <View style={{ gap: t.space(1) }}>
          <StatusPill ok={null} label="Connecting to LUMA…" />
          <AppText variant="small" tone="muted">
            The first connection of the day can take up to a minute while the server wakes up.
          </AppText>
        </View>
      );
    case 'ready':
      if (langCaps && !langCaps.answers.available) {
        return (
          <Banner
            tone="warning"
            title="Answers are not available right now"
            message={reasonText(langCaps.answers.reason, 'Ask LUMA')}
            action={{ label: 'Check again', icon: 'refresh', onPress: online.refresh }}
          />
        );
      }
      return <StatusPill ok label={`Ready. Answers in ${L.nativeName}.`} />;
  }
}

/**
 * Ask LUMA tab: pick a saved page and ask about it. Answers come only from
 * the page's text, so every question starts from a reading.
 */
export default function AskTab() {
  const t = useTheme();
  const db = useSQLiteContext();
  const router = useRouter();
  const [readings, setReadings] = useState<ReadingSummary[] | null>(null);

  useFocusEffect(
    useCallback(() => {
      let alive = true;
      listReadings(db, 30).then((r) => alive && setReadings(r));
      return () => {
        alive = false;
      };
    }, [db]),
  );

  const ask = (id: string, mode?: 'explain') => router.push({ pathname: '/reading/[id]/ask', params: { id, ...(mode ? { mode } : {}) } });
  const [latest, ...rest] = readings ?? [];

  return (
    <Screen title="Ask LUMA" tab>
      <AppText>Ask questions about a page you scanned. LUMA explains it like a teacher and shows the lines it used.</AppText>
      <AskStatus />

      {readings === null ? null : !latest ? (
        <Card>
          <Icon name="question" size={44} color={t.palette.accent} />
          <AppText weight="bold">Scan a page first</AppText>
          <AppText>Ask LUMA answers from the pages you scan. Scanning happens on this phone and works without internet.</AppText>
          <Button size="large" icon="camera" label="Scan a page" onPress={() => router.navigate('/capture')} />
          <Button
            variant="secondary"
            icon="book"
            label="Try the sample handout"
            hint="Opens a sample page made for trying LUMA"
            onPress={() => router.push({ pathname: '/scan', params: { source: 'sample', kind: 'page' } })}
          />
        </Card>
      ) : (
        <>
          <Card>
            <AppText variant="small" weight="bold" tone="accent">
              Your latest page
            </AppText>
            <AppText variant="title" numberOfLines={2} accessibilityRole="header">
              {latest.title}
            </AppText>
            <AppText variant="small" tone="muted" numberOfLines={3}>
              {latest.preview}
            </AppText>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: t.space(2) }}>
              <Button size="large" icon="question" label="Ask a question" hint={`About ${latest.title}`} onPress={() => ask(latest.id)} style={{ flexGrow: 1 }} />
              <Button variant="secondary" icon="explain" label="Explain it" hint={`LUMA explains ${latest.title} in simple words`} onPress={() => ask(latest.id, 'explain')} style={{ flexGrow: 1 }} />
            </View>
          </Card>

          {rest.length > 0 ? (
            <View style={{ gap: t.space(2) }}>
              <SectionTitle>Or ask about another page</SectionTitle>
              {rest.map((r) => (
                <LinkRow
                  key={r.id}
                  icon={r.kind === 'board' ? 'board' : 'book'}
                  label={r.title}
                  description={`${r.kind === 'board' ? 'Board' : 'Page'} · ${formatWhen(r.openedAt)}`}
                  onPress={() => ask(r.id)}
                />
              ))}
            </View>
          ) : null}
        </>
      )}

      <Card tone="soft">
        <AppText weight="bold">How Ask LUMA works</AppText>
        {[
          'Scanning and reading happen on your phone, without internet.',
          "Asking uses the internet. LUMA sends the page's text and your question, not the photo.",
          'Every answer shows the lines it came from, so you can check it.',
          'If handwriting or maths came out wrong, open the page and choose "Ask LUMA to read it". That sends the photo.',
        ].map((line) => (
          <View key={line} style={{ flexDirection: 'row', gap: t.space(2) }}>
            <View style={{ width: 6, borderRadius: 3, backgroundColor: t.palette.accent, marginVertical: 4 }} />
            <AppText style={{ flex: 1 }}>{line}</AppText>
          </View>
        ))}
      </Card>
    </Screen>
  );
}
