# Mobile SGCI

## Corte del 27 de noviembre de 2026

Versión de producto `79c83e87a747a0d04eb9cbd057187341b4f7682f`. [Instalación vigente](../docs/entrega-2026/instalacion/Android.md) · [Documentación académica](../docs/entrega-2026/README.md). Efectivo operativo. Adaptadores y conciliación externos preparados localmente con cobros bloqueados. Fiscalidad en desarrollo. La guía vigente utiliza una instalación aislada y las 22 migraciones.

## Antecedentes de la entrega anterior

Las instrucciones, conteos y resultados siguientes pertenecen a la entrega anterior. Para instalar la versión actual, usar la guía vigente enlazada arriba.

Cliente Android con React Native + Expo conectado al backend compartido. Permite ingreso, verificación de sesión y cierre para Administrador/Cajero, además de consultar productos, disponibilidad y ventas. El Administrador también consulta gastos, resumen por período y bajo stock. No mantiene una base comercial local ni ofrece escrituras comerciales.

## Elegir el recorrido de instalación

Para una primera instalación reproducible, comenzar por [el checkout y las dependencias](../README.md#instalación-desde-un-checkout-limpio), preparar la API/Web/PostgreSQL y continuar con [el APK de demostración HTTPS](#paquete-android-para-demostración-https). Ese paquete funciona sin Metro, comparte backend y cuentas con Web, y valida la CA local únicamente dentro de la aplicación. No instalar esa CA en Android ni Windows a nivel del sistema.

## Instalación y ejecución

Requisitos: Node 24.15 o posterior de la rama 24, npm 11, Android Studio con SDK/emulador y un AVD Android. Preparar PostgreSQL, migraciones y la cuenta inicial según [backend/README.md](../backend/README.md), y arrancar ese backend. Los contratos y permisos están en [backend/AUTH.md](../backend/AUTH.md).

Desde la raíz:

```powershell
cd mobile
npm ci
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
# Ajustar EXPO_PUBLIC_API_URL antes de iniciar Expo.
npm run android
```

Iniciar previamente el AVD desde Android Studio y configurar `ANDROID_HOME` con la carpeta real del SDK; `platform-tools` debe estar accesible. Expo CLI instala/abre Expo Go compatible con SDK 58 y carga el proyecto, sin requerir una cuenta Expo. Si existen varios dispositivos, seleccionar el de pruebas. Para conectar por loopback se puede usar `npx expo start --localhost --port 8084 --android`; Expo configura el reenvío ADB del puerto de Metro. Si el primer arranque del AVD todavía no responde, esperar a que Android termine de iniciar y repetir el comando.

En el emulador Android, `10.0.2.2` llega al loopback de la computadora. El ejemplo `http://10.0.2.2:3000/api` supone el backend local en 3000. La API debe terminar en `/api`, sin credenciales, query ni fragmento. HTTP se acepta solo en desarrollo para `10.0.2.2`, `localhost` y `127.0.0.1`; el bundle de producción exige HTTPS. Cambiar la configuración requiere recargar el bundle. Una dirección inválida muestra «Acceso sin configurar» y no permite ingresar.

`EXPO_PUBLIC_API_URL` es información pública incorporada al cliente. Nunca colocar PG*, contraseñas, tokens de proveedores ni claves privadas en variables `EXPO_PUBLIC_*`. Solo el backend se conecta a PostgreSQL.

Metro fija `EXPO_PUBLIC_USE_RN_FETCH=1`, la [opción oficial de Expo](https://docs.expo.dev/versions/latest/sdk/expo/#fetch-api) para conservar el transporte de React Native. El cliente lee el cuerpo como texto y analiza JSON explícitamente antes de validar el contrato. La configuración se aplica tanto al desarrollo como a la exportación; un cuerpo vacío/inválido no acredita acceso ni provoca un reintento automático del ingreso.

## Sesión y almacenamiento

La API asigna el canal MOBILE y devuelve un Bearer opaco. Se guarda únicamente ese token y la intención de cierre con [Expo SecureStore](https://docs.expo.dev/versions/latest/sdk/securestore/): en Android utiliza preferencias cifradas y Android Keystore. No se usa AsyncStorage ni se persisten contraseña, perfil o datos comerciales. La clave distingue cada dirección de API; cambiar de servidor no reenvía la credencial anterior. El proyecto deshabilita backups Android y configura el plugin de SecureStore para el empaquetado nativo.

Al iniciar, volver al primer plano o pulsar «Verificar sesión», se consulta al servidor. La identidad se oculta durante esa consulta, ante una falla de transporte y al pasar a segundo plano. No hay polling que prolongue una sesión sin actividad. El backend mantiene la autoridad sobre rol, canal, vigencia y revocación; su política está en AUTH.md. Un temporizador local oculta la vista al alcanzar el máximo recibido o 30 minutos desde la última comprobación, sin acreditar por sí mismo una revocación remota.

Cerrar guarda primero la intención y llama al logout real. Una falla conserva la credencial exclusivamente para reintentar; no informa éxito ni restaura la identidad al reiniciar. Solo una confirmación 204 o una sesión ya inválida (401) permite borrar la credencial. Una falla de almacenamiento impide acreditar acceso. Si se pierde la respuesta de ingreso, no se declara una sesión iniciada; el eventual token desconocido queda sujeto al vencimiento del servidor.

SecureStore reduce la exposición del token en reposo, sin acreditar resistencia frente a un dispositivo comprometido. La ejecución en Expo Go verifica el módulo nativo disponible en ese contenedor; la configuración de un APK propio debe volver a comprobarse al prepararlo. Los permisos comerciales se aplican en backend, no mediante botones ocultos.

## Verificaciones reproducibles

```powershell
npm test
npm run lint
npm run typecheck
npx expo install --check
npm audit
# URL de muestra solo para validar la exportación; no es un servicio desplegado.
$env:EXPO_PUBLIC_API_URL='https://sgci.example.invalid/api'
npm run build
Remove-Item Env:EXPO_PUBLIC_API_URL
```

`build` exporta el bundle Hermes Android y metadatos en `dist/`; no genera un APK firmado. Las pruebas unitarias no necesitan servicios y cubren contratos, configuración, timeout, credenciales, respuestas tardías, almacenamiento fallido, vencimiento local y recuperación del cierre.

### Recorridos nativos

Requieren Python 3, ADB, Expo Go 58, Metro en 8084 y el backend de pruebas en 3188. Usar un emulador exclusivo y una **base PostgreSQL desechable** `sgci_*test`, con propietario y rol HTTP distintos, ambos con CONNECT, preparados según el README backend. Nunca ejecutar sobre datos de trabajo: el preparador migra, vacía gastos/devoluciones/ventas/revisiones/renglones/pagos/productos/ajustes/movimientos, borra sesiones, contadores y usuarios de esa base, y crea cuentas sintéticas con contraseña aleatoria. No compartirla durante la ejecución.

Crear `.env.test` privado a partir de [.env.test.example](.env.test.example): PG* identifica al rol HTTP restringido; `SGCI_E2E_DB_USER`/`SGCI_E2E_DB_PASSWORD`, al propietario. Conservar `NODE_ENV=test` y `SGCI_TEST_ALLOW_RESET=yes`. Instalar previamente las dependencias backend. Para preparar las migraciones antes de arrancar el servidor, desde `mobile/`:

```powershell
$null = node --env-file=.env.test tests/database.mjs prepare
node --env-file=.env.test ../backend/src/server.ts
```

En otra terminal, configurar `.env` con `EXPO_PUBLIC_API_URL=http://10.0.2.2:3189/api` y ejecutar Metro. El puerto 3189 corresponde al proxy de fallos que inicia la suite; reenvía al backend real en 3188. No es parte de la aplicación ni simula decisiones de autenticación. En una tercera terminal, desde `mobile/`, con `ANDROID_HOME` y el serial del emulador:

```powershell
$env:ANDROID_SERIAL='emulator-5560' # Adaptar al dispositivo de pruebas.
adb -s $env:ANDROID_SERIAL shell wm size 720x1600
adb -s $env:ANDROID_SERIAL shell wm density 320
npm run test:android
```

720×1600 px a 320 dpi equivalen a 360×800 dp. La suite prepara las cuentas, opera los controles nativos mediante ADB/UI Automator y reinicia Expo Go para comprobar SecureStore. Cambia fechas/activación directamente en la base desechable para probar vencimiento y revocación. Interrumpe el transporte o descarta la respuesta después de un logout real para probar incertidumbre y reintento. Incluye solicitudes HTTP directas: ausencia de sesión, permisos del Administrador MOBILE sobre Cajeros y token revocado. No imprime credenciales; capturas e informe sanitizado quedan en `test-results/`, excluido de Git. Al terminar, restaurar la URL local normal si se continúa desarrollo sin el proxy de pruebas.

## Entorno y límites

Dependencias principales fijadas: Expo 58.0.23, React Native 0.88.1, React 19.3.0, SecureStore 58.0.2 y safe-area-context 5.11.1. `glob` se fija transitivamente en 14.0.4 para corregir [GHSA-3g3m-2fjr-6pw4](https://github.com/advisories/GHSA-3g3m-2fjr-6pw4); `minimatch` conserva la versión 11.0.1 utilizada en el repositorio.

## Productos y disponibilidad

Cada detalle y cambio de página consulta al servidor. «Actualizar consulta» vuelve a leer la vista actual; «Catálogo» o «Primera página» reinician el listado. Los resultados muestran la hora de lectura, sin prometer actualización automática. Durante una nueva consulta se retiran los datos anteriores. Un error muestra «Lectura no actualizada» y permite reintentar; no presenta un saldo previo como actual ni conserva una copia comercial en almacenamiento. Respuestas inválidas, 403, 404 y fallos de conexión se distinguen del listado vacío. Los precios se formatean desde texto decimal, sin redondear mediante `Number`.

Las consultas usan el Bearer privado de la sesión verificada. Un 401 retira la vista y vuelve a verificar la sesión con el servidor. Al cerrar, pasar a segundo plano, vencer la vista local o cambiar de consulta se descartan respuestas tardías. El backend sigue autorizando cada solicitud, aunque se invoque directamente una ruta ausente de la interfaz.

### Prueba compartida con Web

Ejecutar primero `npm run test:android` y luego `npm run test:android:products`, nunca simultáneamente. La segunda suite reutiliza la base desechable y los puertos anteriores, prepara 102 productos sintéticos y requiere además dependencias Web instaladas y Chrome. En otra terminal, desde `web/`, iniciar la Web existente contra el mismo backend:

```powershell
$env:SGCI_API_PROXY_TARGET='http://127.0.0.1:3188'
$env:CI='1'
npm run dev
```

Desde `mobile/`, con `ANDROID_HOME`/`ANDROID_SERIAL` configurados y Metro usando `http://10.0.2.2:3189/api`:

```powershell
npm run test:android:products
```

La suite confirma un ajuste real desde la UI Web con Playwright y vuelve a consultar ese mismo producto en Android. También prueba ambos roles, paginación, inactivos, cero/igualdad con mínimo, vacíos, revocación y escrituras MOBILE denegadas sin cambios en PostgreSQL. El proxy induce fallos de transporte, contrato inválido, 403 y 503 identificados como pruebas controladas; no simula decisiones comerciales. `products-android.json`, `products-transport.json` y capturas quedan en `test-results/` ignorado por Git. El ingreso de prueba verifica el foco y oculta el teclado antes de cambiar de campo para evitar pulsaciones sobre controles tapados.

### Android sin Android Studio

También puede prepararse un entorno local con [Command-line Tools oficiales](https://developer.android.com/studio#command-tools), [OpenJDK](https://learn.microsoft.com/en-us/java/openjdk/download), `platform-tools`, `emulator` y la imagen `system-images;android-36.1;google_apis;x86_64`. Seguir la instalación y licencias del [SDK Manager](https://developer.android.com/tools/sdkmanager). Configurar `JAVA_HOME`, `ANDROID_HOME` y, si se usa una ubicación aislada, `ANDROID_AVD_HOME` antes de crear/arrancar el AVD. Comprobar `emulator -accel-check`; en Windows se utiliza [Windows Hypervisor Platform](https://developer.android.com/studio/run/emulator-acceleration). Herramientas, AVD y descargas son locales y no se versionan.

Para esta preparación se utilizó `.local/` en la raíz del repositorio, con SDK, JDK y AVD independientes de los archivos publicables. El emulador puede ejecutarse sin ventana con `-no-window -no-audio -no-snapshot -gpu software`; ADB y las capturas permiten verificar los controles nativos igualmente. La configuración de 360×800 dp sigue siendo la indicada arriba.

## Ventas y detalle histórico

Todas las solicitudes comerciales Mobile son GET autenticados, con los permisos del backend. No hay controles para preparar, cobrar, cancelar, confirmar ni emitir comprobantes. Cada actualización retira la lectura anterior; errores de conexión/contrato/HTTP se distinguen de un resultado vacío y ofrecen reconsulta explícita. Un 401 vuelve al flujo de sesión existente. No se guardan ventas en disco ni se consultan proveedores externos. «Consultado a las» indica la lectura local en horario de Buenos Aires y formato de 24 horas, sin prometer actualización automática.

### Recorrido compartido de ventas

Con el entorno nativo y la Web configurados como en [Prueba compartida con Web](#prueba-compartida-con-web), ejecutar las suites secuencialmente sobre la misma base exclusiva:

```powershell
npm run test:android
npm run test:android:products
npm run test:android:sales
```

Cada suite reinicia los datos sintéticos. La de ventas prepara 102 productos; crea y cobra una venta desde la UI Web y consulta esa venta en Android. Incluye permisos directos MOBILE, cambios de producto/usuario, paginación, revisión reemplazada, cancelación y resolución con la API WEB real. Los escenarios masivos y cambios de disponibilidad se preparan directamente en la base desechable; los fallos de transporte/JSON/403/503 se inyectan mediante el proxy de pruebas. No son resultados de integraciones externas. Comparar hashes de ventas, revisiones, renglones, pagos, productos y movimientos antes/después de lecturas y solicitudes rechazadas detecta efectos comerciales indebidos.

El informe `sales-android.json`, la traza sin credenciales `sales-transport.json` y capturas Android/Web quedan en `test-results/`, excluido de Git. La suite requiere también Chrome y las dependencias Web para operar su interfaz con Playwright; no modifica la configuración privada existente.

## Compatibilidad de lectura con cierres por devolución

## Consultas administrativas

Gastos permite elegir período por fecha del gasto y estado (todos, vigente o baja), consultar páginas de hasta 100 registros y abrir el detalle. Conserva importe, concepto, fecha y responsable originales, además de fecha y responsable de la baja. El detalle vuelve a leerse al abrirlo o actualizarlo. Actualizar el listado vuelve a la primera página.

Resumen muestra cantidad de ventas que siguen confirmadas, total vendido, gastos vigentes y diferencia ventas menos gastos, con ambos días incluidos en horario de Buenos Aires. Usa fecha de confirmación para ventas y fecha del gasto para gastos; no agrega ni recalcula en Mobile. Los decimales se presentan desde texto exacto, incluidos ceros, diferencias negativas y valores mayores que el entero seguro de JavaScript. La diferencia no representa ganancia contable. El período inicial abarca el mes actual hasta hoy. **Consultar bajo stock actual** abre la consulta existente de productos activos con saldo menor o igual al mínimo; es independiente de las fechas del resumen.

Editar filtros, iniciar una lectura o recibir un error retira los resultados anteriores. Una fecha inválida, fallo de conexión, respuesta inválida o rechazo HTTP no se presenta como listado vacío ni como total cero. Se permite reconsultar explícitamente. La sesión protege el Bearer y descarta respuestas tardías al cerrar, pasar a segundo plano o perder vigencia. Un 401 vuelve a verificar el acceso; no se persisten gastos ni agregados en el dispositivo.

### Recorrido administrativo compartido

Usar el entorno y la Web del apartado [Prueba compartida con Web](#prueba-compartida-con-web), con base exclusiva, backend 3188, Metro 8084, proxy de prueba 3189 y Android 360×800 dp. Ejecutar las suites secuencialmente: cada una reinicia sus datos. La suite administrativa utiliza Chrome 1366×768 y las dependencias Web existentes.

```powershell
npm run test:android:administration
```

El recorrido crea y da de baja un gasto desde la UI Web, consulta el mismo registro en Android y coteja los resúmenes con la UI Web y la API. Prepara una venta confirmada y otra pendiente mediante la API Web real, y 101 gastos históricos sintéticos directamente en la base desechable para comprobar paginación. Los errores de transporte, JSON, 403 y 503 del proxy son inyecciones controladas de pruebas. Las denegaciones por rol/canal se verifican adicionalmente contra el backend real, comparando hashes de las tablas comerciales antes y después. No se simulan pagos externos ni autorizaciones fiscales.

Los informes `administration-android.json`, `administration-transport.json` y capturas Android/Web quedan en `test-results/`, fuera de Git. El preparador compartido incluye los permisos SQL de gastos y elimina sus referencias antes de reiniciar usuarios. La automatización desplaza los controles de sesión que la navegación administrativa deja fuera de la primera pantalla.

## Paquete Android para demostración HTTPS

El [entorno local del backend](../backend/README.md#demostración-local-con-https) sirve la misma API a Web y Android. Expo Go no incorpora la configuración nativa del proyecto: para esta demostración generar un APK separado `ar.edu.davinci.sgci.demo`, nombre «SGCI Demo local». No alterar la confianza global de Android ni aceptar certificados inválidos.

Requisitos: Android Studio/JDK 21, Android SDK y emulador x86_64 con aceleración disponible; imagen Android 16 API 36.1. El prebuild actual solicita Platform/Build Tools 37, NDK 27.1.12297006 y CMake 3.22.1; Gradle descarga las herramientas faltantes según las licencias locales. Instalar previamente los requisitos por Android Studio si no están autorizadas sus descargas. En **Device Manager → Create Virtual Device**, crear un AVD exclusivo con imagen `Android 16 / API 36.1 / x86_64`; conservar su nombre para iniciarlo y no agregar cuentas personales ni datos comerciales. La primera compilación necesita Internet para dependencias; ninguna API local se publica.

En Windows, la ruta completa de los objetos C++ incluye el checkout, la copia nativa, `.cxx` y las rutas de cada dependencia. Una raíz corta por sí sola no alcanza si la copia queda en `.local/demo/android-project`. Usar una **ruta física de checkout de hasta 22 caracteres**, por ejemplo `D:\sgci`, la copia nueva `.local/a` y una caché Gradle dedicada de hasta 20 caracteres, por ejemplo `D:\sgci-gradle`. No usar `subst` ni enlaces para abreviar la raíz. Estos límites conservadores corresponden a este procedimiento y sus versiones; no prometen soporte para cualquier ruta o dependencia futura.

La caché Gradle se configura solo en esta terminal; no se editan `%USERPROFILE%\.gradle`, herramientas globales ni el registro. Elegir un directorio nuevo para la primera preparación. Una compilación posterior de esta misma instalación puede conservar su caché; los intentos fallidos y sus logs deben preservarse.

Desde la raíz física del checkout, con `npm ci` **finalizado correctamente** en Mobile y la PKI local ya preparada:

```powershell
$repo = (Get-Location).Path
$physicalRepo = node --print "require('node:fs').realpathSync('.')"
if ($LASTEXITCODE -ne 0 -or $repo -ine $physicalRepo -or $repo.Length -gt 22) {
    throw 'Usar un checkout físico nuevo y corto, sin alias ni enlaces'
}
$env:GRADLE_USER_HOME = 'D:\sgci-gradle' # directorio dedicado y corto; ajustar unidad
if ($env:GRADLE_USER_HOME.Length -gt 20) { throw 'Elegir una caché Gradle más corta' }
$demo = Join-Path $repo '.local/demo'
$env:SGCI_DEMO_CA_FILE = Join-Path $demo 'pki/ca.crt'
$env:EXPO_PUBLIC_API_URL = 'https://10.0.2.2:3443/api'
$env:JAVA_HOME = 'C:\Program Files\Android\Android Studio\jbr' # ajustar a la instalación
$env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"
$env:CI = 'true'
$env:EXPO_NO_TELEMETRY = '1'
node tools/demo/android-project.mjs .local/a
if ($LASTEXITCODE -ne 0) { throw 'Falló la copia Android' }
node mobile/node_modules/expo/bin/cli prebuild .local/a --platform android --no-install --skip-dependency-update react,react-native
if ($LASTEXITCODE -ne 0) { throw 'Falló prebuild' }
Push-Location .local/a/android
try {
    .\gradlew.bat :app:assembleRelease -PreactNativeArchitectures=x86_64 --no-daemon
    if ($LASTEXITCODE -ne 0) { throw 'Falló el build APK' }
}
finally { Pop-Location }
```

Ejecutar **prebuild desde la raíz**, pasando la copia como argumento: se observó un bloqueo de búsqueda de rutas de Expo en Windows al invocarlo desde la propia copia. La copia no incluye archivos `.env`; conserva intacto el checkout. El plugin existente conserva `CMAKE_OBJECT_PATH_MAX=240`. Al acortar también la copia nativa, CMake dispone de espacio para abreviar los objetos mediante hashes; esa opción no puede corregir por sí sola un prefijo demasiado largo. No cambiarla ni alterar el plugin TLS para superar un error de rutas. El build incorpora el bundle Hermes, no depende de Metro y usa la firma de desarrollo generada por la plantilla: solo para el emulador de demostración, no para distribución comercial ni una tienda.

Con `SGCI_DEMO_CA_FILE` se comprueba que el archivo es un certificado público CA vigente y que la URL es HTTPS local terminada en `/api`. El plugin incluye únicamente esa CA en `res/raw`, con confianza para `localhost`, `127.0.0.1` y `10.0.2.2` sin subdominios, y prohíbe texto plano. Conserva validación de cadena, nombre y vigencia. Sin la variable se mantiene la configuración normal de la aplicación; no se agrega la CA de demostración.

Si se define `ANDROID_EMULATOR_HOME` para aislar las herramientas, crear ese directorio antes del arranque (`New-Item -ItemType Directory -Path $env:ANDROID_EMULATOR_HOME -Force`). El emulador 37.2.13 no lo creó automáticamente y repitió un error al intentar crear `emu-last-feature-flags.protobuf.lock`. Esto no requiere modificar perfiles existentes.

Iniciar el AVD exclusivo desde Device Manager o `emulator -avd <nombre> -no-snapshot -gpu swiftshader_indirect`; seleccionar su serial con `adb devices`. Para automatización sin ventana agregar `-no-window -no-audio`. La alternativa `-gpu software` no inició OpenGLES en el entorno verificado; `swiftshader_indirect` sí. Instalar y abrir solo el paquete de demostración:

```powershell
$env:ANDROID_SERIAL = 'emulator-5564' # reemplazar por el serial del AVD exclusivo
& "$env:ANDROID_HOME/platform-tools/adb.exe" -s $env:ANDROID_SERIAL shell wm size 1080x2400
& "$env:ANDROID_HOME/platform-tools/adb.exe" -s $env:ANDROID_SERIAL shell wm density 480
& "$env:ANDROID_HOME/platform-tools/adb.exe" -s $env:ANDROID_SERIAL install .local/a/android/app/build/outputs/apk/release/app-release.apk
if ($LASTEXITCODE -ne 0) { throw 'Falló la instalación del APK' }
& "$env:ANDROID_HOME/platform-tools/adb.exe" -s $env:ANDROID_SERIAL shell am start -n ar.edu.davinci.sgci.demo/.MainActivity
```

Ingresar con las credenciales privadas de `config/administrator.env`. El producto creado en Web debe aparecer al consultar productos. `10.0.2.2` es la dirección especial del host del emulador; no usarla como dirección de un teléfono físico. No abrir el backend a la LAN como sustitución de esta configuración.

Para cerrar la sesión desde el catálogo, pulsar **Volver a mi cuenta**, desplazar la pantalla hasta **Cerrar sesión** y esperar **Iniciar sesión**. No confundir cerrar la ventana del emulador con revocar la sesión.

Con la evidencia Web generada, `SGCI_DEMO_TEST_ALLOW_RESET=yes` autoriza `python tools/demo/android-check.py .local/demo/config normal`: limpia únicamente los datos del paquete **de demostración**, ingresa y verifica el producto compartido mediante UI real. La variante `reject` se usa solo mientras un servidor TLS de prueba presenta un certificado inválido y debe mostrar error de conexión, sin ingreso. No prueba el catálogo completo ni sustituye las suites funcionales anteriores.

Para retirar esta confianza basta desinstalar `ar.edu.davinci.sgci.demo` del AVD exclusivo o dejar de usar ese AVD. No se instaló la CA en el almacén del sistema Android. Para renovar la CA, reconstruir e instalar un APK nuevo; jamás agregar una excepción TLS para conservar un paquete vencido.

```powershell
& "$env:ANDROID_HOME/platform-tools/adb.exe" -s $env:ANDROID_SERIAL uninstall ar.edu.davinci.sgci.demo
```

La desinstalación elimina la sesión y datos locales **de ese paquete**. Detener luego el AVD exclusivo desde Device Manager. Antes de detener la API, retirar los perfiles Web siguiendo su README. Si aparece `INSTALL_FAILED_UPDATE_INCOMPATIBLE`, no reemplazar una aplicación ajena: comprobar que se está usando el AVD exclusivo y el paquete de demostración correcto.

### Diagnóstico de la instalación

| Impedimento | Comprobación |
|---|---|
| ADB no encuentra el emulador | Verificar `ANDROID_HOME`, `adb devices` y el serial elegido; esperar a que termine el arranque de Android. |
| System UI no responde o ADB trunca la entrada | Esperar a que el AVD esté operativo, completar la compilación antes de abrirlo y comprobar el usuario ingresado. Repetir el recorrido con entrada pausada, sin contar el intento fallido como aprobado. |
| `Cannot find module @expo/cli` | Esperar el éxito de `npm ci` antes de prebuild; no ejecutar ambos simultáneamente. |
| `this and base files have different roots` | Comparar raíz física y lógica; no mezclar `subst` con rutas reales resueltas por Node/Gradle. Usar otro checkout físico, sin mover el anterior. |
| `Filename longer than 260 characters` o `ninja: error: mkdir(...)` | Revisar advertencias CMake y ruta completa; usar raíz física corta, `.local/a` y caché Gradle corta. Conservar logs. |
| Prebuild o Gradle no termina | Ejecutar prebuild desde la raíz y revisar JDK/SDK/licencias; no considerar aprobado un APK anterior. |
| Fallo HTTPS o «Acceso sin configurar» | Verificar API iniciada, URL compilada, vigencia y CA pública de **esta** instalación; reconstruir si cambia. No omitir validaciones TLS. |
| «Consultar productos» muestra vacío | La base nueva está vacía; crear un producto sintético desde Web y volver a consultar Android contra la misma API. |

Para repetir la comprobación automática de lectura, cerrar la aplicación y los perfiles Web manuales, ejecutar primero `browser-check.mjs` según [Web](../web/README.md#demostración-https-en-perfiles-aislados) y luego, desde la raíz:

```powershell
$env:SGCI_DEMO_TEST_ALLOW_RESET = 'yes' # solo datos del paquete ar.edu.davinci.sgci.demo
python tools/demo/android-check.py .local/demo/config normal
if ($LASTEXITCODE -ne 0) { throw 'Falló la comprobación Android' }
Remove-Item Env:SGCI_DEMO_TEST_ALLOW_RESET
```

Los informes quedan en la configuración privada. No adjuntar credenciales ni capturas que las expongan. Registrar SHA, herramientas y resultados en un registro privado; una compilación o exportación satisfactoria no acredita por sí sola el ingreso ni la lectura desde Android.

En la reproducción local del 14/11/2026, el verificador automático anterior no completó el recorrido: primero hubo un aviso de System UI y luego ADB truncó el usuario durante la entrada rápida. Se conservó esa limitación y se comprobó ingreso HTTPS y lectura compartida con entrada pausada en la UI, verificando los campos antes de enviar; el cierre se confirmó volviendo a la cuenta y desplazando la pantalla hasta su control. No se modificó el verificador ni se presenta su ejecución original como aprobada. Ver [resultados y pendientes](../docs/VALIDACION_ENTREGA.md).


## Evidencia del corte de entrega

Resultados y limitaciones del ensayo del 16/11/2026 en [Validación del corte](../docs/VALIDACION_ENTREGA.md). Los comandos anteriores permiten repetir verificaciones; su presencia no significa que se hayan ejecutado nuevamente al publicar esta copia.
