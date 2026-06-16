import { View, Text, Image } from '@appsent-co/react-native-widget';

// Proves the headline feature: a standard JS image import. The esbuild plugin
// (wired into bundleOptions) inlines ./assets/logo.png as a data URI at bundle
// time, so `logo` is the source OBJECT { uri:'data:image/png;base64,…',
// width, height, scale } — no native asset catalog, no runtime fetch. The same
// inlined bundle paints on Android (RemoteViews) and iOS (WidgetKit).
import logo from './assets/logo.png';

/**
 * Shows the imported PNG. Display size is pinned by style (48x48 dp); without
 * it the basis would be the intrinsic size (width/scale x height/scale = 16x16).
 * resizeMode defaults to 'cover'; pass e.g. resizeMode="contain" to letterbox.
 */
export function LogoWidget() {
  return (
    <View style={{ padding: 16, alignItems: 'center', backgroundColor: '#0F172A' }}>
      <Text style={{ fontSize: 16, color: '#F8FAFC', paddingBottom: 8 }}>
        Imported logo
      </Text>
      <Image source={logo} style={{ width: 48, height: 48 }} />
    </View>
  );
}
