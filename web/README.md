# SGCI Web

La Web usa React, TypeScript y Vite. El Administrador gestiona el comercio y el Cajero consulta productos activos, prepara y cobra sus ventas y consulta el historial. La API aplica los [permisos de cada sesión](../backend/AUTH.md). Para ver las tareas por rol, consultá el [manual de usuario](../docs/entrega-final/01-Manual.pdf).

## Elegir el entorno

- **Demostración local.** La [guía del servidor](../backend/README.md) incluye una instalación independiente con artículos sintéticos, efectivo, simulaciones de QR y Point y un simulador fiscal local.
- **Desarrollo local.** Las instrucciones siguientes usan dos procesos, el servidor de la API y Vite. La base de desarrollo permite cobros en efectivo.
- **Versión académica.** En el sitio publicado se demuestra efectivo, QR simulado y Point simulado de débito o crédito en una cuota. La gestión fiscal asistida permite registrar comprobantes de ensayo y exportar a Excel. No se transfieren fondos ni se solicita autorización fiscal. Android 0.2.3 consulta la misma API remota.

## Ejecutar en desarrollo

Usá Node.js 24.15.0 o posterior de la serie 24 y npm 11. Prepará primero el [servidor local](../backend/README.md) con PostgreSQL 18, las 25 migraciones, permisos y Administrador inicial. Definí `AUTH_WEB_ORIGIN=http://127.0.0.1:5173` en `backend/.env` y dejá la API en ejecución con `npm start` desde `backend/`.

En otra terminal de PowerShell, desde la raíz del repositorio, ejecutá estas órdenes.

```powershell
cd web
npm ci
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
npm run dev
```

Abrí `http://127.0.0.1:5173`. En **Conexión** comprobá la disponibilidad e ingresá con tu cuenta local. El origen debe coincidir exactamente. Usar `localhost` en lugar de `127.0.0.1` cambia el origen.

| Variable de `web/.env` | Valor local y uso |
| --- | --- |
| `VITE_API_BASE_URL` | `/api`. La aplicación usa el mismo origen para enviar la cookie de sesión. Todo valor `VITE_*` queda visible en el cliente. |
| `SGCI_API_PROXY_TARGET` | `http://127.0.0.1:3000`. Vite reenvía las solicitudes de `/api` a ese origen. Usá solo protocolo, nombre de servidor y puerto. |

No incluyas contraseñas ni tokens en la configuración Web. Si cambia la configuración, reiniciá Vite y volvé a compilar cualquier distribución afectada.

## Pruebas y compilación

Las pruebas importan código de la API. Instalá también sus dependencias, aunque no inicies sesión. Desde `web/` y con `.env` preparado, ejecutá el siguiente bloque.

```powershell
npm ci --prefix ../backend
npm test
npm run lint
npm run build
```

El build ejecuta `tsc --noEmit` y genera `dist/`. También podés comprobar tipos por separado con `npm run typecheck`. Para revisar la compilación con `npm run preview`, ajustá `AUTH_WEB_ORIGIN` a `http://127.0.0.1:4173` y reiniciá la API. Al volver a desarrollo, restablecé el origen del puerto 5173.

### Recorridos de navegador con Playwright

**Usá exclusivamente una base descartable.** La preparación de cada caso reemplaza datos y usuarios de prueba. Creá `sgci_web_test` con los roles indicados en la [guía del servidor](../backend/README.md). Abrí una terminal sin variables de bases externas, mantené libres los puertos 5179, 5180 y 3187 y ubicate en `web/`.

Copiá `.env.e2e.example` a `.env.e2e` si no existe. Confirmá que `PGHOST` apunta a `127.0.0.1` y `PGDATABASE` a `sgci_web_test`. Usá `sgci_test_app` en `PGUSER` y `sgci_test` en `SGCI_E2E_DB_USER`. Completá sus claves en `PGPASSWORD` y `SGCI_E2E_DB_PASSWORD` respectivamente. Mantené `NODE_ENV=test` y `SGCI_TEST_ALLOW_RESET=yes` solo para estas pruebas.

Para ejecutar la selección de integración continua (CI) en Chromium, usá el navegador fijado por Playwright y cargá el archivo privado explícitamente.

```powershell
npx --no-install playwright install chromium
$env:SGCI_CI_CHROMIUM = '1'
node --env-file=.env.e2e node_modules/@playwright/test/cli.js test --project=ci-chromium --retries=0 --grep '@ci'
Remove-Item Env:SGCI_CI_CHROMIUM
```

Para la matriz completa, instalá Chrome y Edge y dejá `SGCI_CI_CHROMIUM` sin definir. La configuración incluye ambos navegadores en 1366 × 768 y 1920 × 1080. Playwright inicia los servidores locales de prueba. No compartas trazas ni capturas sin revisar su contenido.

```powershell
node --env-file=.env.e2e node_modules/@playwright/test/cli.js test --retries=0
```
