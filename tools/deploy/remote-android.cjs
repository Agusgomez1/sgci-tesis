const { withAndroidManifest, withAppBuildGradle } = require('expo/config-plugins');

module.exports = config => {
  config = withAndroidManifest(config, mod => {
    const app = mod.modResults.manifest.application[0].$;
    if (app['android:networkSecurityConfig']) throw new Error('No se permite una CA o configuración TLS personalizada.');
    app['android:usesCleartextTraffic'] = 'false';
    return mod;
  });
  return withAppBuildGradle(config, mod => {
    let content = mod.modResults.contents;
    if (mod.modResults.language !== 'groovy' || !content.includes('defaultConfig {')) throw new Error('Plantilla Gradle no compatible.');
    const release = /(release\s*\{[\s\S]*?)signingConfig signingConfigs.debug/;
    if (!release.test(content)) throw new Error('Revisar firma release de la plantilla Gradle.');
    // Never distribute a release signed with the public template debug key.
    content = content.replace(release, '$1signingConfig null');
    content = content.replace('defaultConfig {', `defaultConfig {
        externalNativeBuild { cmake { arguments "-DCMAKE_OBJECT_PATH_MAX=240" } }`);
    mod.modResults.contents = content;
    return mod;
  });
};
