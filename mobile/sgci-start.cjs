const { withAndroidStyles, withDangerousMod } = require('expo/config-plugins');
const { writeFile } = require('node:fs/promises');
const { join } = require('node:path');

// Reuse the generated launcher artwork on the window shown before React mounts.
module.exports = config => {
  config = withAndroidStyles(config, mod => {
    const theme = mod.modResults.resources.style.find(s => s.$.name === 'Theme.App.SplashScreen');
    const background = theme?.item?.find(i => i.$.name === 'android:windowBackground');
    if (!background) throw new Error('Revisar el tema de inicio de la plantilla Android.');
    background._ = '@drawable/sgci_start';
    return mod;
  });
  return withDangerousMod(config, ['android', async mod => {
    const path = join(mod.modRequest.platformProjectRoot, 'app/src/main/res/drawable/sgci_start.xml');
    await writeFile(path, `<layer-list xmlns:android="http://schemas.android.com/apk/res/android">
  <item android:drawable="@color/iconBackground" />
  <item android:gravity="center" android:width="96dp" android:height="96dp" android:drawable="@mipmap/ic_launcher" />
</layer-list>`);
    return mod;
  }]);
};
