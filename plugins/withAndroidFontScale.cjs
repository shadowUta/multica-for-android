const { AndroidConfig, withAndroidManifest } = require('expo/config-plugins');

module.exports = function withAndroidFontScale(config) {
  return withAndroidManifest(config, (mod) => {
    const activity = AndroidConfig.Manifest.getMainActivityOrThrow(mod.modResults);
    const changes = activity.$['android:configChanges']?.split('|') ?? [];
    // Let the mounted React tree respond to font scale without losing its active route.
    if (!changes.includes('fontScale')) {
      activity.$['android:configChanges'] = [...changes, 'fontScale'].join('|');
    }
    return mod;
  });
};
