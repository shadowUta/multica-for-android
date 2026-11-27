const { copyFileSync, mkdirSync } = require('node:fs');
const { join } = require('node:path');
const { withDangerousMod } = require('expo/config-plugins');

const notices = [
  'lucide-react-native', 'react-native-svg', 'css-select', 'css-tree', 'css-what',
  'dom-serializer', 'domelementtype', 'domhandler', 'domutils', 'entities', 'mdn-data',
  'nth-check', 'warn-once', 'css-tree/node_modules/source-map',
];

module.exports = function withIconNotices(config) {
  return withDangerousMod(config, ['android', (mod) => {
    const { projectRoot, platformProjectRoot } = mod.modRequest;
    const destination = join(platformProjectRoot, 'app', 'src', 'main', 'assets', 'icon-notices');
    mkdirSync(destination, { recursive: true });
    for (const name of notices) {
      copyFileSync(join(projectRoot, 'node_modules', name, 'LICENSE'), join(destination, name.replaceAll('/', '-') + '.txt'));
    }
    // boolbase publishes its license identifier and author in its package metadata.
    copyFileSync(join(projectRoot, 'node_modules', 'boolbase', 'package.json'), join(destination, 'boolbase.json'));
    return mod;
  }]);
};
