// In-app widget preview. This is the new equivalent of the old bare example's
// `ContentView.swift` / `MainActivity`: it draws the home-screen widgets right
// inside the host app so you can iterate on them without placing a real widget.
//
// It runs the SAME headless render the native widget host runs — `renderWidgetOnce`
// turns a widget React element into a plain serialized node tree — and then maps
// that tree to real React Native components. Because it's pure JS (no native
// module, no Hermes extension), the preview works in any build, including Expo Go.
//
// Faithfulness: the serializer already resolves colors to canonical `rgba(...)`
// and keeps the flexbox layout keys untouched, both of which RN consumes directly,
// so the preview lays out with RN's own Yoga — the same engine the device uses.
import type { ReactElement, ReactNode } from 'react';
import { useEffect, useState } from 'react';
import {
  Image,
  Linking,
  Pressable,
  StyleSheet,
  Switch,
  Text,
  View,
} from 'react-native';
import type {
  ImageSourcePropType,
  ImageStyle,
  StyleProp,
  TextStyle,
  ViewStyle,
} from 'react-native';
import {
  renderWidgetOnce,
  type ActionDescriptor,
  type SerializedNode,
} from '@appsent-co/react-native-widget';

/** How the preview reacts to interactive nodes (Button/Toggle taps). The native
 *  host fires a one-shot Hermes action; here we hand the descriptor back so the
 *  screen can run it through `invokeAction` and re-render. */
export interface WidgetInteraction {
  onAction?: (action: ActionDescriptor) => void;
}

/** Normalize a widget `Image` source to what RN's <Image> accepts. In the app's
 *  Metro graph `import logo from './logo.png'` is an asset module (a number); a
 *  data-URI/remote source is `{ uri }`; a bare string normalizes to `{ uri }`. */
function imageSource(source: unknown): ImageSourcePropType {
  if (typeof source === 'string') return { uri: source };
  return source as ImageSourcePropType;
}

/** Self-ticking clock leaf, mirroring the native `Timer` view (SwiftUI
 *  `Text(timerInterval:)` / Android `Chronometer`). */
function WidgetTimer({
  to,
  from,
  style,
}: {
  to?: number;
  from?: number;
  style?: StyleProp<TextStyle>;
}): ReactElement {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  const ms =
    typeof to === 'number' ? to - now : typeof from === 'number' ? now - from : 0;
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  const label = h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
  return <Text style={style}>{label}</Text>;
}

/** Recursively map one serialized node to its RN equivalent.
 *  - `inText` tracks whether we're inside a <Text>: raw text nodes are valid
 *    children there, but elsewhere must be wrapped so RN doesn't throw.
 *  - `extraStyle` is merged onto this node only (used to make a widget's root
 *    fill the cell, the way the OS gives a real widget the whole cell). */
function renderNode(
  node: SerializedNode,
  key: string,
  inText: boolean,
  interaction?: WidgetInteraction,
  extraStyle?: StyleProp<ViewStyle>,
): ReactNode {
  if (node.kind === 'text') {
    return inText ? node.text : <Text key={key}>{node.text}</Text>;
  }

  const base = node.props.style as StyleProp<ViewStyle & TextStyle & ImageStyle>;
  const style = (extraStyle ? [extraStyle, base] : base) as StyleProp<
    ViewStyle & TextStyle & ImageStyle
  >;
  const accessibilityLabel = node.props.accessibilityLabel as string | undefined;
  const action = node.props.action as ActionDescriptor | undefined;
  const renderChildren = (within: boolean): ReactNode[] =>
    node.children.map((child, i) =>
      renderNode(child, `${key}.${i}`, within, interaction),
    );

  switch (node.type) {
    case 'Text':
      return (
        <Text key={key} numberOfLines={node.props.numberOfLines as number | undefined} style={style as StyleProp<TextStyle>}>
          {renderChildren(true)}
        </Text>
      );

    case 'Image':
      return (
        <Image
          accessibilityLabel={accessibilityLabel}
          key={key}
          style={style as StyleProp<ImageStyle>}
          source={imageSource(node.props.source)}
          resizeMode={
            (node.props.resizeMode as 'cover' | 'contain' | 'stretch' | 'center') ??
            'cover'
          }
        />
      );

    case 'Timer':
      return (
        <WidgetTimer
          key={key}
          style={style as StyleProp<TextStyle>}
          to={node.props.to as number | undefined}
          from={node.props.from as number | undefined}
        />
      );

    case 'Toggle':
      return (
        <Switch
          key={key}
          value={Boolean(node.props.value)}
          onValueChange={(value) =>
            action &&
            interaction?.onAction?.({
              ...action,
              params: { ...action.params, value },
            })
          }
        />
      );

    case 'Button':
      return action ? (
        <Pressable
          accessibilityLabel={accessibilityLabel}
          key={key}
          style={style as StyleProp<ViewStyle>}
          onPress={() => interaction?.onAction?.(action)}
        >
          {renderChildren(false)}
        </Pressable>
      ) : (
        <View key={key} style={style as StyleProp<ViewStyle>}>
          {renderChildren(false)}
        </View>
      );

    case 'Link': {
      const url = node.props.url as string | undefined;
      return (
        <Pressable
          accessibilityLabel={accessibilityLabel}
          key={key}
          style={style as StyleProp<ViewStyle>}
          onPress={() => {
            if (url) Linking.openURL(url).catch(() => {});
          }}
        >
          {renderChildren(false)}
        </Pressable>
      );
    }

    case 'View':
    default:
      if (typeof node.props.widgetURL === 'string') {
        const url = node.props.widgetURL;
        return (
          <Pressable key={key} accessibilityLabel={accessibilityLabel}
            style={style as StyleProp<ViewStyle>} onPress={() => Linking.openURL(url)}>
            {renderChildren(false)}
          </Pressable>
        );
      }
      return (
        <View key={key} accessibilityLabel={accessibilityLabel} style={style as StyleProp<ViewStyle>}>
          {renderChildren(false)}
        </View>
      );
  }
}

export interface WidgetPreviewProps {
  /** The widget element to render, e.g. `<SampleWidget greeting="Hi" />`. */
  element: ReactElement;
  /** Cell size (dp). Defaults to a representative `systemMedium` widget. */
  width?: number;
  height?: number;
  interaction?: WidgetInteraction;
}

/** Renders one widget at a fixed cell size, clipped to a rounded card. */
export function WidgetPreview({
  element,
  width = 329,
  height = 155,
  interaction,
}: WidgetPreviewProps): ReactElement {
  // The exact headless render the native host runs: React → serialized tree.
  const tree = renderWidgetOnce(element);
  return (
    <View style={[styles.card, { width, height }]}>
      {tree.map((node, i) =>
        // Force each root to fill the cell, mirroring how the OS hands a real
        // widget the whole cell so its background paints the full area.
        renderNode(node, String(i), false, interaction, styles.fill),
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: 22,
    overflow: 'hidden',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(148,163,184,0.45)',
    backgroundColor: '#020617',
  },
  fill: { flex: 1 },
});
