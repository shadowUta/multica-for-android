const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);
config.resolver.resolveRequest = (context, moduleName, platform) => {
  // lib0's legacy React Native WebCrypto adapter expects a separate native module.
  // Yjs needs secure random client IDs; Expo already provides that implementation.
  const name = platform === 'android' && moduleName === 'lib0/webcrypto' ? 'expo-crypto' : moduleName;
  return context.resolveRequest(context, name, platform);
};
module.exports = config;
