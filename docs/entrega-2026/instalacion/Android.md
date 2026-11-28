> **Acceso vigente:** [despliegue remoto del 28/11/2026](Remoto.md). La guía siguiente conserva la instalación local y los resultados históricos del corte del 27/11/2026.

# Aplicación Android de consulta

Versión del código 79c83e87a747a0d04eb9cbd057187341b4f7682f. Prepará primero la [instalación Web](Web.md). Web y Android deben usar la misma base a través de la API. La app ofrece sesión y lecturas por rol. Para verificar solo el empaquetado JavaScript desde la raíz:

```powershell
npm.cmd --prefix mobile ci
$env:EXPO_PUBLIC_API_URL='https://10.0.2.2:3443/api'
npm.cmd --prefix mobile run build
```

El corte produjo el bundle Hermes correctamente. Para instalar en emulador, construí el APK de tu instalación con la CA pública recién generada; las claves privadas quedan en la computadora. El siguiente procedimiento requiere un SDK y licencias ya disponibles.

Instalar [Android Studio/SDK oficiales](https://developer.android.com/studio), **JDK 21**, Platform/Build Tools **37**, NDK **27.1.12297006**, CMake **3.22.1**, emulador acelerado e imagen **Android 16 API 36.1 x86_64**. Aceptar personalmente las licencias. Crear en Device Manager un AVD exclusivo, por ejemplo `SGCI_Evaluacion`, sin cuentas personales. La primera compilación requiere Internet y puede demorar considerablemente.

Usar checkout físico de hasta 22 caracteres (`C:\sgci`), copia nueva `.local/a` y caché Gradle propia corta. No usar `subst`, junctions ni compartir el APK anterior: incorpora otra CA/URL. Desde la raíz, con API iniciada:

```powershell
npm.cmd --prefix mobile ci --no-audit --no-fund
if ($LASTEXITCODE -ne 0) { throw 'Falló instalación Mobile' }
$env:JAVA_HOME = 'C:\Program Files\Android\Android Studio\jbr' # comprobar que sea JDK 21; ajustar
$env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"
$env:GRADLE_USER_HOME = 'C:\sgci-gradle' # nuevo, exclusivo de esta instalación
$env:SGCI_DEMO_CA_FILE = Join-Path (Get-Location) '.local/presentation/pki/ca.crt'
$env:EXPO_PUBLIC_API_URL = 'https://10.0.2.2:3443/api' # mismo puerto de prepare
$env:CI = 'true'
$env:EXPO_NO_TELEMETRY = '1'
node tools/demo/android-project.mjs .local/a
if ($LASTEXITCODE -ne 0) { throw 'Falló copia Android' }
node mobile/node_modules/expo/bin/cli prebuild .local/a --platform android --no-install --skip-dependency-update react,react-native
if ($LASTEXITCODE -ne 0) { throw 'Falló prebuild' }
Push-Location .local/a/android
try {
  .\gradlew.bat :app:assembleRelease -PreactNativeArchitectures=x86_64 --no-daemon
  if ($LASTEXITCODE -ne 0) { throw 'Falló APK; conservar logs' }
} finally { Pop-Location }
```

No repetir `android-project` sobre una copia existente. Para recompilar esa misma instalación, conservarla y ejecutar el build correspondiente. Si cambian CA, puerto o URL, volver a definir las variables propias y ejecutar **prebuild antes de Gradle**: la CA se copia al recurso nativo durante prebuild. Una nueva instalación requiere su propia copia nativa y APK. No omitir TLS. La app es `ar.edu.davinci.sgci.demo`, con firma de desarrollo, solo para demostración.

Iniciar únicamente el AVD propio desde Device Manager. Usar `adb devices` para elegir su serial; sustituir el ejemplo antes de ejecutar:

```powershell
& "$env:ANDROID_HOME/platform-tools/adb.exe" devices
$env:ANDROID_SERIAL = 'emulator-5554' # verificar que corresponde al AVD propio
& "$env:ANDROID_HOME/platform-tools/adb.exe" -s $env:ANDROID_SERIAL shell wm size 1080x2400
& "$env:ANDROID_HOME/platform-tools/adb.exe" -s $env:ANDROID_SERIAL shell wm density 480
& "$env:ANDROID_HOME/platform-tools/adb.exe" -s $env:ANDROID_SERIAL install .local/a/android/app/build/outputs/apk/release/app-release.apk
if ($LASTEXITCODE -ne 0) { throw 'Falló instalación APK' }
& "$env:ANDROID_HOME/platform-tools/adb.exe" -s $env:ANDROID_SERIAL shell am start -n ar.edu.davinci.sgci.demo/.MainActivity
```

Ingresar personalmente con admin.demo o caja.demo de la instalación Web propia. `10.0.2.2` conecta el emulador a esta notebook/PC; no sirve como dirección de un teléfono. No abrir la API a LAN. Al terminar: Volver a mi cuenta → Cerrar sesión, verificar Iniciar sesión, detener el AVD propio desde Device Manager y ejecutar `session.ps1 Stop`.

## Verificación del corte

En una instalación académica aislada se compiló un APK nuevo del corte con Gradle en modo release. Se verificaron su firma APK v2, el identificador `ar.edu.davinci.sgci.demo`, la arquitectura x86_64 y la inclusión de la CA pública de esa instalación. El binario corresponde a su API HTTPS en el puerto 3459. La receta anterior usa el puerto predeterminado 3443. Para reproducirla, elegí el mismo puerto en Web, el certificado y la URL de Android.

En el emulador Android 16 (API 36), la instalación y el arranque en frío fueron satisfactorios. Web creó y releyó el producto ficticio `A105-REV-01`. Con la misma cuenta de prueba, el APK mostró su código, nombre, precio ARS 123,45, stock 0 y stock mínimo 2. Al cerrar sesión y volver a abrir la app se exigió el ingreso.

SHA-256 del APK comprobado: `3516e4ac110f088543f153bd9c636de49fd1280320b6e130952b6d1c4df50544`.

## Distribución

El binario se conserva como evidencia local. Cada instalación genera su propia CA y de ella depende la confianza de este APK. Para evaluar el proyecto en otra PC, usá la receta de esta guía con su CA pública y su emulador. La entrega no incluye claves privadas, un APK para teléfonos físicos ni una URL pública de descarga.
