import { Redirect } from 'expo-router';
import { Tabs } from 'expo-router/js-tabs';
import { useTheme } from '@/theme/ThemeProvider';
import { TabBar } from '@/ui/TabBar';

/**
 * The five main sections, always one tap away on a fixed bottom bar.
 * A reading, the camera flow, a page's Ask LUMA chat and settings pages open
 * above the tabs with a Back button.
 */
export default function TabsLayout() {
  const t = useTheme();
  if (!t.profile.onboarded) return <Redirect href="/welcome" />;
  return (
    <Tabs
      backBehavior="firstRoute"
      tabBar={(props) => <TabBar {...props} />}
      screenOptions={{ headerShown: false, sceneStyle: { backgroundColor: t.palette.background } }}
    >
      <Tabs.Screen name="index" options={{ title: 'Home' }} />
      <Tabs.Screen name="capture" options={{ title: 'Scan' }} />
      <Tabs.Screen name="ask" options={{ title: 'Ask LUMA' }} />
      <Tabs.Screen name="readings" options={{ title: 'Readings' }} />
      <Tabs.Screen name="settings" options={{ title: 'Settings' }} />
    </Tabs>
  );
}
