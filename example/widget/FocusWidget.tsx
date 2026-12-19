import {
  Button, Image, Text, View, defineAction, getWidgetStorage,
  setWidgetStorage, useWidgetContext,
} from '@appsent-co/react-native-widget';
import badge from './assets/focus.png';

export const tasks = ['Clear desk', 'Refill water', 'Close tabs', 'Plan tomorrow'];
export const focusURL = 'widgetexample://focus';
const bold = 'Nunito-ExtraBold';
const regular = 'Nunito-Regular';

const advance = defineAction('finishFocusTask', ({ step }) => {
  // Ignore a second tap on the same snapshot.
  if (getWidgetStorage('focusStep', 0) === step && typeof step === 'number') {
    setWidgetStorage('focusStep', (step + 1) % (tasks.length + 1));
  }
});

export function FocusWidget({ preview }: { preview?: { width: number; height: number; dark: boolean } }) {
  const context = useWidgetContext();
  const dark = preview?.dark ?? (context.colorScheme === 'dark');
  const small = (preview?.width ?? context.width ?? 320) < 225;
  const tall = (preview?.height ?? context.height ?? 155) >= 270;
  const step = getWidgetStorage<number>('focusStep', 0);
  const done = step >= tasks.length;
  const ink = dark ? '#F1F6FF' : '#142749';
  const accent = dark ? '#8ACBFF' : '#125BCF';
  const muted = dark ? '#B6C8DE' : '#4D6380';
  const progress = step + ' of ' + tasks.length + ' complete';

  return (
    <View widgetURL={focusURL} accessibilityLabel={'Daily focus, ' + progress}
      style={{ flex: 1, padding: small ? 12 : 16, justifyContent: 'space-between',
        backgroundColor: dark ? '#10233E' : '#EFF6FF' }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
        <Image source={badge} accessibilityLabel="Checklist" style={{ width: 20, height: 20 }} />
        <Text style={{ fontFamily: bold, fontSize: 14, color: ink }}>Daily focus</Text>
        {!small && <Text style={{ marginLeft: 6, fontFamily: regular, fontSize: 13, color: muted }}>{progress}</Text>}
      </View>
      <Text numberOfLines={2} style={{ fontFamily: regular, fontSize: small ? 17 : 21, color: ink }}>
        {done ? 'All ' : 'Next up '}<Text style={{ fontFamily: bold, color: accent }}>{done ? 'done!' : tasks[step]}</Text>
      </Text>
      {tall && !small && (
        <View style={{ gap: 5 }}>
          {tasks.map((task, index) => (
            <Text key={task} style={{ color: index === step ? accent : muted, fontFamily: regular, fontSize: 14 }}>
              {index < step ? '✓  ' : '○  '}{task}
            </Text>
          ))}
        </View>
      )}
      <View style={{ flexDirection: 'row', gap: 4 }}>
        {tasks.map((task, index) => (
          <View key={task} style={{ flex: 1, height: 5, borderRadius: 3,
            backgroundColor: index < step ? accent : dark ? '#334C69' : '#CBDDF3' }} />
        ))}
      </View>
      <Button accessibilityLabel={done ? 'Restart daily focus' : 'Complete ' + tasks[step]}
        action={advance({ step })} style={{ backgroundColor: '#165BCC', borderRadius: 18,
          alignItems: 'center', justifyContent: 'center', height: 36 }}>
        <Text style={{ color: '#FFFFFF', fontSize: 15, fontFamily: bold }}>{done ? 'Start again' : 'Done'}</Text>
      </Button>
    </View>
  );
}
