import { useEffect, useState } from 'react';
import { BackHandler, View } from 'react-native';
import { useRouter } from 'expo-router';
import { DEFAULT_PROFILE, type LanguageCode } from '@/profile/profile';
import { ProfileEditor, SamplePreview } from '@/profile/ProfileEditor';
import { useTheme } from '@/theme/ThemeProvider';
import { AppText } from '@/ui/AppText';
import { Button } from '@/ui/Button';
import { Icon, type IconName } from '@/ui/Icon';
import { ChoiceGroup } from '@/ui/parts';
import { Screen } from '@/ui/Screen';
import { LANGUAGES } from '@/voice/languages';

const INTRO: { icon: IconName; title: string; body: string }[] = [
  {
    icon: 'camera',
    title: 'Scan any page',
    body: 'Photograph a handout, your notes or the board. LUMA reads the words on this phone, even without internet.',
  },
  {
    icon: 'speaker',
    title: 'Read it your way',
    body: 'Large, clear text in colours that are easy on your eyes. Or listen to it read aloud.',
  },
  {
    icon: 'question',
    title: 'Ask LUMA',
    body: 'Ask about the page, or have it explained in simple words in your language. This needs the internet.',
  },
  {
    icon: 'lock',
    title: 'Yours alone',
    body: 'Your photos and readings stay on this phone. You do not need an account.',
  },
];

function IntroRow({ icon, title, body }: { icon: IconName; title: string; body: string }) {
  const t = useTheme();
  const size = Math.round(t.size.body * 1.4);
  return (
    <View accessible accessibilityLabel={`${title}. ${body}`} style={{ flexDirection: 'row', gap: t.space(3), alignItems: 'flex-start' }}>
      <View
        style={{
          width: size * 1.9,
          height: size * 1.9,
          borderRadius: size,
          backgroundColor: t.palette.accentSoft,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <Icon name={icon} size={size} color={t.palette.accent} />
      </View>
      <View style={{ flex: 1, gap: t.space(1) }}>
        <AppText weight="bold">{title}</AppText>
        <AppText>{body}</AppText>
      </View>
    </View>
  );
}

/**
 * First use, in two steps: what LUMA does (and what needs the internet),
 * then setting up how the student likes to read. Both can be skipped.
 */
export default function Welcome() {
  const t = useTheme();
  const router = useRouter();
  const [step, setStep] = useState<'intro' | 'setup'>('intro');

  // Android's back button returns from setup to the introduction.
  useEffect(() => {
    if (step !== 'setup') return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      setStep('intro');
      return true;
    });
    return () => sub.remove();
  }, [step]);

  const finish = (patch: Parameters<typeof t.updateProfile>[0] = {}) => {
    t.updateProfile({ ...patch, onboarded: true });
    router.replace('/');
  };
  const skip = (
    <Button variant="quiet" label="Skip for now" hint="Uses the readable default. You can change it later in Settings." onPress={() => finish({ ...DEFAULT_PROFILE })} />
  );

  // A new key remounts the screen, so it starts at the top and TalkBack moves to the new title.
  if (step === 'intro') {
    return (
      <Screen key="intro" title="Read the page your way" kicker="Welcome to LUMA" back={false}>
        <View style={{ gap: t.space(4) }}>
          {INTRO.map((item) => (
            <IntroRow key={item.title} {...item} />
          ))}
        </View>
        <View style={{ gap: t.space(3) }}>
          <Button size="large" icon="eye" label="Set up how I read" hint="Choose text size, spacing, colours and language" onPress={() => setStep('setup')} />
          {skip}
        </View>
      </Screen>
    );
  }

  return (
    <Screen key="setup" title="Set up how you read" kicker="Welcome to LUMA" back={false}>
      <AppText>Change the sample until it is comfortable to read. Every change shows straight away. You can change this later in Settings, under My vision profile.</AppText>
      <SamplePreview />
      <ProfileEditor />
      <ChoiceGroup<LanguageCode>
        label="Language for answers and spoken guidance"
        value={t.profile.language}
        onChange={(language) => t.updateProfile({ language })}
        options={LANGUAGES.map((l) => ({ value: l.code, label: l.nativeName, description: l.name === l.nativeName ? undefined : l.name }))}
      />
      <View style={{ gap: t.space(3) }}>
        <Button size="large" icon="check" label="Start reading" onPress={() => finish()} />
        <Button
          variant="secondary"
          icon="refresh"
          label="Use the readable default"
          hint="Large text on warm paper with comfortable spacing"
          onPress={() => finish({ ...DEFAULT_PROFILE, language: t.profile.language })}
        />
        <Button variant="quiet" icon="back" label="Back" onPress={() => setStep('intro')} />
        {skip}
      </View>
    </Screen>
  );
}
