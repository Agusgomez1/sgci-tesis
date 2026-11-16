const { withAndroidManifest, withDangerousMod, withAppBuildGradle } = require('expo/config-plugins');
const { readFile, writeFile, mkdir } = require('node:fs/promises');
const { join } = require('node:path');

module.exports = (config, { caFile }) => {
  config = withAppBuildGradle(config, mod => {
    const marker = '// SGCI: keep C++ object paths within Windows tool limits.';
    if (!mod.modResults.contents.includes(marker)) {
      if (mod.modResults.language !== 'groovy' || !mod.modResults.contents.includes('defaultConfig {')) throw new Error('Plantilla Android no compatible con la demostración.');
      mod.modResults.contents = mod.modResults.contents.replace('defaultConfig {', `defaultConfig {
        ${marker}
        externalNativeBuild { cmake { arguments "-DCMAKE_OBJECT_PATH_MAX=240" } }`);
    }
    return mod;
  });
  config = withAndroidManifest(config, mod => {
    const app = mod.modResults.manifest.application[0].$;
    app['android:networkSecurityConfig'] = '@xml/sgci_demo_network_security';
    app['android:usesCleartextTraffic'] = 'false';
    return mod;
  });
  return withDangerousMod(config, ['android', async mod => {
    const res = join(mod.modRequest.platformProjectRoot, 'app/src/main/res');
    await mkdir(join(res, 'raw'), { recursive: true }); await mkdir(join(res, 'xml'), { recursive: true });
    await writeFile(join(res, 'raw/sgci_demo_ca.crt'), await readFile(caFile));
    await writeFile(join(res, 'xml/sgci_demo_network_security.xml'), `<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
  <base-config cleartextTrafficPermitted="false"><trust-anchors><certificates src="system" /></trust-anchors></base-config>
  <domain-config cleartextTrafficPermitted="false">
    <domain includeSubdomains="false">localhost</domain><domain includeSubdomains="false">127.0.0.1</domain><domain includeSubdomains="false">10.0.2.2</domain>
    <trust-anchors><certificates src="@raw/sgci_demo_ca" /></trust-anchors>
  </domain-config>
</network-security-config>
`);
    return mod;
  }]);
};
