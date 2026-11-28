# Backend SGCI

## Corte del 27 de noviembre de 2026

Versión de producto `79c83e87a747a0d04eb9cbd057187341b4f7682f`. [Instalación vigente](../docs/entrega-2026/instalacion/Backend.md) · [Documentación académica](../docs/entrega-2026/README.md). Efectivo operativo. Adaptadores y conciliación externos preparados localmente con cobros bloqueados. Fiscalidad en desarrollo. La guía vigente utiliza una instalación aislada y las 22 migraciones.

## Antecedentes de la entrega anterior

Las instrucciones, conteos y resultados siguientes pertenecen a la entrega anterior. Para instalar la versión actual, usar la guía vigente enlazada arriba.

Backend con Node.js, Express, TypeScript y PostgreSQL, autenticación, sesiones revocables para Web/Mobile, gestión de Cajeros, catálogo, ajustes/historial de stock, preparación de ventas, efectivo, consulta histórica, cancelación/resolución administrativa, registro de devoluciones externas totales, gastos y resumen comercial. Antes de escuchar comprueba configuración, conexión e historial de migraciones. `GET /api/health` devuelve `200` con `{"status":"ok"}` cuando el proceso atiende solicitudes; no vuelve a consultar PostgreSQL ni proveedores. La política de acceso está en [AUTH.md](AUTH.md); los contratos comerciales implementados se describen debajo. Otros medios de pago y fiscalidad conservan sus incrementos posteriores.

## Instalación y ejecución local

Requisitos: Node.js 24.15.0 o posterior de la rama 24, npm 11 y PostgreSQL 18. Entorno verificado: Node.js 24.15.0, npm 11.12.1 y PostgreSQL 18.4 sobre Windows. PostgreSQL debe estar iniciado antes de migrar o arrancar el backend.

Preparar una base exclusiva para SGCI. Desde `psql`, como administrador local de PostgreSQL, crear dos roles sin privilegios administrativos y asignar contraseñas privadas con `\password` (no escribirlas en SQL versionado):

```sql
CREATE ROLE sgci_migrator LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE;
\password sgci_migrator
CREATE ROLE sgci_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE;
\password sgci_app
CREATE DATABASE sgci OWNER sgci_migrator;
REVOKE ALL ON DATABASE sgci FROM PUBLIC;
GRANT CONNECT ON DATABASE sgci TO sgci_app;
```

El rol migrador es dueño de la base y ejecuta cambios de esquema. El proceso HTTP usa `sgci_app`, con los permisos mínimos indicados abajo; no concederle superusuario ni propiedad del esquema. Para desarrollo local, mantener PostgreSQL escuchando solo en loopback y usar autenticación `scram-sha-256` en `pg_hba.conf`. Web y Mobile reciben la URL de la API, nunca credenciales o acceso a PostgreSQL. El entorno conjunto con TLS se prepara según [Demostración local con HTTPS](#demostración-local-con-https).

Desde la raíz del repositorio:

```powershell
cd backend
npm ci
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
if (-not (Test-Path .env.migrate)) { Copy-Item .env.migrate.example .env.migrate }
```

Completar `PGPASSWORD` en cada archivo con la contraseña del rol correspondiente y verificar host/puerto/base. Los ejemplos dejan las contraseñas vacías deliberadamente; no hay credenciales predeterminadas. Los archivos privados están excluidos de Git. Luego ejecutar:

```powershell
npm run db:migrate
```

Conectarse con `psql` a la base `sgci` como `sgci_migrator` y conceder al proceso HTTP únicamente los permisos actuales:

```powershell
psql -h localhost -U sgci_migrator -d sgci -v ON_ERROR_STOP=1 -v app_role=sgci_app -f permissions.sql
```

[permissions.sql](permissions.sql) centraliza los permisos actuales. El nombre del rol se trata como identificador SQL; el archivo no contiene credenciales. En TLS, configurar también `PGSSLMODE=verify-full` y `PGSSLROOTCERT` para `psql`.

`UPDATE(id)` permite los bloqueos `FOR SHARE` que exige PostgreSQL; el trigger impide cambiar la identidad. La migración `0003_cashier_default.sql` fija CAJERO como rol de alta; los permisos por columna permiten mantener sus datos y contraseña, pero no insertar/cambiar roles, modificar al Administrador inicial ni borrar historia. En instalaciones existentes, aplicar la nueva migración y estos permisos antes de iniciar la API. No conceder INSERT/UPDATE de toda la tabla.

La migración `0004_products.sql` agrega productos. Su rol HTTP puede modificar exclusivamente datos de catálogo y actividad: no puede insertar/actualizar saldo, cambiar UUID, borrar ni alterar el esquema. Las altas usan los valores predeterminados de saldo cero y actividad verdadera. También en instalaciones existentes hay que aplicar `npm run db:migrate` y los permisos de productos antes de arrancar la nueva API; no editar migraciones ya aplicadas.

La migración `0005_stock_adjustments.sql` agrega versión del saldo, revisiones y movimientos. Aplicarla y conceder los tres permisos de stock anteriores antes de iniciar esta versión. Conserva los saldos existentes y no fabrica movimientos anteriores. El proceso HTTP sigue sin permiso directo para modificar saldo/versión, confirmar revisiones o escribir/borrar movimientos: confirma mediante una función acotada que verifica responsable, versión y atomicidad. No conceder permisos generales sobre estas tablas.

La migración `0006_sale_preparation.sql` agrega ventas pendientes, revisiones y renglones históricos. Aplicarla y conceder los tres permisos de ventas anteriores antes de iniciar esta versión. Conserva catálogo, saldos, movimientos y sesiones existentes. El rol HTTP no recibe escritura directa sobre las tablas de ventas: las funciones acotadas validan responsable, revisión y catálogo. No otorga cobros, cambios de stock ni confirmaciones comerciales.

La migración `0007_cash_sales.sql` agrega el pago lógico único, resultados de consolidación, fecha de confirmación, obligación fiscal pendiente y movimientos `VENTA`. Conserva las ventas preparadas y las referencias de ajustes existentes, sin inventar cobros ni movimientos. Aplicarla y conceder lectura de `payments` y ejecución de las cuatro funciones de efectivo anteriores antes de iniciar la nueva API. No conceder escritura directa en pagos, ventas, saldo ni movimientos. Las funciones tienen acceso público revocado y `search_path` restringido.

La migración `0008_sale_queries.sql` agrega índices por fecha de registro/UUID y estado/fecha/UUID para consultar ventas paginadas. Se aplica con el mismo migrador; no cambia datos, estados ni permisos del rol HTTP.

La migración `0009_sale_resolution.sql` admite el cierre `CANCELADA` y conserva la identidad/fecha del resolutor, su declaración y el impedimento anterior cuando se confirma administrativamente. No fabrica resoluciones de ventas existentes. Aplicarla y conceder únicamente las dos funciones anteriores; `complete_cash_sale` es interna y no se concede al rol HTTP. No modificar migraciones anteriores ni dar escritura directa sobre ventas/pagos.

La migración `0010_external_refunds.sql` agrega el registro inmutable de devolución total y la exclusión de confirmación sobre una pendiente devuelta. Conserva los datos existentes y no fabrica regularizaciones. Aplicarla y conceder lectura de `refunds` y ejecución de `record_refund` antes de iniciar esta API; el rol HTTP sigue sin escritura directa sobre estas tablas.

La migración `0011_refunded_sale_closure.sql` agrega la referencia a la devolución en el cierre administrativo separado. Conserva ventas, resoluciones ordinarias y devoluciones existentes sin cerrarlas automáticamente. Aplicarla y conceder únicamente `cancel_refunded_sale` antes de iniciar esta versión; no otorgar escritura directa en ventas, pagos o devoluciones.

La migración `0012_expenses.sql` agrega gastos e historia de baja, sin modificar ventas, stock ni usuarios existentes. Aplicar la migración y los permisos de lectura/funciones anteriores antes de iniciar esta versión. El rol HTTP no debe recibir INSERT, UPDATE, DELETE ni TRUNCATE sobre `expenses`; las funciones verifican al Administrador activo y las restricciones conservan el original.

La migración `0013_summary_queries.sql` agrega un índice parcial por fecha de confirmación para las ventas que siguen `CONFIRMADA`. Aplicarla antes de iniciar esta versión. No cambia datos ni permisos: el resumen utiliza los permisos de lectura existentes sobre `sales`, `sale_revisions` y `expenses`.

La migración `0014_product_barcodes.sql` agrega el código de barras opcional y su versión. Los productos existentes conservan sus datos, saldos e historia; comienzan con `barcode = NULL` y versión cero. Antes de iniciar esta API, ejecutar `npm run db:migrate` con el migrador y volver a aplicar [permissions.sql](permissions.sql): agrega únicamente INSERT/UPDATE de `barcode` a los permisos de catálogo. La versión la administra un trigger; no conceder escritura sobre `barcode_version`, saldo o identidad. No editar migraciones anteriores. El procedimiento sirve para base vacía o existente y la segunda ejecución no aplica cambios.

Configurar `AUTH_WEB_ORIGIN` con el origen de la Web. Para preparar el Administrador inicial, copiar `.env.bootstrap.example` a `.env.bootstrap` si no existe, completar usuario, nombre y una contraseña privada de 12–128 caracteres y ejecutar `npm run admin:create`. Lee la conexión de `.env.migrate`; falla si ya existe un Administrador y nunca lo reemplaza. Retirar después la contraseña del archivo de preparación y de las variables del proceso. No incluir este archivo privado en Git ni en los clientes.

Finalmente, desde `backend/`, ejecutar `npm start` y consultar `http://127.0.0.1:3000/api/health`. `npm run dev` reinicia el proceso al cambiar archivos. El HTTP no migra automáticamente. Repetir `npm run db:migrate` sobre la misma versión aplica cero cambios.

| Variable obligatoria | Valor admitido |
|---|---|
| `NODE_ENV` | `development`, `test` o `production` |
| `HOST` | Dirección IPv4/IPv6 válida; ejemplo local `127.0.0.1` |
| `PORT` | Entero decimal entre 1 y 65535 |
| `AUTH_WEB_ORIGIN` | Origen exacto de Web, sin ruta; ejemplo `http://localhost:5173`, HTTPS obligatorio en producción |
| `PGHOST` | Host privado de PostgreSQL; local: `127.0.0.1` |
| `PGPORT` | Entero decimal entre 1 y 65535; habitual: `5432` |
| `PGDATABASE` | Base exclusiva de SGCI |
| `PGUSER` | Rol de aplicación en `.env`; migrador en `.env.migrate` |
| `PGPASSWORD` | Contraseña privada no vacía del rol |
| `PGSSLMODE` | `disable` solo en desarrollo/pruebas locales; `verify-full` exige certificado y nombre válidos, obligatorio en producción |

La configuración se valida antes de escuchar. Un valor ausente o inválido termina el proceso con código 1 e identifica solo los nombres de las variables. Un fallo de autenticación/conexión/esquema informa un error genérico, sin SQL, contraseñas ni trazas. Las variables del proceso tienen precedencia sobre los archivos; también es posible usar exclusivamente variables externas. `npm start` lee `.env`; `npm run db:migrate` lee `.env.migrate` y solo requiere `NODE_ENV` y las variables `PG*` de esta tabla.

El ejemplo HTTP es exclusivo del desarrollo local aislado, con cuentas de prueba. En producción, autenticación exige HTTPS y cookies Secure; un proxy debe declararse por IP y controlar las cabeceras reenviadas. La demostración local usa HTTPS directo y una CA limitada a direcciones locales; ver el procedimiento debajo. Consultar [configuración y límites de autenticación](AUTH.md) antes de desplegar.

## Demostración local con HTTPS

Entorno académico aislado, autorizado por el equipo: una computadora de desarrollo, sin servicios públicos ni infraestructura paga. Node sirve la Web compilada y `/api` en `https://localhost:3443`; Android usa `https://10.0.2.2:3443/api`, que el emulador dirige al mismo loopback del equipo. PostgreSQL escucha exclusivamente en `127.0.0.1:55446`. No abrir puertos del firewall, publicar túneles ni usar datos comerciales reales. MP/POS/ARCA continúan no operativos; este entorno no sustituye sus credenciales ni validaciones oficiales.

Requisitos adicionales en Windows: PowerShell, OpenSSL 3 (por ejemplo el incluido en Git), Chrome/Edge y las herramientas Android indicadas en [Mobile](../mobile/README.md#paquete-android-para-demostración-https). Usar un checkout de ruta corta, dependencias instaladas con `npm ci` en cada componente y Node/npm de las versiones indicadas arriba. No reutilizar `.env`, bases o perfiles de otra instalación.

Para la primera instalación, completar antes [checkout y dependencias](../README.md#instalación-desde-un-checkout-limpio). Los comandos siguientes parten de la raíz del repositorio, en una terminal nueva sin variables `PG*`, `NODE_ENV` o `AUTH_*` heredadas de otro entorno: las variables del proceso prevalecen sobre `--env-file`. Verificar que 3443 y el puerto PostgreSQL elegido están libres. Si PowerShell bloquea el script por la política del equipo, registrar el impedimento y consultar al responsable; no deshabilitar políticas globales.

Desde la raíz, ajustar únicamente las rutas de herramientas instaladas:

```powershell
$repo = (Get-Location).Path
$env:SGCI_POSTGRES_BIN = 'C:\Program Files\PostgreSQL\18\bin'
$env:SGCI_OPENSSL_BIN = 'C:\Program Files\Git\usr\bin\openssl.exe'
.\tools\demo\prepare.ps1
if ($LASTEXITCODE -ne 0) { throw 'Revisar la preparación antes de continuar' }
```

El preparador exige `.local/demo` inexistente y puerto libre. Genera contraseñas aleatorias, restringe ACL al usuario actual y SYSTEM, crea una CA privada nueva y certificados separados para API y base, inicia un clúster nuevo con SCRAM/TLS, aplica migraciones y [permisos mínimos](permissions.sql), y crea `admin.demo`. No reemplaza archivos/bases existentes. Ante fallo parcial, conservar los registros privados, diagnosticar y usar otro directorio/puerto nuevos si corresponde; no borrar ni reinicializar datos para ocultar un error. `-Directory .local/otro-demo -DatabasePort 55447` permite una instalación separada.

Los archivos privados son `config/backend.env` (rol HTTP), `config/owner.env` (migrador), `config/administrator.env` (acceso inicial) y `bootstrap-password.txt` (administración del clúster). Consultarlos solo localmente; no pegarlos en Git, capturas o logs. Los clientes reciben exclusivamente la URL pública y, en Android, el certificado **público** de la CA. No incluir claves, contraseñas ni archivos `.env` en paquetes.

Después de `prepare.ps1`, abrir una terminal nueva e independiente desde Windows para ejecutar el siguiente bloque. En PowerShell 7.6.9 la restauración de variables previamente ausentes puede dejarlas vacías; las variables del proceso prevalecen sobre `backend.env`. No volver a preparar la base existente ni omitir la validación de configuración para resolverlo.

```powershell
$repo = (Get-Location).Path
$demo = Join-Path $repo '.local/demo'
$env:VITE_API_BASE_URL = '/api'
npm --prefix web run build
if ($LASTEXITCODE -ne 0) { throw 'Falló la compilación Web' }
$env:NODE_EXTRA_CA_CERTS = Join-Path $demo 'pki/ca.crt'
node --env-file="$demo/config/backend.env" backend/src/server.ts
```

`NODE_ENV=production` exige PostgreSQL `verify-full`, cookies Secure y origen HTTPS. `HTTPS_CERT_FILE`/`HTTPS_KEY_FILE` habilitan TLS directo (mínimo 1.2); se requieren juntos y no se combinan con `AUTH_TRUSTED_PROXY`. `WEB_DIST_DIR` solo se acepta con HTTPS directo y producción; publica `index.html` y `assets`, no el directorio privado. Archivos ausentes, clave/certificado incompatibles, migraciones pendientes o base inaccesible impiden escuchar. Definir `NODE_EXTRA_CA_CERTS` **antes** de iniciar Node para verificar cadena e identidad de PostgreSQL; no usar `NODE_TLS_REJECT_UNAUTHORIZED=0`.

La CA vence a los 30 días y los certificados a los 14. Solo admite `localhost`, `127.0.0.1` y `10.0.2.2`; sus claves quedan locales y protegidas. Para renovar, generar una PKI nueva con `node tools/demo/certificates.mjs .local/nueva-pki`, actualizar rutas privadas de API/PostgreSQL, reiniciar y volver a generar perfiles/APK con la nueva CA. Verificar su huella con `openssl x509 -in <ca.crt> -noout -fingerprint -sha256`; nunca confiar en un certificado recibido sin contrastar su origen.

La confianza del navegador se instala **solo en perfiles exclusivos**, siguiendo [Web](../web/README.md#demostración-https-en-perfiles-aislados); no se agrega ninguna raíz a Windows ni se modifica el perfil habitual. Android incorpora confianza limitada a las tres direcciones en su paquete separado. En ambos casos se mantienen la validación de cadena, vigencia y nombre; no aceptar intersticiales ni omitir errores TLS.

Esperar el aviso de arranque del servidor antes de continuar; el nombre del mensaje de arranque no acredita por sí mismo TLS. Verificación técnica reproducible, con API iniciada, desde otra terminal en la raíz:

```powershell
$demo = Join-Path (Get-Location).Path '.local/demo'
node tools/demo/verify.mjs "$demo/config" "$demo/pki"
```

Comprueba HTTPS, archivos privados inaccesibles, rechazo de CA/nombre/TLS antiguo, sesiones reales de ambos canales mediante clientes HTTP, cookie segura, permisos Mobile, PostgreSQL TLS y siete arranques inválidos. No sustituye los recorridos de navegador/Android. Los tests de integración de `backend` requieren **otra base `sgci_*test`** y autorización de reinicio según la sección de pruebas; jamás apuntarlos a `sgci_demo`.

Parada: con API aún iniciada, retirar primero la confianza de los perfiles según [Web](../web/README.md#demostración-https-en-perfiles-aislados); después cerrar API con Ctrl+C. Desde la raíz, con las rutas de esta instalación:

```powershell
$demo = Join-Path (Get-Location).Path '.local/demo'
$env:SGCI_POSTGRES_BIN = 'C:\Program Files\PostgreSQL\18\bin'
& "$env:SGCI_POSTGRES_BIN/pg_ctl.exe" -D "$demo/pgdata" stop -m fast
```

Para reanudar, iniciar primero PostgreSQL y esperar que esté listo, sin volver a preparar la base:

```powershell
Start-Process -FilePath "$env:SGCI_POSTGRES_BIN/pg_ctl.exe" -ArgumentList @('-D', ('"' + "$demo/pgdata" + '"'), '-l', ('"' + "$demo/postgres.log" + '"'), 'start') -WindowStyle Hidden
& "$env:SGCI_POSTGRES_BIN/pg_isready.exe" -h 127.0.0.1 -p 55446
```

## Estructura y decisiones técnicas

- `src/config.ts`: validación de configuración.
- `src/server.ts`: arranque y ciclo de vida del proceso.
- `src/app.ts`: composición HTTP y middleware, sin abrir un puerto al importarla.
- `src/http/`: rutas y contrato centralizado de errores.
- `src/auth/`: política, hashes, sesiones, autorización y preparación del Administrador.
- `src/cashiers/`: validación y mantenimiento de Cajeros, autorizado por rol y canal en backend.
- `src/products/`: catálogo, detalle, saldo global y bajo stock, con autorización por rol y canal.
- `src/stock/`: revisión/confirmación de conteos y consulta de movimientos por producto/período.
- `src/sales/`: preparación, revisión de importes y cobro en efectivo; `cash.ts` separa la recepción durable de su consolidación comercial.
- `src/expenses/`: alta idempotente, consulta por fecha y baja lógica administrativa de gastos.
- `src/summary/`: resumen administrativo por período, con lectura consistente de ventas confirmadas y gastos vigentes.
- `src/db/`: configuración privada, pool, transacciones, migrador y límites diarios.
- `migrations/`: SQL incremental e inmutable; el historial guarda SHA-256 y fecha.
- `src/shared/`: importes ARS y validación de fechas.
- `tests/`: pruebas sin base; `tests/integration/`: PostgreSQL y proceso HTTP reales.

Las dependencias de ejecución son Express 5.3.0 y `pg` 8.23.1. Se usa SQL explícito, sin ORM, para mantener visibles transacciones y bloqueos. Node 24 ejecuta los tipos borrables de TypeScript sin un compilador en tiempo de ejecución; `tsc` realiza la comprobación estricta por separado. TypeScript 6.0.3 se fija por compatibilidad con typescript-eslint 8.72.1; ESLint 10.14.0 y las restantes dependencias directas también tienen versiones exactas. `package-lock.json` fija la resolución completa para `npm ci`.

El pool usa hasta 10 conexiones, espera de conexión de 5 s, inactividad de 30 s y límites de sentencia/transacción inactiva de 10 s y de bloqueo de 5 s. No reintenta operaciones automáticamente. Los errores de conexiones inactivas se registran sin detalles sensibles. El cierre del servidor libera el pool.

Las migraciones `0001_nombre.sql`, `0002_nombre.sql`, etc. se aplican en orden en una transacción protegida por bloqueo asesor. Si alguna falla, se revierte todo el lote pendiente. El checksum normaliza LF/CRLF para permitir checkouts en Windows/Linux. No editar ni eliminar SQL aplicado: agregar una nueva migración. El SQL no debe contener `BEGIN`/`COMMIT`, operaciones no transaccionales ni llamadas externas. No se ofrece un comando de reversión destructiva automática.

Los instantes se almacenarán en `timestamptz(3)` y se exponen como ISO UTC; las fechas de calendario en `date` se devuelven como `YYYY-MM-DD`, sin conversión a la zona del equipo. Las conexiones fijan UTC. `businessDayBounds` transforma días inclusivos de `America/Argentina/Buenos_Aires` en un intervalo `[inicio, finExclusivo)`, usando las reglas de zona de PostgreSQL; no se fija manualmente UTC−3 ni se presupone que todo día dura 24 horas.

`withTransaction` reserva un único cliente para todo el trabajo y confirma o revierte antes de liberarlo; una conexión rota se descarta. Usar consultas parametrizadas y el cliente recibido, sin `pool.query` dentro de la transacción. No incluir llamadas a proveedores ni reintentos automáticos. Las funciones descritas debajo preservan las transacciones de ajustes, preparación e inicio de cobro. En efectivo, la recepción y la consolidación se invocan en **dos transacciones independientes**, para conservar el pago conocido aunque falle el efecto comercial.

Se fija `minimatch` 11.0.1 mediante `overrides` para corregir [GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249) en las dependencias del linter. Revisar ese ajuste al actualizar ESLint/typescript-eslint y volver a ejecutar lint y typecheck.

Referencias: [TypeScript en Node 24](https://nodejs.org/docs/latest-v24.x/api/typescript.html), [errores en Express](https://expressjs.com/en/guide/error-handling/), [configuración de typescript-eslint](https://typescript-eslint.io/getting-started/), [transacciones de node-postgres](https://node-postgres.com/features/transactions), [tipos de node-postgres](https://node-postgres.com/features/types), [numeric en PostgreSQL](https://www.postgresql.org/docs/18/datatype-numeric.html) y [fechas y zonas en PostgreSQL](https://www.postgresql.org/docs/18/datatype-datetime.html).

## Gestión de Cajeros

Todas las rutas siguientes requieren sesión Web de Administrador; las escrituras requieren además el `Origin` configurado. Cajero y canal Mobile reciben 403. Se rechazan campos adicionales, incluidos `role` e `id`. Los datos públicos son `id`, `username`, `displayName` y `active`; nunca se devuelven hashes o contraseñas.

| Método y ruta bajo `/api` | Entrada y resultado |
|---|---|
| `GET /cashiers?after=<uuid>` | `{cashiers, next}`; hasta 100 filas ordenadas por UUID inmutable. `after` es opcional; usar `next` hasta recibir `null`. |
| `GET /cashiers/:id` | `{cashier}`; solo Cajeros. |
| `POST /cashiers` | `{username, displayName, password}`; crea habilitado, responde 201 con `{cashier}`. |
| `POST /cashiers/:id/identity` | `{username, displayName}`; modifica datos identificatorios. |
| `POST /cashiers/:id/activation` | `{active: boolean}`; desactiva/reactiva sin borrar. |
| `POST /cashiers/:id/password` | `{password}`; asigna contraseña sin requerir la anterior ni modificar la habilitación. |

Las modificaciones responden 200 con `{cashier}`. Usuario único sin distinción de mayúsculas, con la validación de [AUTH.md](AUTH.md); nombre identificatorio de 1–120 caracteres, sin saltos de línea ni NUL. Contraseña con la política central de autenticación. Datos inválidos reciben 400, usuario duplicado 409 (`USERNAME_TAKEN`) y UUID inexistente o del Administrador 404. No hay borrado ni cambio de rol.

Cada escritura es atómica. El trigger existente serializa desactivación/restablecimiento con login e invalida las sesiones de ambos canales incluso tras reactivar. El UUID y las referencias existentes se conservan; la atención administrativa de ventas pendientes se describe en la sección de cancelación y resolución. La paginación consulta el estado actual, no una instantánea: volver a la primera página para incluir altas concurrentes.

## Catálogo de productos

Todas las rutas requieren sesión. Administrador consulta activos e inactivos desde Web/Mobile; Cajero consulta únicamente activos. Bajo stock está reservado al Administrador en ambos canales y devuelve solo activos con `stock <= minimumStock`, incluido cero. Las escrituras requieren Administrador Web y el `Origin` configurado; ni un Bearer Mobile ni cabeceras que declaren otro rol/canal conceden permiso.

| Método y ruta bajo `/api` | Entrada y resultado |
|---|---|
| `GET /products?after=<uuid>` | `{products, next}`; catálogo autorizado, saldo global y datos de cada producto. |
| `GET /products/low-stock?after=<uuid>` | Mismo formato y paginación, limitado al bajo stock actual autorizado. |
| `GET /products/:id` | `{product}`; inexistente o inactivo consultado por Cajero recibe 404. |
| `POST /products` | `{code, name, description, price, minimumStock}`, con `barcode` opcional; crea activo con stock cero y devuelve 201 con `{product}`. |
| `POST /products/:id/details` | Mismos cinco campos; opcionalmente `barcode` y `expectedBarcodeVersion` juntos. Modifica datos de catálogo y devuelve 200 con `{product}`. |
| `POST /products/:id/activation` | `{active: boolean}`; activa/desactiva sin alterar saldo ni referencias; devuelve 200 con `{product}`. |

`product` contiene `id`, `code`, `name`, `description`, `price`, `minimumStock`, `stock`, `active`, `barcode` y `barcodeVersion`. `price` es texto decimal positivo en ARS, precio final con IVA 21% incluido, sin cálculo fiscal adicional. La entrada admite hasta dos decimales y la salida siempre dos (`"15.2"` → `"15.20"`); rechaza números JSON, notación exponencial, coma decimal y fracciones de centavo, sin redondear. Código interno de 1–64 caracteres y nombre de 1–120, sin saltos de línea ni NUL; descripción de hasta 2000, multilínea y sin NUL. Se recortan espacios exteriores de esos campos; el código de barras tiene el contrato exacto siguiente. El código interno se compara exactamente y distingue mayúsculas; su unicidad incluye productos inactivos y se impone en PostgreSQL bajo concurrencia. El mínimo es un número JSON entero entre 0 y 2147483647, límite técnico del `integer` utilizado para unidades de stock.

Se rechazan campos adicionales, incluido `stock`, `id` o `active` en alta/edición de datos. Entrada inválida responde 400 y código ocupado 409 (`PRODUCT_CODE_TAKEN`); no se guardan cambios parciales. Las actualizaciones escriben solo sus columnas en una sentencia atómica: editar datos y activar/desactivar no sobrescribe un saldo concurrente. La repetición de un alta con código ocupado recibe 409; no hay reintentos automáticos. Los triggers impiden cambiar el UUID o eliminar físicamente un producto. Las ventas futuras deben referenciar ese UUID y guardar sus propios datos/precios históricos.

### Códigos de barras

Solo Administrador Web mantiene este dato, con las mismas comprobaciones de sesión/origen del catálogo. La unicidad se impone con una restricción PostgreSQL sobre texto con collation `C`, incluyendo inactivos y escrituras concurrentes; se permiten múltiples ausencias `NULL`. Desactivar no libera el valor. Retirarlo mediante `null` permite asignarlo a otro producto, sin cambiar UUID, renglones previamente preparados, precios históricos ni referencias.

| Operación | Tratamiento de ausencia y concurrencia |
|---|---|
| Alta | Omitir `barcode` o enviar `null` crea sin código. Enviar texto válido lo asigna. No se acepta versión en el alta. |
| Edición sin `barcode` | Conserva el código y su versión, aunque otro operador los haya cambiado. No admite `expectedBarcodeVersion` aislado. Los clientes existentes siguen usando sus cinco campos. |
| Edición con `barcode` | Exige también `expectedBarcodeVersion`, copiada de la última lectura revisada. Texto asigna/reemplaza; `null` retira explícitamente. |

`barcodeVersion` se devuelve como cadena decimal de `bigint` (ejemplo `"0"`), sin convertirla a `number`. Aumenta con cada cambio efectivo de código, incluido retiro y A → B → A; editar otros datos, activar/desactivar o conservar el mismo código no la aumenta. Una edición con versión antigua devuelve 409 `PRODUCT_BARCODE_CHANGED` y no guarda **ninguno** de los campos del envío. Consultar y revisar nuevamente antes de reenviar; no reintentar automáticamente con la versión nueva. Una colisión devuelve 409 `PRODUCT_BARCODE_TAKEN`, también sin cambios parciales. Tras una respuesta perdida, consultar el producto para conocer su estado actual.

Ejemplo de edición (los cinco campos de catálogo siguen siendo obligatorios):

```json
{"code":"ART-001","name":"Artículo","description":"","price":"120.50","minimumStock":0,"barcode":"000Abc-01","expectedBarcodeVersion":"0"}
```

`GET /api/products/by-barcode?barcode=000Abc-01` devuelve `200 {product}` únicamente para una coincidencia exacta activa. Admite solo ese parámetro, una sola vez, con el formato anterior; no busca por código interno, nombre ni primera página. Requiere sesión Web de Administrador o Cajero; el canal Mobile recibe 403 y mantiene sus consultas de catálogo/detalle existentes. Sesión ausente/revocada recibe 401. Inexistente o inactivo devuelve 404 `PRODUCT_BARCODE_UNAVAILABLE`; ante una coincidencia ambigua devuelve 409 `PRODUCT_BARCODE_AMBIGUOUS`, sin elegir un producto. La restricción única evita esa ambigüedad en operación normal; su defensa se prueba con un resultado SQL inyectado, no generando duplicados en la base válida.

## Ajustes y movimientos de stock

| Método y ruta bajo `/api` | Entrada y resultado |
|---|---|
| `POST /stock/products/:id/adjustments` | `{count, reason}`; crea revisión, responde 201 con `{review}`. No cambia saldo ni genera movimiento. |
| `GET /stock/adjustments/:id` | Recupera `{review}` del mismo responsable, sin efectos. |
| `POST /stock/adjustments/:id/confirm` | `{confirmed: true}`; responde 200 con `{review}` confirmada. |
| `GET /stock/products/:id/movements?from=YYYY-MM-DD&through=YYYY-MM-DD&after=<version>` | Historial por producto y período obligatorio, `{movements, next}`. `after` es opcional. |

El conteo es un número JSON entero entre 0 y 2147483647. El motivo tiene 1–1000 caracteres después de recortar espacios exteriores; admite varias líneas, no NUL. Se rechazan campos adicionales, versiones/saldos/responsables enviados por el cliente y confirmaciones distintas de `true`. La revisión contiene `id`, `product: {id, code, name}`, `responsible: {id, username, displayName}`, `previousStock`, `expectedStockVersion`, `count`, `difference`, `reason`, `reviewedAt`, `confirmedAt`, `result` y `movementId`. Las versiones son cadenas decimales exactas de `bigint`; las fechas, ISO UTC.

Antes de confirmar, el cliente debe mostrar conteo, saldo anterior, diferencia y efecto. Puede desistir sin confirmar: la revisión conservada no reserva ni cambia existencias. Al confirmar, PostgreSQL bloquea la revisión y el producto, compara la versión y el saldo observado y registra saldo, movimiento y confirmación en la misma transacción. Si cambió el saldo devuelve 409 `STOCK_CHANGED`, sin efectos: crear otra revisión y volver a mostrar/confirmar la diferencia. El trigger incrementa la versión con cada cambio efectivo de saldo, incluso si luego vuelve al valor anterior; editar catálogo o actividad no incrementa esa versión. Los futuros escritores de stock deben conservar este control y registrar sus movimientos en la misma transacción.

El resultado es `REVIEWED` antes de confirmar, `UNCHANGED` si el conteo es igual (sin movimiento) o `ADJUSTED`. La revisión confirmada conserva el resultado: repetir su confirmación, incluso concurrentemente o después de otros ajustes, devuelve el mismo resultado sin volver a modificar stock. Tras perder una respuesta, recuperar/reconfirmar **el mismo ID**, sin crear un ajuste sustituto automáticamente. Un fallo revierte todos los efectos. No hay reintentos automáticos ni vencimiento funcional de revisiones.

El historial incluye productos inactivos, transforma ambos días inclusivos con `America/Argentina/Buenos_Aires` y entrega hasta 100 movimientos, del más reciente al más antiguo según versión por producto. Mantener producto/período al usar `next` como `after`, hasta recibir `null`. Los movimientos posteriores requieren volver a la primera página; no se reserva una instantánea. Un período sin movimientos devuelve `{movements: [], next: null}`; producto inexistente, 404; filtro inválido, 400; fallo de consulta, error HTTP, nunca una lista vacía.

La función `SECURITY DEFINER` usa nombres calificados y `search_path=pg_catalog,pg_temp`, revoca ejecución pública dentro de la migración y concede al rol HTTP solo esa operación. Sigue las precauciones de [funciones seguras de PostgreSQL](https://www.postgresql.org/docs/18/sql-createfunction.html) y usa [bloqueos de fila](https://www.postgresql.org/docs/18/explicit-locking.html). La autorización por sesión/rol/canal permanece en backend; la función además valida Administrador activo y propietario de la revisión. El rol migrador es de confianza y nunca debe utilizarse como conexión HTTP.

## Contrato HTTP de errores

```json
{"error":{"code":"NOT_FOUND","message":"Recurso no encontrado.","requestId":"identificador-generado-por-el-servidor"}}
```

| HTTP | Código |
|---|---|
| 400 | `INVALID_JSON` |
| 404 | `NOT_FOUND` |
| 409 | `USERNAME_TAKEN` |
| 409 | `PRODUCT_CODE_TAKEN` |
| 409 | `PRODUCT_BARCODE_TAKEN`, `PRODUCT_BARCODE_CHANGED`, `PRODUCT_BARCODE_AMBIGUOUS` |
| 404 | `PRODUCT_BARCODE_UNAVAILABLE` |
| 409 | `STOCK_CHANGED` |
| 409 | `SALE_CHANGED`, `SALE_FIXED`, `SALE_UNAVAILABLE` |
| 409 | `CASH_NOT_RECEIVED`, `PAYMENT_CONFLICT` |
| 413 | `PAYLOAD_TOO_LARGE` |
| 415 | `UNSUPPORTED_ENCODING` |
| 500 | `INTERNAL_ERROR` |

Se aceptan objetos/arreglos JSON de hasta 100 KiB, sin cuerpos comprimidos. Este límite técnico no define una cantidad comercial de ítems. Las rutas inexistentes responden JSON; los errores inesperados ocultan mensajes internos y trazas. Cada solicitud recibe un `X-Request-Id` nuevo, independiente del enviado por el cliente. El diagnóstico de un error 500 contiene únicamente nivel, código e identificador; no registra cuerpos, consultas, cabeceras ni valores de configuración. Las respuestas incluyen `Cache-Control: no-store` y `X-Content-Type-Options: nosniff`.

## Preparación de ventas

| Método y ruta bajo `/api` | Entrada y resultado |
|---|---|
| `POST /sales` | `{ id, items: [{ productId, quantity }] }`; UUID estable elegido antes del primer envío. Devuelve 201 y `{ sale }`. |
| `POST /sales/:id/preparation` | `{ expectedRevisionId, items }`; reemplaza cantidades/productos y genera una nueva revisión con el catálogo vigente. |
| `POST /sales/:id/review` | `{ expectedRevisionId }`; conserva cantidades/productos y genera una nueva revisión del detalle y total vigentes. |

Se exige al menos un producto, cantidades enteras positivas hasta `2147483647` y actividad/stock suficientes para la cantidad acumulada por UUID. Los repetidos se suman antes de validar. Se rechazan campos adicionales, cantidades fraccionarias, desbordes y precios/totales/responsables enviados por el cliente. PostgreSQL calcula subtotales y total con `numeric`; la API devuelve importes como cadenas con dos decimales, incluidos los que superan el entero seguro de JavaScript. Los precios son finales con IVA incluido; no se aplican descuentos ni se calcula fiscalidad en esta tarea.

`sale` contiene `id`, `responsible` (`id`, `username`, `displayName` históricos), `state`, `currency`, `createdAt`, `fixedAt`, `revisionId`, `reviewedAt`, `total`, `itemCount`, `items` y `next`. Cada renglón incluye `productId`, `code`, `name`, `description`, `quantity`, `unitPrice` y `subtotal`. Una respuesta devuelve hasta 100 renglones ordenados por UUID; si hay más, `next` permite continuar con `after` y el mismo `revisionId`. No hay un límite comercial de 100 renglones; sigue aplicándose el límite HTTP de 100 KiB por cuerpo. Si cambió la revisión entre páginas, devuelve 409 y exige volver a consultar.

Crear nuevamente el mismo UUID con las mismas cantidades acumuladas de su revisión actual recupera esa revisión sin duplicar venta ni cambiar su precio; otro detalle devuelve 409. Ante una respuesta perdida, consultar el mismo UUID. Editar/revisar exige la revisión actual: dos cambios simultáneos no se pisan y las revisiones anteriores permanecen inmutables. Preparar, consultar, corregir o desistir no reserva existencias, no descuenta saldo y no genera movimientos; distintas ventas pendientes pueden incluir las mismas unidades.

### Aceptación del detalle al iniciar el cobro

`sgci.fix_sale_for_collection` verifica la revisión explícitamente aceptada por el operador. El inicio de efectivo la invoca dentro de `sgci.start_cash_payment`: fijación del detalle y creación/recuperación del pago lógico único comparten una transacción. Si falla la escritura del pago, también se revierte la fijación. `fixSaleForCollection(client, principal, id, { revisionId, accepted: true })`, en `src/sales/service.ts`, conserva el adaptador interno para una transacción abierta; no existe una ruta HTTP para fijar el detalle por separado.

La función verifica nuevamente usuario activo, responsable, revisión, actividad, cantidades, stock, precios y total. Bloquea venta y productos en orden estable hasta commit/rollback. Un cambio de precio o de datos del producto exige obtener una nueva revisión, mostrarla y aceptarla expresamente; aceptar un identificador anterior nunca autoriza otro importe. Una aceptación válida fija `fixedAt` y preserva productos, cantidades, precios y total históricos. Repetirla sobre la misma revisión fijada es idempotente; los cambios posteriores del catálogo no alteran ese detalle. Las tablas históricas tienen restricciones y triggers de inmutabilidad; el rol HTTP solo escribe mediante funciones acotadas con acceso público revocado, nombres de tablas calificados y `search_path=pg_catalog,pg_temp`.

Errores de preparación: 400 para entrada inválida, 401 sin sesión, 403 para canal/origen no autorizado, 404 para venta inexistente o ajena y 409 con `SALE_CHANGED` (volver a revisar), `SALE_UNAVAILABLE` (producto/stock no disponible) o `SALE_FIXED` (detalle ya fijado). Los mensajes no exponen SQL ni credenciales.

## Efectivo y confirmación comercial

| Método y ruta bajo `/api` | Entrada y resultado |
|---|---|
| `POST /sales/:id/cash-payment` | `{ revisionId, accepted: true }`; acepta el detalle vigente, lo fija y crea/recupera el pago `EFECTIVO/PENDIENTE`. Devuelve 200 y `{ sale }`, sin reservar stock ni declarar dinero recibido. |
| `POST /sales/:id/cash-payment/receive` | `{ paymentId, received: true }`; exige la declaración explícita de recepción, conserva el pago `APROBADO` y luego intenta la confirmación comercial. Devuelve 200 y `{ sale }` con el estado realmente persistido. |

Todas las respuestas de venta, incluido `GET /sales/:id`, agregan `confirmedAt`, `fiscalObligation`, `consolidation` y `payment`. Antes del inicio, `payment` es `null`; después contiene `id`, `method`, `state`, `amount` decimal exacto, `currency`, `createdAt`, `receivedAt` y `responsible` histórico. `consolidation` contiene `requiresAdministrator`, `reason` y `blockedAt`; sin impedimento son `false`, `null`, `null`. Antes de confirmar, fecha y obligación fiscal son `null`. La consulta solo lee; nunca cobra ni consolida.

La recepción se confirma en PostgreSQL **antes** de iniciar otra transacción de consolidación. Esta bloquea venta, pago y productos en orden estable, revalida actividad y stock, y conserva los precios ya fijados aunque cambie el catálogo. Confirma `CONFIRMADA`, fecha, obligación fiscal `PENDIENTE`, descuento de existencias, versión de saldo y un movimiento por producto de forma atómica. No emite un comprobante ni acredita ARCA; la identificación de obligación no completa RF-22. Dos ventas pueden iniciar cobro por la última unidad, porque no hay reservas; solo una puede consumirla.

Repetir inicio/recepción sobre los mismos identificadores, incluso concurrentemente o después de perder una respuesta, no duplica pagos, confirmaciones ni movimientos. Si la ejecución se interrumpe tras persistir la recepción y antes de registrar un resultado comercial, una repetición explícita de recepción puede completar la consolidación pendiente. Un impedimento ya registrado requiere la acción de resolución administrativa. No hay reenvíos automáticos. Ante un error de conexión/sentencia al consolidar se intenta conservar el impedimento en otra transacción; si la base sigue inaccesible se devuelve un error HTTP, sin afirmar que el cobro se perdió. Al recuperar conexión, consultar la misma venta para conocer su estado.

La cuenta debe estar activa para una nueva declaración. Si se desactiva después de persistirla, el backend puede terminar el hecho ya aceptado; esto no habilita nuevas acciones de la cuenta desactivada. Restricciones, permisos y triggers conservan la unicidad e inmutabilidad del pago y la historia de la venta. La Web ofrece preparación/cobro y resolución administrativa; devoluciones y proveedores externos siguen pendientes.

## Consulta comercial e histórica de ventas

| Método y ruta bajo `/api` | Entrada y resultado |
|---|---|
| `GET /sales?from=YYYY-MM-DD&through=YYYY-MM-DD&state=PENDIENTE&after=<cursor>` | Período obligatorio, estado y cursor opcionales. Devuelve `{ sales, next }`, hasta 100 resúmenes. |
| `GET /sales/:id` | Devuelve `{ sale }` con el resumen y los renglones históricos; admite `after=<productId>&revisionId=<uuid>` para continuar el detalle. |

El resumen conserva los campos comunes de `sale` descritos en preparación y efectivo, sin `items`, `itemCount` ni `next` de renglones. Incluye responsable histórico, fecha de registro, revisión, fijación y confirmación, estado, moneda, total exacto, pago y situación de consolidación/fiscalidad. Las fechas se serializan en ISO UTC y los importes como cadenas ARS con dos decimales. El detalle agrega los renglones paginados de su revisión: un cambio posterior de catálogo o de cuenta no reemplaza los datos históricos. Si se reemplaza la revisión pendiente entre páginas, responde 409 `SALE_CHANGED`; volver a la primera página. Una revisión fijada conserva sus renglones.

El listado ordena por registro descendente y UUID descendente como desempate. Usar `next` como `after`, conservando exactamente período y estado, hasta recibir `null`. El cursor está limitado a 512 caracteres, validado y ligado a esos filtros; no es una credencial. La paginación usa la última fecha/UUID, sin `OFFSET`. Cada página consulta el estado persistido actual, no una instantánea de toda la navegación: altas y cambios de estado requieren volver a la primera página. Pago, estado, revisión y detalle de cada respuesta se leen en una única sentencia, sin mezclar resultados de transacciones sin commit.

## Verificaciones

Desde `backend/`:

```powershell
npm test
npm run lint
npm run typecheck
```

`npm test` no requiere PostgreSQL: cubre HTTP, configuración, diagnóstico seguro y valores monetarios/fechas. Para la suite de integración, crear con `psql` como administrador una base desechable y un rol de prueba separado:

```sql
CREATE ROLE sgci_test LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE;
\password sgci_test
CREATE ROLE sgci_test_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE;
\password sgci_test_app
CREATE DATABASE sgci_integration_test OWNER sgci_test;
REVOKE ALL ON DATABASE sgci_integration_test FROM PUBLIC;
GRANT CONNECT ON DATABASE sgci_integration_test TO sgci_test_app;
```

```powershell
if (-not (Test-Path .env.test)) { Copy-Item .env.test.example .env.test }
# Completar PGPASSWORD y SGCI_TEST_APP_PASSWORD; comprobar la base desechable seleccionada.
npm run test:integration
```

La suite exige `NODE_ENV=test`, nombre de base `sgci_*test` y `SGCI_TEST_ALLOW_RESET=yes`: **elimina y reconstruye el esquema `sgci` de esa base de pruebas**. No usar una base compartida o con información que se quiera conservar. No lee `.env`; una configuración ausente falla y no se omiten silenciosamente pruebas. El rol de prueba debe ser dueño de su base, pero no necesita superusuario: la interrupción controlada de conexión afecta otra sesión del mismo rol.

La integración comprueba migración desde vacío, repetición/concurrencia, rollback de DDL e historial, detección de cambios en SQL aplicado, importes y fechas de ida/vuelta, commit/rollback local, conexión perdida, límites diarios y arranque HTTP real. La suite de autenticación agrega el Administrador inicial, permisos del rol HTTP de prueba, sesiones, revocación, límites de intentos y contrato HTTP, según [AUTH.md](AUTH.md). Los fallos se inducen en pruebas, sin rutas de error expuestas en la aplicación. Las pruebas de infraestructura no acreditan por sí solas reglas comerciales, respaldo/restauración, rendimiento académico ni integraciones MP/POS/ARCA.

## Cancelación y resolución administrativa

| Operación | Cuerpo | Condiciones y efecto |
|---|---|---|
| `POST /api/sales/:id/cancel` | `{revisionId,paymentId,confirmed:true,noCashReceived:true}`; `paymentId:null` si no existe | Responsable de la propia, o Administrador sobre Cajero desactivado. Solo nunca confirmada, sin cobro o con negativo definitivo; efectivo pendiente exige declaración de no recepción. Cierra venta y, si corresponde, ese pago pendiente como CANCELADO. Sin movimiento ni restitución. |
| `POST /api/sales/:id/resolve` | `{paymentId,confirmed:true}` | Solo Administrador, pago APROBADO. Revalida productos activos, stock e importe de la revisión pagada. Confirma una sola vez, descuenta cantidades históricas, conserva originador y registra resolutor. Si no puede, devuelve 409 y conserva PENDIENTE/APROBADO e impedimento. |

**Definición del equipo del 11/11/2026:** para efectivo iniciado y todavía PENDIENTE, se autorizó cancelar únicamente con declaración explícita de dinero no recibido y ausencia de incertidumbre; puede declararla el responsable o el Administrador si ese Cajero está desactivado. El pago se conserva CANCELADO. Dinero recibido, duda o pago APROBADO impiden ese cierre. Esta definición no autoriza simular devoluciones ni sustituye las confirmaciones académicas pendientes.

La lectura agrega `resolution` (o `null`) con acción, fecha, responsable histórico, declaración y anterior impedimento/fecha. Los datos comerciales son iguales en Web/Mobile; las capacidades dependen de rol/canal/propiedad. No se expone la actividad actual de cuentas como dato comercial. Un cambio de nombre posterior no reescribe identidades históricas.

Cancelación, inicio/recepción y confirmación bloquean la misma venta; las condiciones de cuenta se bloquean al autorizar y los productos se bloquean en orden estable al consolidar. La referencia de revisión/pago evita cerrar un estado distinto del revisado. La reiteración del mismo cierre devuelve el resultado conservado sin cambiar resolutor/fecha; una venta CANCELADA no se reutiliza ni acepta otro cobro. Una pérdida de respuesta exige consultar esa referencia. Las lecturas no ejecutan consolidaciones.

Una resolución administrativa exitosa y todos sus movimientos se confirman en una transacción. Si falla un producto o la persistencia, se revierten todos sus efectos y permanece la aprobación del pago con el impedimento original; no se registra una resolución exitosa. La venta conserva al originador; el movimiento VENTA y `resolution.responsible` identifican al Administrador que realizó la confirmación excepcional. Reiterar la recepción normal del Cajero sigue sin superar un impedimento establecido.

## Registro de devolución externa

```json
{
  "paymentId": "UUID del cobro conservado",
  "amount": "1234.56",
  "refundedOn": "2026-11-12",
  "reason": "Motivo de la devolución total",
  "returned": true,
  "receiptReference": null,
  "missingReceiptReason": null
}
```

Todos los campos son obligatorios, incluidos los `null`. `amount` es texto decimal exacto ARS y debe coincidir con el total del pago APROBADO de esa venta. `returned` debe ser literalmente `true`. `refundedOn` es una fecha de calendario `AAAA-MM-DD`, no posterior al día del registro en Buenos Aires; no admite una intención futura. Se conserva separada de la hora en que SGCI recibió la declaración del cobro, que no prueba la fecha física del hecho externo. Motivo y justificación admiten hasta 500 caracteres; referencia, hasta 200; sin campos vacíos ni caracteres de control. Venta/pago identifican el medio y moneda originales; responsable, identidad histórica y fecha/hora de registro se obtienen en backend. No se aceptan esos datos como campos manipulables del cliente.

En efectivo, la declaración administrativa es la evidencia mínima; `receiptReference` solo se informa si existe y `missingReceiptReason` es `null`. Para los códigos de medio `MERCADO_PAGO`/`POS`, el esquema exige referencia de la constancia entregada o justificación explícita de su ausencia, nunca ambas ni ninguna. Es una restricción local preparada para las futuras integraciones: actualmente solo se pueden originar pagos en efectivo. No se habilitan cobros manuales MP/POS ni se acredita evidencia de proveedores con esos códigos.

Solo hay un registro por venta y pago. Repetir la misma declaración devuelve el registro conservado, sin sustituir su fecha o responsable. Datos diferentes devuelven 409 `REFUND_CONFLICT`; ante una respuesta perdida, consultar antes de reintentar. La historia no puede editarse ni borrarse. Campos inválidos producen 400; pago no aprobado/importe distinto, 409 `PAYMENT_CONFLICT`; referencia de pago desactualizada, 409 `SALE_CHANGED`.

Registrar no modifica importes, estado del pago, estado de venta, stock ni movimientos. Una venta CONFIRMADA permanece así con su obligación fiscal pendiente hasta la anulación correspondiente. Una PENDIENTE devuelta no puede confirmarse después: `actions.confirm` es falso y la resolución administrativa responde 409 `SALE_REFUNDED`; la reiteración normal de recepción conserva el resultado pendiente sin descontar stock. El cierre CANCELADA con dinero devuelto requiere la acción separada descrita a continuación.

Registro y confirmación bloquean la misma venta. Si la devolución persiste primero, queda prohibida la confirmación; si confirma primero, se admite el registro posterior y la venta permanece CONFIRMADA. Una protección SQL adicional rechaza transiciones directas incompatibles. El registro renueva la versión de fila sin alterar sus datos comerciales para que una confirmación desde un snapshot `REPEATABLE READ` anterior falle por serialización. Fallos transaccionales revierten el registro completo; el pago original se conserva.

## Cierre de pendiente devuelta

La función `cancel_refunded_sale` bloquea cuenta, venta y pago en el mismo orden que el registro de devolución. Solo una venta nunca confirmada pasa de PENDIENTE a CANCELADA. No crea ni cambia devoluciones, no cambia la aprobación del pago, no mueve stock ni genera obligación fiscal. Conserva originador, renglones e importes; `resolution` registra el Administrador, fecha, impedimento anterior y `refundId`, con `noCashReceived:false`. La cancelación ordinaria sigue exigiendo ausencia de cobro y no acepta este cierre como esa declaración.

Repetir el mismo cierre devuelve el resultado persistido sin modificar fecha ni responsable. Los intentos concurrentes se serializan por venta. Si falla el cierre, la transacción revierte ese intento y la devolución previa sigue registrada; consultar antes de reintentar. La reiteración de una recepción ya declarada conserva el resultado histórico sin volver a cobrar ni confirmar la venta cerrada.

## Gastos

| Método y ruta | Entrada y respuesta |
|---|---|
| `POST /api/expenses` | Cuerpo estricto `{id,spentOn,concept,amount}`; 201 `{expense}`. |
| `GET /api/expenses?from=YYYY-MM-DD&through=YYYY-MM-DD` | `{expenses,next}`, máximo 100 registros; `state=VIGENTE` o `BAJA` opcional, sin filtro incluye ambos. `after` permite continuar. |
| `GET /api/expenses/:id` | 200 `{expense}`, incluso si está dado de baja; inexistente 404. |
| `POST /api/expenses/:id/void` | Cuerpo estricto `{confirmed:true}`; 200 `{expense}` con baja lógica definitiva. |

`id` es un UUID generado por el cliente para **una sola carga** y conservado ante doble envío o respuesta perdida. Repetir ese UUID con el mismo responsable, fecha, concepto normalizado e importe devuelve el registro existente sin duplicarlo, incluso si ya fue dado de baja; con otros datos devuelve 409 `EXPENSE_CONFLICT`. Una nueva carga usa otro UUID. No usar un UUID nuevo para reintentar una respuesta incierta: consultar el anterior o reenviar exactamente la misma operación.

`spentOn` es la fecha del gasto, `YYYY-MM-DD` real entre 0001-01-01 y 9999-12-31, sin hora ni conversión de zona. `concept` es texto no vacío de hasta 500 caracteres Unicode, sin controles; se retiran espacios exteriores. `amount` es texto decimal positivo ARS, hasta dos decimales, con punto y hasta 100 caracteres de entrada como límite técnico. Se conserva con `numeric`/centavos `bigint`, nunca aritmética binaria. No se aceptan moneda alternativa, categorías, responsables, estado ni campos adicionales. Datos inválidos devuelven 400 `INVALID_INPUT`; permisos 403 y sesión inválida 401.

Cada `expense` conserva `id`, `spentOn`, `concept`, `amount` (texto con dos decimales), `currency:ARS`, `state`, `registeredAt` ISO UTC y `responsible:{id,username,displayName}`. La baja agrega `void:{registeredAt,responsible}`; antes es `null`. Los datos identificatorios de ambos responsables son snapshots, además de referencias a sus cuentas. No existen endpoints de edición, eliminación física o reactivación. La cuenta Administrador inicial sigue fuera del mantenimiento de Cajeros.

El período es inclusivo y usa **fecha del gasto**, independiente de la fecha/hora de registro o baja. Se ordena por fecha descendente y UUID descendente, ambos inmutables; el cursor está ligado al período/estado y no sustituye la autorización. Rechaza períodos invertidos, fechas inválidas, parámetros desconocidos y cursores incompatibles. Las páginas son consultas actuales; no constituyen una instantánea de todo el recorrido frente a altas/bajas concurrentes. Reiniciar la consulta tras una corrección.

Para corregir, primero confirmar la baja del original y luego realizar una **eventual nueva carga independiente**. No se edita ni se reactiva el original, y no se infiere una relación entre gastos por compartir fecha/concepto/importe. Si se desiste, falla o se interrumpe la nueva carga, la baja anterior permanece y el original sigue excluido. Repetir la baja conserva su primera fecha y responsable. Las sumas vigentes deben incluir exclusivamente `voided_at IS NULL`: el original dado de baja nunca se suma junto con la nueva carga. El cálculo agregado se consulta en [Resumen comercial](#resumen-comercial).

## Resumen comercial

Responde 200 con `{summary}`. Por ejemplo, tres ventas confirmadas por ARS 3,00 y gastos vigentes por ARS 1,35:

```json
{"summary":{"from":"2026-11-14","through":"2026-11-14","timeZone":"America/Argentina/Buenos_Aires","currency":"ARS","salesCount":"3","salesTotal":"3.00","expensesTotal":"1.35","difference":"1.65"}}
```

`salesCount` cuenta ventas, no unidades ni renglones, y es una cadena de entero decimal para conservar la precisión de `count(*)`. Los tres importes son cadenas decimales exactas de dos posiciones, incluso fuera del entero seguro de JavaScript. `difference` es vendido menos gastos vigentes y puede ser negativa; **no representa ganancia**. Sin operaciones, cantidad `"0"` e importes `"0.00"`. Un fallo de base produce error HTTP seguro, nunca ceros aparentes.

Se incluyen todas las ventas que **siguen CONFIRMADA**, por `confirmed_at`, usando el total de su revisión histórica fijada. No intervienen la fecha de registro, el catálogo actual ni la actividad del responsable. Los límites comprenden los días completos de Buenos Aires: desde el inicio de `from` hasta antes del inicio del día siguiente a `through`, según las reglas de zona de PostgreSQL, incluidos cambios históricos de horario. Los gastos se suman por su `spent_on` inclusivo y únicamente si `voided_at IS NULL`; una baja posterior los excluye al volver a consultar su período original.

Una sola sentencia SQL obtiene ambos agregados de la misma instantánea de PostgreSQL. Suma cada conjunto antes de combinarlos, evitando multiplicar ventas por gastos, renglones, pagos o devoluciones. Abarca todo el intervalo, sin limitarse a una página ni traer filas comerciales al proceso; cuenta con el nuevo índice parcial de confirmaciones y el índice vigente de gastos por fecha. Cada nueva consulta refleja los commits visibles al comenzar esa sentencia, sin mantener una instantánea entre solicitudes ni escribir historia comercial.


## Evidencia del corte de entrega

Resultados y limitaciones del ensayo del 16/11/2026 en [Validación del corte](../docs/VALIDACION_ENTREGA.md). Los comandos anteriores permiten repetir verificaciones; su presencia no significa que se hayan ejecutado nuevamente al publicar esta copia.
