# API de SGCI

La API de Node.js y Express comparte los datos de PostgreSQL con la [Web](../web/README.md) y el [cliente Android](../mobile/README.md). Node ejecuta TypeScript directamente. El servidor comprueba las migraciones antes de aceptar solicitudes.

Usá Node.js 24.15.0 o posterior de la serie 24, npm 11 y PostgreSQL 18 con sus herramientas de consola. Las órdenes usan PowerShell desde la raíz del repositorio salvo indicación en contrario. Trabajá con datos ficticios y una terminal sin configuración de otros entornos. Las variables heredadas pueden prevalecer sobre los archivos de entorno.

## Demostración rápida en una computadora

Con un usuario sin privilegios de administrador, agregá el directorio `bin` de PostgreSQL 18 al `PATH`. Desde una copia limpia, ejecutá lo siguiente.

```powershell
npm ci --prefix backend
npm ci --prefix web
$env:SGCI_PG_BIN = Split-Path (Get-Command pg_ctl).Source
node tools/fiscal-local.mjs demo --demo-unificada
```

Abrí `http://127.0.0.1:3498`. El primer arranque crea una base exclusiva en el puerto 55656, productos de ejemplo y accesos aleatorios en `.local/demo-unificada/accesos.txt`. Mantené esa carpeta privada. Detené el proceso con Ctrl+C. La misma orden reutiliza los datos locales.

La demo incluye efectivo y simula QR y Point (débito o crédito en una cuota). Su simulador fiscal local es independiente de la **gestión fiscal asistida** de la Web académica, donde se transcriben comprobantes de ensayo y se exporta información a Excel. Las simulaciones carecen de validez fiscal y no transfieren dinero. El APK académico 0.2.3 consulta la API remota por HTTPS y requiere conexión a Internet.

## Instalación de desarrollo desde cero

Este recorrido independiente usa efectivo, una base vacía y el servidor de desarrollo de la Web. No requiere credenciales de proveedores ni activa los perfiles fiscal o de pagos electrónicos.

1. Prepará PostgreSQL en `127.0.0.1:5432` con autenticación `scram-sha-256`. En `psql`, conectado a la base de mantenimiento del servidor local como administrador de PostgreSQL, ejecutá este bloque una sola vez. Si algún nombre ya está en uso, detenete y elegí una instalación nueva. Escribí contraseñas distintas en los avisos de `\password`.

```sql
CREATE ROLE sgci_migrator LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE;
\password sgci_migrator
CREATE ROLE sgci_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE;
\password sgci_app
CREATE DATABASE sgci OWNER sgci_migrator;
REVOKE ALL ON DATABASE sgci FROM PUBLIC;
GRANT CONNECT ON DATABASE sgci TO sgci_app;
```

2. Desde la raíz, instalá las dependencias y prepará archivos privados. Los siguientes pasos se ejecutan en `backend/`.

```powershell
cd backend
npm ci
foreach ($f in '.env', '.env.migrate', '.env.bootstrap') {
  if (-not (Test-Path $f)) { Copy-Item "$f.example" $f }
}
```

3. Revisá `PGHOST`, `PGPORT` y `PGDATABASE` y completá `PGPASSWORD` en cada conexión. En `.env.migrate` usá `sgci_migrator`, dueño de la base. En `.env` usá `sgci_app` y cambiá `AUTH_WEB_ORIGIN` a `http://127.0.0.1:5173`. Usá `PGSSLMODE=disable` solo en esta instalación local aislada. En `.env.bootstrap` definí `SGCI_ADMIN_USERNAME`, `SGCI_ADMIN_NAME` y `SGCI_ADMIN_PASSWORD` según [las reglas de acceso](AUTH.md).

4. Ejecutá cada orden solo si terminó bien la anterior. Sobre la base vacía se aplican **25 migraciones**. [permissions.sql](permissions.sql) otorga los permisos mínimos de ejecución, incluida la firma de gastos con observaciones.

```powershell
npm run db:migrate
psql -X -h 127.0.0.1 -p 5432 -U sgci_migrator -d sgci -v ON_ERROR_STOP=1 -v app_role=sgci_app -f permissions.sql
npm run admin:create
```

5. Retirá la clave de preparación de `.env.bootstrap` y guardá el acceso del Administrador en privado. Iniciá la API con `npm start`. Comprobá `http://127.0.0.1:3000/api/health` para el proceso y `http://127.0.0.1:3000/api/ready` para la conexión con la base. Ambos deben responder HTTP 200. En otra terminal seguí la [guía Web](../web/README.md).

## Verificación local

Desde `backend/` ejecutá `npm test`, `npm run lint` y `npm run typecheck`. La API no tiene una compilación separada.

**Las pruebas de integración y de navegador reinicializan datos.** Usá dos bases descartables exclusivas. Creá sus roles y bases en `psql` como administrador de un servidor de prueba local.

```sql
CREATE ROLE sgci_test LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE;
\password sgci_test
CREATE ROLE sgci_test_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE;
\password sgci_test_app
CREATE DATABASE sgci_integration_test OWNER sgci_test;
CREATE DATABASE sgci_web_test OWNER sgci_test;
REVOKE ALL ON DATABASE sgci_integration_test, sgci_web_test FROM PUBLIC;
GRANT CONNECT ON DATABASE sgci_integration_test, sgci_web_test TO sgci_test_app;
```

Copiá `backend/.env.test.example` a `backend/.env.test` si aún no existe. Usá la base `sgci_integration_test`, `PGUSER=sgci_test` y `SGCI_TEST_APP_USER=sgci_test_app`. Completá sus respectivas claves en `PGPASSWORD` y `SGCI_TEST_APP_PASSWORD`. Comprobá el destino local antes de usar `NODE_ENV=test` y `SGCI_TEST_ALLOW_RESET=yes`. Desde `backend/` ejecutá `npm run test:integration`. La segunda base queda reservada para [Playwright](../web/README.md).

Para repetir las pruebas de simulación fiscal y de pagos, cerrá primero la demo. Usá una terminal nueva desde la raíz. Comprobá que los binarios de PostgreSQL 18 estén en el `PATH`. Cada ensayo crea su propio entorno temporal. La variante `probar --academica` también se ejecuta localmente.

```powershell
$env:SGCI_PG_BIN = Split-Path (Get-Command pg_ctl).Source
Push-Location web
$env:VITE_API_BASE_URL = '/api'
$env:VITE_DEMO_UNIFICADA = '1'
npm exec -- vite build --outDir dist/demo-unificada
Remove-Item Env:VITE_DEMO_UNIFICADA
$env:VITE_FISCAL_ASISTIDA = '1'
npm exec -- vite build --outDir dist/fiscal-asistida
Remove-Item Env:VITE_FISCAL_ASISTIDA
Remove-Item Env:VITE_API_BASE_URL
Pop-Location
node tools/fiscal-local.mjs probar
node tools/fiscal-local.mjs probar --demo-unificada
node tools/fiscal-local.mjs probar --fiscal-asistida
node tools/fiscal-local.mjs probar --academica
```

En Windows, el [ensayo de recuperación](operations/recovery-drill.mjs) solo admite respaldos dentro de `LOCALAPPDATA`, fuera de Git y de carpetas sincronizadas. Usá siempre un clúster temporal separado. La [configuración de integración continua](../.github/workflows/calidad.yml) detalla también el ensayo de restauración aislado y la ejecución en Chromium.
