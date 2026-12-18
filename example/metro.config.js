// Expo discovers the pnpm workspace automatically.
const { getDefaultConfig } = require('expo/metro-config');
const { withWidget } = require('@appsent-co/react-native-widget/metro');

module.exports = withWidget(getDefaultConfig(__dirname));
