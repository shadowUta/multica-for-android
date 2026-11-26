const { withMainApplication } = require('expo/config-plugins');

const marker = 'super.onCreate()';
const guard = [
  'com.facebook.react.modules.websocket.WebSocketModule.setCustomClientBuilder { builder ->',
  '  builder.followRedirects(false).followSslRedirects(false)',
  '}',
].join('\n    ');

module.exports = function withSafeWebSocket(config) {
  return withMainApplication(config, (mod) => {
    if (mod.modResults.language !== 'kt' || !mod.modResults.contents.includes(marker)) {
      throw new Error('Cannot configure Android WebSocket redirects in MainApplication');
    }
    // React Native exposes the connected protocol to JS, but not the final URL.
    // Refuse redirects before a Multica token can be sent in an auth frame.
    if (!mod.modResults.contents.includes(guard)) {
      mod.modResults.contents = mod.modResults.contents.replace(marker, marker + '\n    ' + guard);
    }
    return mod;
  });
};
