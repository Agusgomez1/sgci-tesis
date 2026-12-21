# SGCI para Android

El cliente de consulta usa React Native 0.88 y Expo SDK 58. Ambos roles pueden buscar productos, consultar stock disponible y revisar ventas e información fiscal según sus permisos. El Administrador también accede a Bajo stock, Gastos y Resumen. Las observaciones de gastos aparecen únicamente en el detalle. Los cambios comerciales se realizan desde la Web.

## Versión académica 0.2.3

El instalador firmado para ARM64 requiere Android 7 o posterior y conexión a Internet. Consulta la misma API HTTPS que la Web. No guarda una base comercial en el dispositivo. Los datos académicos son sintéticos y sin validez fiscal. El efectivo se registra en la Web. QR y Point (débito o crédito en una cuota) funcionan por simulación.

El equipo comunicó la prueba en teléfono. La publicación del APK 0.2.3 como Release está pendiente. La [receta de empaquetado](../tools/deploy/README.md) fija la identidad académica y el código de versión 5. Los valores de desarrollo de `app.json` no identifican al instalador de entrega.

## Validar el código localmente

Usar Node.js 24 (mínimo 24.15.0), npm 11 y una copia completa del repositorio. Mobile importa contratos de [backend/src/shared](../backend/src/shared/). Estas comprobaciones no necesitan servidor, base de datos, emulador ni claves. Ejecutar desde la raíz en una terminal PowerShell limpia.

```powershell
Set-Location mobile
npm ci
npm test
npm run lint
npm run typecheck
node --test ../tools/deploy/android-project.test.mjs
$env:EXPO_NO_DOTENV = '1'
$env:EXPO_NO_TELEMETRY = '1'
$env:EXPO_OFFLINE = '1'
$env:EXPO_PUBLIC_API_URL = 'https://sgci.example.invalid/api'
npm run build
```

El dominio de ejemplo solo permite comprobar la exportación. El resultado en `mobile/dist/` contiene el paquete JavaScript para Android y sus recursos. La exportación no genera un APK ni permite evaluar la conexión.

## Consultar una instalación local con Expo Go

1. Preparar la [API local](../backend/README.md) con PostgreSQL 18 y datos de ensayo. Iniciar un emulador de Android Studio con Expo Go compatible con SDK 58. Configurar `ANDROID_HOME` y poner `platform-tools` en el PATH.
2. En una terminal nueva, desde `mobile/`, ejecutar `npm ci` si faltan las dependencias. Copiar [la plantilla](.env.example) a `.env` solo si no existe. Usar `EXPO_PUBLIC_API_URL=http://10.0.2.2:3000/api` si la API local escucha en el puerto 3000. El emulador llega al equipo anfitrión mediante `10.0.2.2`.
3. Ejecutar `npm run android` e ingresar con una cuenta sintética de esa instalación. Durante el desarrollo se permite HTTP en las direcciones locales admitidas. Nunca incluir secretos en variables `EXPO_PUBLIC_*`.

La sesión se guarda de forma protegida en SecureStore, separada por URL de API. Al volver al primer plano se comprueba la sesión con el servidor. Si falla la conexión, reintentar la consulta. Ver [permisos y sesiones](../backend/AUTH.md).

## Pruebas nativas opcionales

**Cada prueba reinicia los datos.** Usar exclusivamente un emulador de pruebas, Chrome, Python 3, las dependencias instaladas en los tres módulos (las pruebas usan `pg` desde el servidor) y una base local descartable propia, por ejemplo `sgci_mobile_test`. Crear `mobile/.env.test` desde [la plantilla de pruebas](.env.test.example). Comprobar que la terminal no aporta variables de otra instalación. Definir el rol de aplicación en `PGUSER` y el propietario en `SGCI_E2E_DB_USER`, con permisos de conexión y contraseñas locales distintas. Revisar el destino antes de permitir el reinicio.

Abrir terminales independientes de PowerShell, todas desde `mobile/`. Detener el servidor de desarrollo anterior.

1. Preparar la base con `$null = node --env-file=.env.test tests/database.mjs prepare`. Si finaliza correctamente, iniciar `node --env-file=.env.test ../backend/src/server.ts` en el puerto 3188.
2. Definir `$env:SGCI_API_PROXY_TARGET = 'http://127.0.0.1:3188'` y `$env:VITE_API_BASE_URL = '/api'`. Ejecutar `npm --prefix ../web run dev`. La Web de prueba usa el puerto 5173.
3. Definir `$env:EXPO_PUBLIC_API_URL = 'http://10.0.2.2:3189/api'` y ejecutar `npx --no-install expo start --localhost --port 8084`. Las pruebas controlan un intermediario local en 3189 para reproducir cortes de red.
4. Configurar `ANDROID_SERIAL` para el emulador exclusivo de 720 × 1600 píxeles a 320 dpi. Ejecutar por separado y en orden `npm run test:android`, `npm run test:android:products`, `npm run test:android:sales` y `npm run test:android:administration`. Los resultados quedan en `test-results/`, fuera de Git.
