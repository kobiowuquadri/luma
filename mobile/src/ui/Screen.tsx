import { useEffect, useRef, type ReactNode } from 'react';
import { KeyboardAvoidingView, ScrollView, View, type ScrollViewProps, type ViewInstance } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { useRouter } from 'expo-router';
import { SafeAreaView, type Edge } from 'react-native-safe-area-context';
import { focusElement } from '@/lib/a11y';
import { useTheme } from '@/theme/ThemeProvider';
import { AppText } from './AppText';
import { IconButton } from './Button';

interface ScreenProps {
  title: string;
  /** Show a Back button (default true, false for tab screens). */
  back?: boolean;
  /** A main tab: no Back button, and the tab bar owns the bottom edge. */
  tab?: boolean;
  /** Small text above the title, e.g. "Reading". */
  kicker?: string;
  /**
   * Smaller title cut to two lines, for long names such as a reading's
   * title. TalkBack still reads the whole title.
   */
  compactTitle?: boolean;
  actions?: ReactNode;
  children: ReactNode;
  /** Wrap children in a vertical ScrollView (default true). */
  scroll?: boolean;
  footer?: ReactNode;
  scrollProps?: ScrollViewProps;
  /** Move TalkBack focus to the title when the screen opens (default true). */
  focusTitle?: boolean;
}

/**
 * Screen scaffold: themed safe area, a header, vertical scrolling content
 * and an optional fixed footer that stays above the keyboard.
 */
export function Screen({
  title,
  back,
  tab = false,
  kicker,
  compactTitle = false,
  actions,
  children,
  scroll = true,
  footer,
  scrollProps,
  focusTitle = true,
}: ScreenProps) {
  const t = useTheme();
  const router = useRouter();
  const titleRef = useRef<ViewInstance>(null);
  const showBack = back ?? !tab;

  useEffect(() => {
    if (focusTitle) focusElement(titleRef);
  }, [focusTitle]);

  const edges: Edge[] = tab ? ['top', 'left', 'right'] : ['top', 'bottom', 'left', 'right'];
  const pad = t.space(4);
  return (
    <SafeAreaView edges={edges} style={{ flex: 1, backgroundColor: t.palette.background }}>
      <StatusBar style={t.palette.scheme === 'dark' ? 'light' : 'dark'} />
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: t.space(1),
          paddingHorizontal: t.space(2),
          paddingLeft: showBack ? t.space(2) : t.space(3),
          paddingTop: t.space(2),
          paddingBottom: t.space(2),
          borderBottomWidth: 1,
          borderBottomColor: t.palette.border,
        }}
      >
        {showBack ? (
          <IconButton icon="back" label="Back" onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))} />
        ) : null}
        <View
          ref={titleRef}
          accessible
          accessibilityRole="header"
          accessibilityLabel={kicker ? `${kicker}. ${title}` : title}
          style={{ flex: 1, minWidth: 140, paddingHorizontal: t.space(1) }}
        >
          {kicker ? (
            <AppText variant="small" tone="muted" weight="semibold" numberOfLines={compactTitle ? 1 : undefined}>
              {kicker}
            </AppText>
          ) : null}
          <AppText variant={compactTitle ? 'body' : 'title'} weight="bold" numberOfLines={compactTitle ? 2 : undefined}>
            {title}
          </AppText>
        </View>
        {actions ? <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: t.space(1) }}>{actions}</View> : null}
      </View>
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
        {scroll ? (
          <ScrollView
            style={{ flex: 1 }}
            contentContainerStyle={{ padding: pad, gap: t.space(4), paddingBottom: t.space(10) }}
            keyboardShouldPersistTaps="handled"
            {...scrollProps}
          >
            {children}
          </ScrollView>
        ) : (
          <View style={{ flex: 1 }}>{children}</View>
        )}
        {footer ? (
          <View style={{ borderTopWidth: 1, borderTopColor: t.palette.border, backgroundColor: t.palette.surface, padding: t.space(2) }}>
            {footer}
          </View>
        ) : null}
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
