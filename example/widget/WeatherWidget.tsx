import {
  View,
  Text,
  defineLoader,
  getWidgetStorage,
  type LoaderContext,
} from '@appsent-co/react-native-widget';

// A data-driven widget: it fetches its own data without the app running. The
// loader runs headlessly (iOS getTimeline / an Android Worker), awaits a fetch
// (backed natively by URLSession / OkHttp), and returns plain data. The
// component stays a pure, synchronous function of that data — it never fetches.

interface WeatherData {
  city: string;
  tempF: number;
  summary: string;
}

// Shape of the bits we read from wttr.in's j1 (keyless, no API token) response.
interface WttrJson {
  current_condition: Array<{ temp_F: string; weatherDesc: Array<{ value: string }> }>;
}

// The loader body. Exported on its own (separate from the `defineLoader`
// registration below) so the host app's in-process widget preview can run the
// exact same fetch the headless loader runs — render and preview stay in sync.
// Uses wttr.in (keyless JSON) so the on-device fetch path needs no API key.
export async function loadWeatherData(ctx: LoaderContext): Promise<WeatherData> {
  // The city comes from the widget configuration (iOS AppIntent) or WidgetStorage
  // (set by the app / a tap action) — the loader decides WHAT to fetch.
  const city =
    (typeof ctx.config?.city === 'string' && ctx.config.city) ||
    getWidgetStorage<string>('city', 'San Francisco');

  const res = await fetch(`https://wttr.in/${encodeURIComponent(city)}?format=j1`);
  if (!res.ok) throw new Error(`weather HTTP ${res.status}`);
  const json = (await res.json()) as WttrJson;

  const current = json.current_condition?.[0];
  if (!current) throw new Error('weather: no current_condition');
  return {
    city,
    tempF: Number(current.temp_F),
    summary: current.weatherDesc?.[0]?.value ?? '',
  } as WeatherData;
}

// Registered at module load so it's available whenever the host boots Hermes to
// refresh. `defineLoader` returns the name, which we pass to registerWidget.
export const loadWeather = defineLoader('weather', loadWeatherData);

export interface WeatherWidgetProps {
  /** Injected by the host from the loader's result. Absent until the first
   *  successful load — render a placeholder so the widget is never blank. */
  data?: WeatherData;
}

export function WeatherWidget({ data }: WeatherWidgetProps) {
  if (!data) {
    return (
      <View style={{ padding: 16, backgroundColor: '#0C4A6E' }}>
        <Text style={{ color: '#E0F2FE', fontSize: 14 }}>Loading weather…</Text>
      </View>
    );
  }
  return (
    <View style={{ flex:1, padding: 16, backgroundColor: '#0C4A6E' }}>
      <Text style={{ color: '#E0F2FE', fontSize: 14 }}>{data.city}</Text>
      <View style={{ flexDirection: 'row', paddingTop: 8 }}>
        <Text style={{ color: '#FFFFFF', fontSize: 28 }}>
          {`${Math.round(data.tempF)}°`}
        </Text>
        <Text style={{ color: '#BAE6FD', fontSize: 14, paddingLeft: 8, paddingTop: 6 }}>
          {data.summary}
        </Text>
      </View>
    </View>
  );
}
