# Preparación local de la versión académica

Estas recetas permiten revisar la compilación desde una copia limpia. No requieren cuentas de proveedores ni acceso a la instalación publicada. Para ejecutar los módulos en desarrollo, consultar las guías de [servidor](../../backend/README.md), [Web](../../web/README.md) y [Android](../../mobile/README.md).

## Android 0.2.3

| Propiedad | Valor de entrega |
| --- | --- |
| Archivo previsto | `SGCI-Academico-0.2.3-arm64.apk` |
| Identidad | `ar.edu.davinci.sgci.academico` |
| Versión y arquitectura | 0.2.3 · código 5 · arm64-v8a |
| SHA-256 del instalador firmado | `86e4cf5572ca29e03fd764d50296879519af0167a3cc750b1e39cd052d463b99` |
| Distribución | Release pública pendiente |

### Comprobar la copia autónoma

Desde la raíz, usar Node.js 24 (mínimo 24.15.0) y npm 11. Abrir PowerShell en una sesión sin variables de demostración local. Elegir una carpeta nueva, preferentemente de ruta corta, fuera del repositorio. La URL de ejemplo se usa para validar el empaquetado, sin contactar al servicio.

```powershell
$env:EXPO_PUBLIC_API_URL = 'https://sgci.example.invalid/api'
$env:EXPO_NO_DOTENV = '1'
$env:EXPO_NO_TELEMETRY = '1'
$env:EXPO_OFFLINE = '1'
$destino = Join-Path ([IO.Path]::GetTempPath()) ('sgci-' + [IO.Path]::GetRandomFileName())
node --test tools/deploy/android-project.test.mjs
if ($LASTEXITCODE -ne 0) { throw 'Falló la prueba de la receta' }
node tools/deploy/android-project.mjs $destino
if ($LASTEXITCODE -ne 0) { throw 'No se creó la copia' }
Set-Location -LiteralPath $destino
npm ci --include=dev
if ($LASTEXITCODE -ne 0) { throw 'Falló la instalación' }
npm run typecheck
if ($LASTEXITCODE -ne 0) { throw 'Falló la comprobación de tipos' }
npm run build
```

El [generador](android-project.mjs) incluye el ícono, el inicio de la aplicación y los cuatro contratos compartidos de pagos, historial fiscal, gestión fiscal asistida y observaciones. Actualiza las importaciones dentro de la copia. La API queda fijada durante la preparación. El APK académico consulta `https://sgci-academico.onrender.com/api`. El cliente académico requiere un dominio HTTPS y la ruta exacta `/api`. Excluye los certificados de demostración, los archivos de entorno y las credenciales.

### Compilación nativa opcional

Usar una carpeta física corta, JDK 21, Android Platform y Build Tools 37, NDK 27.1.12297006 y CMake 3.22.1. Configurar `JAVA_HOME` y `ANDROID_HOME`. Conservar la misma URL de prueba durante todo el proceso. La preparación nativa puede requerir descargar dependencias de compilación. Desde la copia autónoma en Windows, con las dependencias instaladas, ejecutar cada paso solo si el anterior termina correctamente.

```powershell
$env:NODE_ENV = 'production'
node node_modules/expo/bin/cli prebuild --platform android --no-install
Set-Location android
./gradlew.bat :app:assembleRelease -PreactNativeArchitectures=arm64-v8a '-Pexpo.useLegacyPackaging=true' --no-daemon
```

La opción de empaquetado permite extraer las bibliotecas nativas al instalar. El [complemento de Android](remote-android.cjs) desactiva HTTP en claro y retira la firma de depuración. El resultado de Gradle en `app/build/outputs/apk/release/` queda **sin firmar**. Esta copia de ensayo no debe distribuirse ni sustituir el APK aprobado.

La firma de actualización corresponde exclusivamente al equipo. El repositorio no contiene su clave. Para cotejar el APK ya firmado, usar `apksigner verify --verbose --print-certs`, `zipalign -c -P 16 4` y `Get-FileHash -Algorithm SHA256`, indicando el archivo en cada comando. El hash de la tabla identifica únicamente el archivo firmado que se evaluó.

## Web y servidor

Para reproducir el build académico en una **copia local descartable**, con Bash y desde la raíz, ejecutar `bash tools/deploy/build-web.sh --academico-remoto`. El script instala las dependencias bloqueadas de Web y servidor, comprueba tipos, genera `web/dist/` con la ruta relativa `/api` y retira las dependencias de desarrollo del servidor. Para volver a probar el servidor, ejecutar `npm ci --prefix backend`.

La [plantilla de infraestructura](../../render.yaml) es una referencia operativa con despliegue automático desactivado. Importarla en un servicio podría iniciar una publicación. La verificación local no requiere hacerlo. Los scripts de migración, permisos y operación remota tampoco forman parte de la compilación ni de las pruebas locales.

El entorno académico usa PostgreSQL 18, 25 migraciones, registro fiscal asistido de ensayo y la extensión de pagos académicos v1. El perfil de pagos se controla por separado de la plantilla. En `simulated` se registra efectivo y se simulan QR, débito y crédito Point en una cuota. En `recovery` se conservan las consultas y la recuperación de operaciones anteriores, pero se bloquean nuevos cobros electrónicos. Ninguna simulación acredita una transferencia real ni una autorización fiscal.

La operación remota exige TLS con verificación completa, permisos separados de migración y ejecución, y correspondencia entre versión, base y perfil. Una recuperación requiere respaldo validado en una base independiente y un servidor compatible con el esquema. Preservar siempre el historial y las operaciones pendientes.
