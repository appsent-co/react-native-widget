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
  Platform,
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
import { SampleWidget } from './widget/SampleWidget';
import { LogoWidget } from './widget/LogoWidget';
import {
  WeatherWidget,
  loadWeatherData,
  type WeatherWidgetProps,
} from './widget/WeatherWidget';

type WeatherData = NonNullable<WeatherWidgetProps['data']>;

export default function App() {
  // The Sample widget reads its `count` from WidgetStorage (RSC-like: state is
  // storage, not component state). We keep the persisted value here and seed the
  // shared storage snapshot before each render so the widget reads it.
  const [count, setCount] = useState(0);
  const [weather, setWeather] = useState<WeatherData | null>(null);
  const [weatherError, setWeatherError] = useState<string | null>(null);

  // Subscribe once and catch taps made while the app was suspended.
  useEffect(() => {
    if (!isWidgetCenterAvailable()) return;
    return subscribeWidgetState(state => {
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
          JSON.stringify({ count }),
        ),
      ).then((raw) => {
        const env = JSON.parse(raw) as { ok: boolean; state?: { count?: number } };
        const next = env.state?.count;
        if (typeof next === 'number') updateCount(next);
      });
    },
    [count, updateCount],
  );

  const interaction: WidgetInteraction = { onAction };

  return (
    <SafeAreaView style={styles.safe}>
      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.header}>
          <Text style={styles.title}>react-native-widget</Text>
          <Text style={styles.subtitle}>Widget preview gallery</Text>
        </View>

        <Text style={styles.body}>
          These are your home-screen widgets, drawn here from the same headless
          React render the native widget host runs — the{' '}
          <Text style={styles.code}>widget.bundle.js</Text> tree, mapped to RN
          views. Edit a widget under{' '}
          <Text style={styles.code}>widget/</Text> and it updates here.
        </Text>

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
  safe: {
    flex: 1,
    backgroundColor: '#0F172A',
  },
  content: {
    padding: 24,
    gap: 20,
  },
  header: {
    gap: 4,
  },
  title: {
    fontSize: 28,
    fontWeight: '700',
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
    color: '#64748B',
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
