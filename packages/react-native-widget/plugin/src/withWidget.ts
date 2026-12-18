import type { ConfigPlugin } from '@expo/config-plugins';
import { withWidgetAndroid } from './android';
import { withWidgetIOS } from './ios';
import { normalizeOpts, type WithWidgetProps } from './options';

export {
  copyAndroidPreviewImage, drawableExists, kotlinString, providerTemplateValues,
  reconcileConfigureActivity, reconcilePreviewImage, renderAndroidWidgetProvider,
} from './android';
export { patchRootGradleKotlinSerialization } from './androidLinking';
export { raisePodfilePlatform, xmlEscape } from './ios';
export {
  normalizeOpts, resolveIosWidgets, type WidgetFamily, type WidgetConfigParam,
  type WidgetSpec, type WithWidgetProps,
} from './options';
export { renderIosWidgetBundle } from './swift';

const withWidget: ConfigPlugin<WithWidgetProps | void> = (config, props) => {
  const opts = normalizeOpts(props ?? undefined, config);
  config = withWidgetIOS(config, opts);
  return withWidgetAndroid(config, opts);
};

export default withWidget;
