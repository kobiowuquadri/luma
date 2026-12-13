import { View } from 'react-native';
import { useRouter } from 'expo-router';
import { useTheme } from '@/theme/ThemeProvider';
import { AppText } from '@/ui/AppText';
import { Button } from '@/ui/Button';
import { Icon, type IconName } from '@/ui/Icon';
import { Card, StatusPill } from '@/ui/parts';
import { Screen } from '@/ui/Screen';

function OptionCard({
  icon,
  title,
  description,
  badge,
  children,
}: {
  icon: IconName;
  title: string;
  description: string;
  badge: { ok: boolean | null; label: string };
  children: React.ReactNode;
}) {
  const t = useTheme();
  return (
    <Card>
      <View style={{ flexDirection: 'row', gap: t.space(3), alignItems: 'flex-start' }}>
        <View
          style={{
            width: t.size.body * 2.6,
            height: t.size.body * 2.6,
            borderRadius: t.radius,
            backgroundColor: t.palette.accentSoft,
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <Icon name={icon} size={Math.round(t.size.body * 1.5)} color={t.palette.accent} />
        </View>
        <View accessible style={{ flex: 1, gap: t.space(1) }}>
          <AppText variant="title" accessibilityRole="header">
            {title}
          </AppText>
          <AppText>{description}</AppText>
        </View>
      </View>
      <StatusPill ok={badge.ok} label={badge.label} />
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: t.space(2) }}>{children}</View>
    </Card>
  );
}

/**
 * Scan tab: choose what you are reading, then take or choose a photo.
 * Every scan is read on this phone, with no internet.
 */
export default function CaptureTab() {
  const t = useTheme();
  const router = useRouter();
  const go = (source: 'camera' | 'library' | 'sample', kind: 'page' | 'board') => router.push({ pathname: '/scan', params: { source, kind } });

  return (
    <Screen title="Scan" tab>
      <AppText tone="muted">Choose what you want to read. LUMA reads it on this phone, without internet, and saves it so you can read it again later.</AppText>

      <OptionCard
        icon="book"
        title="Page or notes"
        description="Handouts, textbooks and notes. Printed text reads best. Clear handwriting often works too."
        badge={{ ok: true, label: 'Works offline' }}
      >
        <Button size="large" icon="camera" label="Take a photo" onPress={() => go('camera', 'page')} style={{ flexGrow: 1 }} />
        <Button variant="secondary" icon="image" label="Choose a photo" onPress={() => go('library', 'page')} style={{ flexGrow: 1 }} />
      </OptionCard>

      <OptionCard icon="board" title="Classroom board" description="Printed or neat writing on a board." badge={{ ok: true, label: 'Works offline' }}>
        <Button size="large" icon="camera" label="Take a photo" onPress={() => go('camera', 'board')} style={{ flexGrow: 1 }} />
        <Button variant="secondary" icon="image" label="Choose a photo" onPress={() => go('library', 'board')} style={{ flexGrow: 1 }} />
      </OptionCard>

      <Card tone="soft">
        <AppText weight="bold">For a clear photo</AppText>
        {[
          'Use good light and avoid shiny patches and shadows.',
          'Fill the screen with the page, the right way up.',
          'Hold the phone steady, then take the photo.',
          'Dark ink reads better than pencil. Photograph one page at a time.',
        ].map((tip) => (
          <View key={tip} style={{ flexDirection: 'row', gap: t.space(2) }}>
            <View style={{ width: 6, borderRadius: 3, backgroundColor: t.palette.accent, marginVertical: 4 }} />
            <AppText style={{ flex: 1 }}>{tip}</AppText>
          </View>
        ))}
      </Card>

      <Card>
        <View style={{ flexDirection: 'row', gap: t.space(3), alignItems: 'flex-start' }}>
          <Icon name="math" size={Math.round(t.size.body * 1.4)} color={t.palette.accent} />
          <View style={{ flex: 1, gap: t.space(1) }}>
            <AppText weight="bold">Handwriting or maths came out wrong?</AppText>
            <AppText>Open the reading and choose "Ask LUMA to read it". When you are online, Ask LUMA can read handwriting, equations and diagrams from the photo.</AppText>
          </View>
        </View>
      </Card>

      <Button variant="quiet" icon="book" label="Try the sample handout" onPress={() => go('sample', 'page')} />
    </Screen>
  );
}
