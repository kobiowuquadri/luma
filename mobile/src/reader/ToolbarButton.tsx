import { useState } from 'react';
import { Pressable, View } from 'react-native';
import { useTheme } from '@/theme/ThemeProvider';
import { AppText } from '@/ui/AppText';
import { Icon, type IconName } from '@/ui/Icon';

/**
 * Reader toolbar button: icon above a one-word label, in equal columns. The
 * label shrinks rather than wrapping or being cut off at large text sizes;
 * TalkBack reads the longer accessibility label.
 */
export function ToolbarButton({
  icon,
  label,
  a11yLabel,
  onPress,
  active,
  hint,
  disabled,
}: {
  icon: IconName;
  label: string;
  a11yLabel?: string;
  onPress: () => void;
  active?: boolean;
  hint?: string;
  disabled?: boolean;
}) {
  const t = useTheme();
  const [focused, setFocused] = useState(false);
  const iconSize = Math.round(Math.min(32, t.size.body * 1.35));
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      accessibilityRole="button"
      accessibilityLabel={a11yLabel ?? label}
      accessibilityHint={hint}
      accessibilityState={{ selected: !!active, disabled: !!disabled }}
      style={({ pressed }) => ({
        flex: 1,
        minHeight: 72,
        borderRadius: t.radius,
        borderWidth: focused ? 3 : 0,
        borderColor: t.palette.focus,
        backgroundColor: active ? t.palette.accent : pressed ? t.palette.surfaceSunken : 'transparent',
        alignItems: 'center',
        justifyContent: 'center',
        paddingVertical: t.space(1.5),
        paddingHorizontal: t.space(0.5),
        gap: t.space(1),
        opacity: disabled ? 0.5 : 1,
      })}
    >
      <Icon name={icon} size={iconSize} color={active ? t.palette.onAccent : t.palette.accent} strokeWidth={2.2} />
      <View style={{ alignSelf: 'stretch' }}>
        <AppText
          variant="small"
          weight="bold"
          tone={active ? 'onAccent' : 'text'}
          numberOfLines={1}
          adjustsFontSizeToFit
          minimumFontScale={0.7}
          maxFontSizeMultiplier={1.6}
          style={{ textAlign: 'center' }}
        >
          {label}
        </AppText>
      </View>
    </Pressable>
  );
}

/** A fixed row of equal toolbar buttons. */
export function Toolbar({ children }: { children: React.ReactNode }) {
  const t = useTheme();
  return (
    <View accessibilityRole="toolbar" style={{ flexDirection: 'row', gap: t.space(1) }}>
      {children}
    </View>
  );
}
