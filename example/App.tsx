// Host React Native screen for the Expo example. Like the old bare example's
// `ContentView.swift`, this draws the home-screen widgets right inside the app
// as live previews so you can iterate on a widget without placing it.
//
// The previews run the SAME headless React render the native widget host runs
// (`renderWidgetOnce`, via <WidgetPreview>), then map the resulting node tree to
// real RN views. Native builds sync the preview count with the home screen.
// Without the native module, the preview uses local state.
//
// Interaction mirrors the device: a widget has no live `onPress`. Tapping the
// Sample widget's "+1" hands its serializable action descriptor back to this
// screen, which runs it through `invokeAction` (the exact handler the bundle
// registered) and re-renders — tap → invoke → persist → re-render.
import { useCallback, useEffect, useState } from 'react';
import {
  Linking,
  Platform,
  StatusBar,
  useColorScheme,
  useWindowDimensions,
  Pressable,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import {
  invokeAction,
  setWidgetStorage,
  type ActionDescriptor,
} from '@appsent-co/react-native-widget';
import {
  isWidgetCenterAvailable,
  mergeWidgetState,
  publishWidgetPreviews,
  subscribeWidgetState,
} from '@appsent-co/react-native-widget/app';

import { WidgetPreview, type WidgetInteraction } from './WidgetPreview';
import { useFonts } from 'expo-font';
import { FocusWidget, focusURL, tasks } from './widget/FocusWidget';
import { SampleWidget } from './widget/SampleWidget';
import { LogoWidget } from './widget/LogoWidget';
import {
  WeatherWidget,
  loadWeatherData,
  type WeatherWidgetProps,
} from './widget/WeatherWidget';

type WeatherData = NonNullable<WeatherWidgetProps['data']>;

export default function App() {
  const [ready, fontError] = useFonts({
    'Nunito-Regular': require('./widget/fonts/Nunito-Regular.ttf'),
    'Nunito-ExtraBold': require('./widget/fonts/Nunito-ExtraBold.ttf'),
  });
  const [detail, setDetail] = useState(false);
  const [focusStep, setFocusStep] = useState(0);
  const [size, setSize] = useState('Medium');
  const [theme, setTheme] = useState('Auto');
  const system = useColorScheme();
  const dark = theme === 'Auto' ? system === 'dark' : theme === 'Dark';
  const windowWidth = useWindowDimensions().width;
  const width = size === 'Small' ? 160 : Math.min(345, windowWidth - 48);
  const height = size === 'Large' ? 324 : 160;
  useEffect(() => {
    const open = (url: string | null | undefined) => {
      if (url?.replace(/\/$/, '') === focusURL) setDetail(true);
    };
    Linking.getInitialURL().then(open);
    const events = Linking.addEventListener('url', event => open(event.url));
    return () => events.remove();
  }, []);

  const updateFocus = useCallback((next: number) => {
    setFocusStep(next);
    if (isWidgetCenterAvailable()) mergeWidgetState({ focusStep: next });
  }, []);

  const [count, setCount] = useState(0);
  const [weather, setWeather] = useState<WeatherData | null>(null);
  const [weatherError, setWeatherError] = useState<string | null>(null);

  // Subscribe once and catch taps made while the app was suspended.
  useEffect(() => {
    if (!isWidgetCenterAvailable()) return;
    return subscribeWidgetState(state => {
      setFocusStep(typeof state.focusStep === 'number' ? state.focusStep : 0);
      setCount(typeof state.count === 'number' ? state.count : 0);
    });
  }, []);

  const updateCount = useCallback((next: number) => {
    setCount(next);
    if (isWidgetCenterAvailable()) mergeWidgetState({ count: next });
  }, []);

  // Seed the in-memory WidgetStorage so the Sample widget's render reads the
  // current count. Deterministic from state; runs before the child previews.
  setWidgetStorage('count', count);
  setWidgetStorage('focusStep', focusStep);

  // Push a real default-props preview into the Android widget picker, once on
  // mount (Android 15 / API 35+ via setWidgetPreview; a clean no-op below and on
  // iOS, which renders its gallery preview live). Android-only: the iOS native
  // module has no such method yet.
  useEffect(() => {
    if (Platform.OS !== 'android') return;
    try {
      publishWidgetPreviews();
    } catch {
      // Native module not linked (e.g. Expo Go) — preview push is best-effort.
    }
  }, []);

  // Run the weather widget's loader once on mount — the same fetch the headless
  // host runs in the background — then feed the result in as the `data` prop.
  useEffect(() => {
    let cancelled = false;
    loadWeatherData({ widget: 'weather', props: {}, storage: {} })
      .then((data) => {
        if (!cancelled) setWeather(data);
      })
      .catch((err: unknown) => {
        if (!cancelled) setWeatherError(String(err));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Run a widget action through its registered handler, exactly as a tap would
  // on-device, and re-render from the new persisted state.
  const onAction = useCallback<NonNullable<WidgetInteraction['onAction']>>(
    (action: ActionDescriptor) => {
      Promise.resolve(
        invokeAction(
          action.name,
          JSON.stringify(action.params),
          JSON.stringify({ count, focusStep }),
        ),
      ).then((raw) => {
        const env = JSON.parse(raw) as { ok: boolean; state?: { count?: number; focusStep?: number } };
        if (!env.ok) return;
        const step = env.state?.focusStep;
        if (typeof step === 'number' && step !== focusStep) updateFocus(step);
        const next = env.state?.count;
        if (typeof next === 'number' && next !== count) updateCount(next);
      });
    },
    [count, focusStep, updateCount, updateFocus],
  );

  const interaction: WidgetInteraction = { onAction };

  if (!ready && !fontError) return null;
  const selector = (options: string[], selected: string, select: (value: string) => void) => (
    <View style={styles.selector}>
      {options.map(option => (
        <Pressable key={option} accessibilityRole="button" accessibilityState={{ selected: selected === option }}
          style={[styles.option, selected === option && styles.active]} onPress={() => select(option)}>
          <Text style={selected === option ? styles.buttonText : styles.subtitle}>{option}</Text>
        </Pressable>
      ))}
    </View>
  );

  if (detail) return (
    <SafeAreaView style={styles.safe}>
      <ScrollView contentContainerStyle={styles.content}>
        <Pressable onPress={() => setDetail(false)}><Text style={styles.back}>‹  Widget gallery</Text></Pressable>
        <Text style={styles.title}>Daily focus</Text>
        <Text style={styles.body}>{focusStep} of {tasks.length} complete</Text>
        {tasks.map((task, i) => (
          <Text key={task} style={[styles.task, i < focusStep && styles.finished]}>
            {i < focusStep ? '✓   ' : '○   '}{task}
          </Text>
        ))}
        <Pressable style={styles.button} onPress={() => updateFocus((focusStep + 1) % (tasks.length + 1))}>
          <Text style={styles.buttonText}>{focusStep === tasks.length ? 'Start again' : 'Complete next task'}</Text>
        </Pressable>
      </ScrollView>
    </SafeAreaView>
  );

  return (
    <SafeAreaView style={styles.safe}>
      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.header}>
          <Text style={styles.sectionLabel}>React Native Widget   /   0.2</Text>
          <Text style={styles.title}>Widget gallery</Text>
        </View>
        <View style={styles.section}>
          <Text style={styles.sectionLabel}>Daily Focus</Text>
          {selector(['Small', 'Medium', 'Large'], size, setSize)}
          {selector(['Auto', 'Light', 'Dark'], theme, setTheme)}
          <View style={{ alignSelf: 'center' }}>
            <WidgetPreview element={<FocusWidget preview={{ width, height, dark }} />}
              interaction={interaction} width={width} height={height} />
          </View>
          <Text style={styles.body}>Tap the card to open the checklist. Tap Done to finish a task and sync both views.</Text>
          <Text style={styles.hint}>{fontError ? fontError.message : 'Nunito Regular + ExtraBold · Auto follows system appearance'}</Text>
          <Pressable onPress={() => updateFocus(0)}><Text style={styles.back}>Reset checklist</Text></Pressable>
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionLabel}>Sample · interactive</Text>
          <WidgetPreview
            element={<SampleWidget greeting="Hello from React 👋" />}
            interaction={interaction}
          />
          <Text style={styles.hint}>
            Tap <Text style={styles.code}>+1</Text> in the widget — it fires the{' '}
            <Text style={styles.code}>increment</Text> action through{' '}
            <Text style={styles.code}>invokeAction</Text> and re-renders.
          </Text>
          <Pressable style={styles.button} onPress={() => updateCount(0)}>
            <Text style={styles.buttonText}>Reset count</Text>
          </Pressable>
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionLabel}>Logo · imported PNG</Text>
          <WidgetPreview element={<LogoWidget />} />
          <Text style={styles.hint}>
            <Text style={styles.code}>import logo from './logo.png'</Text> —
            rendered as a real RN asset here.
          </Text>
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionLabel}>Weather · data-driven</Text>
          <WidgetPreview element={<WeatherWidget data={weather ?? undefined} />} />
          <Text style={styles.hint}>
            {weatherError
              ? `Loader failed: ${weatherError}`
              : weather
                ? 'Fetched live from wttr.in via the widget loader.'
                : 'Running the loader (live fetch)…'}
          </Text>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  selector: { flexDirection: 'row', padding: 4, backgroundColor: '#1E293B', borderRadius: 14, alignSelf: 'stretch' },
  option: { flex: 1, alignItems: 'center', paddingVertical: 9, borderRadius: 10 },
  active: { backgroundColor: '#165BCC' },
  back: { fontFamily: 'Nunito-ExtraBold', color: '#93C5FD', fontSize: 16, paddingVertical: 8 },
  task: { backgroundColor: '#1E293B', color: '#FFF', padding: 17, borderRadius: 14, fontSize: 18, fontFamily: 'Nunito-Regular' },
  finished: { color: '#8ACBFF', textDecorationLine: 'line-through' },
  safe: {
    flex: 1,
    backgroundColor: '#0F172A',
  },
  content: {
    padding: 24,
    paddingTop: Platform.OS === 'android' ? 24 + (StatusBar.currentHeight ?? 32) : 24,
    gap: 20,
  },
  header: {
    gap: 4,
  },
  title: {
    fontSize: 28,
    fontFamily: 'Nunito-ExtraBold',
    color: '#F8FAFC',
  },
  subtitle: {
    fontSize: 14,
    color: '#94A3B8',
  },
  body: {
    color: '#CBD5E1',
    fontSize: 15,
    lineHeight: 22,
  },
  code: {
    fontFamily: 'Courier',
    color: '#93C5FD',
  },
  section: {
    gap: 10,
    alignItems: 'flex-start',
  },
  sectionLabel: {
    color: '#94A3B8',
    fontSize: 13,
    fontWeight: '600',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  hint: {
    color: '#A3B6CD',
    fontSize: 12,
    lineHeight: 18,
  },
  button: {
    backgroundColor: '#1D4ED8',
    paddingVertical: 10,
    paddingHorizontal: 16,
    borderRadius: 12,
    alignItems: 'center',
  },
  buttonText: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '600',
  },
});
