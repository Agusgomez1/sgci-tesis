const { getDefaultConfig } = require('expo/metro-config');

// Use Expo's supported RN fetch opt-out consistently in development and export.
// The default Expo fetch produced intermittent JSON read failures on Android.
process.env.EXPO_PUBLIC_USE_RN_FETCH = '1';
module.exports = getDefaultConfig(__dirname);
