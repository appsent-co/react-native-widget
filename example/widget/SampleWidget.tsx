import {
  View,
  Text,
  Button,
  defineAction,
  getWidgetStorage,
  setWidgetStorage,
} from '@appsent-co/react-native-widget';

// Registered at module load so the handler is available both at render time and
// when a tap re-boots Hermes to invoke it. RSC-like: the count is WidgetStorage
// state, not a prop — the action mutates it, the host persists + re-renders.
const increment = defineAction('increment', (params) => {
  const by = typeof params.amount === 'number' ? params.amount : 1;
  const current = getWidgetStorage<number>('count', 0);
  const next = current + by;
  setWidgetStorage('count', next);
  // eslint-disable-next-line no-console
  console.log(`[example] increment ${current} -> ${next}`);
  return { count: next };
});

export interface SampleWidgetProps {
  greeting?: string;
}

/**
 * Demo widget. Greeting is config (a prop); the count is WidgetStorage state
 * read at render time. Tapping +1 fires the `increment` action, which the host
 * persists and re-renders — the number ticks up on screen.
 */
export function SampleWidget({
  greeting = 'Hello from React 👋',
}: SampleWidgetProps) {
  const count = getWidgetStorage<number>('count', 0);
  return (
    <View style={{ flex: 1, padding: 16, backgroundColor: '#0F172A' }}>
      <Text style={{ fontSize: 18, color: '#F8FAFC' }}>{greeting}</Text>
      <View style={{ flexDirection: 'row', paddingTop: 8 }}>
        <Text style={{ color: '#93C5FD', paddingRight: 6 }}>Count:</Text>
        <Text style={{ color: '#FFFFFF', fontSize: 16 }}>{String(count)}</Text>
      </View>
      <Button
        action={increment({ amount: 1 })}
        style={{ marginTop: 8, padding: 8, backgroundColor: '#1D4ED8' }}
      >
        <Text style={{ color: '#FFFFFF', fontSize: 14 }}>+1</Text>
      </Button>
    </View>
  );
}
