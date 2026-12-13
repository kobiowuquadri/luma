import { useEffect, useState } from 'react';
import { Keyboard, Pressable, View } from 'react-native';
import type { BottomTabBarProps } from 'expo-router/js-tabs';
import { useTheme } from '@/theme/ThemeProvider';
import { AppText } from './AppText';
import { Icon, type IconName } from './Icon';

const ICONS: Record<string, IconName> = { index: 'home', capture: 'camera', ask: 'question', readings: 'book', settings: 'settings' };

function useKeyboardOpen(): boolean {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const show = Keyboard.addListener('keyboardDidShow', () => setOpen(true));
    const hide = Keyboard.addListener('keyboardDidHide', () => setOpen(false));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);
  return open;
}

/**
 * LUMA's fixed bottom bar for the main sections. Every item has an icon and
 * a word, a target of at least 64 dp, and a selected state TalkBack reads.
 * Labels shrink to stay on one line instead of being cut off at large text
 * sizes. The bar hides while the keyboard is open so it never covers typing.
 */
export function TabBar({ state, descriptors, emitter, navigateToTab, insets }: BottomTabBarProps) {
  const t = useTheme();
  const keyboardOpen = useKeyboardOpen();
  if (keyboardOpen) return null;
  return (
    <View
      accessibilityRole="tablist"
      style={{
        flexDirection: 'row',
        gap: t.space(1),
        borderTopWidth: 1,
        borderTopColor: t.palette.border,
        backgroundColor: t.palette.surface,
        paddingTop: t.space(1.5),
        paddingBottom: Math.max(insets.bottom, t.space(1.5)),
        paddingLeft: Math.max(insets.left, t.space(1)),
        paddingRight: Math.max(insets.right, t.space(1)),
      }}
    >
      {state.routes.map((route, index) => {
        const options = descriptors[route.key].options;
        const label = typeof options.title === 'string' ? options.title : route.name;
        const focused = state.index === index;
        return (
          <TabItem
            key={route.key}
            label={label}
            icon={ICONS[route.name] ?? 'line'}
            focused={focused}
            position={`${index + 1} of ${state.routes.length}`}
            onPress={() => {
              const event = emitter.emit({ type: 'tabPress', target: route.key, canPreventDefault: true });
              if (!focused && !event.defaultPrevented) navigateToTab(route.key);
            }}
          />
        );
      })}
    </View>
  );
}

function TabItem({ label, icon, focused, position, onPress }: { label: string; icon: IconName; focused: boolean; position: string; onPress: () => void }) {
  const t = useTheme();
  const c = t.palette;
  const [keyFocus, setKeyFocus] = useState(false);
  const iconSize = Math.round(Math.min(30, t.size.body * 1.25));
  return (
    <Pressable
      onPress={onPress}
      onFocus={() => setKeyFocus(true)}
      onBlur={() => setKeyFocus(false)}
      accessibilityRole="tab"
      accessibilityLabel={`${label}, tab ${position}`}
      accessibilityState={{ selected: focused }}
      style={({ pressed }) => ({
        flex: 1,
        minHeight: 64,
        alignItems: 'center',
        justifyContent: 'center',
        gap: t.space(0.5),
        borderRadius: t.radius,
        borderWidth: keyFocus ? 3 : 0,
        borderColor: c.focus,
        backgroundColor: pressed ? c.surfaceSunken : 'transparent',
        paddingVertical: t.space(1),
      })}
    >
      <View
        style={{
          width: iconSize * 2.3,
          maxWidth: '100%',
          height: iconSize + 10,
          borderRadius: (iconSize + 10) / 2,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: focused ? c.accent : 'transparent',
        }}
      >
        <Icon name={icon} size={iconSize} color={focused ? c.onAccent : c.text} strokeWidth={focused ? 2.4 : 2} />
      </View>
      <AppText
        variant="small"
        weight={focused ? 'bold' : 'semibold'}
        tone={focused ? 'accent' : 'text'}
        numberOfLines={1}
        adjustsFontSizeToFit
        minimumFontScale={0.7}
        maxFontSizeMultiplier={1.6}
        style={{ textAlign: 'center', alignSelf: 'stretch' }}
      >
        {label}
      </AppText>
    </Pressable>
  );
}
