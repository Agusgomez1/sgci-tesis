# Web SGCI

## Corte del 27 de noviembre de 2026

Versión de producto `79c83e87a747a0d04eb9cbd057187341b4f7682f`. [Instalación vigente](../docs/entrega-2026/instalacion/Web.md) · [Documentación académica](../docs/entrega-2026/README.md). Efectivo operativo. Adaptadores y conciliación externos preparados localmente con cobros bloqueados. Fiscalidad en desarrollo. La guía vigente utiliza una instalación aislada y las 22 migraciones.

## Antecedentes de la entrega anterior

Las instrucciones, conteos y resultados siguientes pertenecen a la entrega anterior. Para instalar la versión actual, usar la guía vigente enlazada arriba.

Web React + Vite con inicio/cierre de sesión, Conexión, catálogo, ventas propias en efectivo, historial compartido, resolución y registro de devoluciones externas. Incluye gestión administrativa de Cajeros, stock, gastos y consulta del resumen comercial. Usa la autenticación del backend para ambos roles; la consulta pública `GET /api/health` conserva los estados de carga, error, vacío y desconexión. Mercado Pago, POS, fiscalidad y anulación siguen pendientes.

## Ejecutar localmente

Para una primera demostración conjunta con Android, seguir el [recorrido desde un checkout limpio](../README.md#instalación-desde-un-checkout-limpio) y [los perfiles HTTPS aislados](#demostración-https-en-perfiles-aislados). El siguiente recorrido HTTP es una alternativa de desarrollo local; no acredita cifrado.

Requisitos: Node.js 24.15.0 o posterior de la rama 24, npm 11 y el backend preparado con PostgreSQL, todas las migraciones y permisos según [sus instrucciones](../backend/README.md). Preparar el Administrador mediante `npm run admin:create` con configuración privada; no hay credenciales públicas ni registro de usuarios desde la pantalla de ingreso. Configurar `AUTH_WEB_ORIGIN=http://127.0.0.1:5173` en el backend para este recorrido. Chrome y Edge sobre Windows 11 son los navegadores previstos en la especificación funcional.

En una terminal, desde la raíz del repositorio:

```powershell
cd backend
npm start
```

En otra terminal, también desde la raíz:

```powershell
cd web
npm ci
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
npm run dev
```

Abrir `http://127.0.0.1:5173` e ingresar con la cuenta preparada. **Conexión** permite consultar la disponibilidad sin iniciar sesión. Si el backend está detenido, la Web informa que no puede comprobar la sesión y permite reintentar. La aplicación Web no ejecuta migraciones ni prepara al Administrador inicial. No ejecutar estos servidores de desarrollo como despliegue público.

| Variable | Uso |
|---|---|
| `VITE_API_BASE_URL` | Obligatoria en la Web. Ejemplo: `/api`. Se incorpora al cliente al compilar. |
| `SGCI_API_PROXY_TARGET` | Origen HTTP(S) del backend para el proxy local de Vite; por defecto `http://127.0.0.1:3000`. Sin ruta, parámetros ni credenciales. No se incorpora al cliente. |

Las direcciones rechazan credenciales, parámetros, fragmentos, protocolos distintos de HTTP(S) y entradas mal formadas. Una base de API ausente o inválida bloquea la consulta con un estado visible; no muestra el valor recibido. **Todo valor `VITE_*` es público:** no usarlo para contraseñas, tokens o configuración de PostgreSQL/proveedores. Los archivos `.env` quedan fuera de Git. Reiniciar Vite después de cambiarlos; recompilar si cambia la configuración de una distribución.

El recorrido local usa `/api` en el mismo origen: Vite reenvía esa ruta al backend sin modificar sus permisos. El acceso con sesión rechaza una base de API de otro origen antes de enviar credenciales. No se habilita CORS con credenciales. El origen de `AUTH_WEB_ORIGIN` debe coincidir exactamente con la dirección abierta en el navegador; `localhost` y `127.0.0.1` son distintos.

Para compilar y revisar el artefacto local con la misma configuración:

```powershell
npm run build
npm run preview
```

## Sesión Web

El cliente usa cookies HttpOnly con `credentials: same-origin`, sin Bearer, redirecciones automáticas ni caché. No guarda contraseñas, tokens ni identidad en localStorage/sessionStorage. Vacía la contraseña al enviar el formulario y evita el doble envío. Mensajes genéricos distinguen rechazo, bloqueo temporal, configuración e incertidumbre de conexión, sin reflejar cuerpos de error privados.

Se comprueba la sesión al abrir/recargar, recuperar foco y navegar. Ante 401 se vuelve al ingreso; ante fallo de red se oculta la identidad hasta una verificación explícita. Un temporizador local también oculta datos tras 30 minutos sin verificación o al vencimiento absoluto recibido; no realiza polling ni renueva la sesión. La decisión final de vigencia sigue en el backend. Revocaciones en otras pestañas o por administración se reconocen en la siguiente verificación; las operaciones protegidas deben seguir validándose en servidor.

Cerrar sesión requiere un 204 del backend o un 401 que confirme que la credencial ya no es válida. Si se pierde la respuesta, se informa que el cierre no está confirmado y se ofrece reintentarlo; no se restaura el acceso por una respuesta anterior. La navegación Conexión permanece pública y no acredita una sesión ni permisos comerciales.

## Ventas en efectivo e historial

**Nueva venta** asigna una referencia estable en la URL antes de guardar. Se eligen productos activos del catálogo paginado y cantidades enteras; repetir un producto acumula unidades. Guardar valida el detalle en backend sin reservar ni descontar stock. Antes de iniciar efectivo se muestran renglones y total final; la aceptación explícita corresponde a esa revisión. Si cambió precio, actividad o stock, el servidor rechaza el inicio. **Revisar precios y disponibilidad** obtiene otra revisión y exige aceptarla nuevamente. Se pueden corregir productos/cantidades antes del cobro. Desistir de aceptar conserva la venta pendiente; no representa una cancelación.

Los importes se conservan como cadenas decimales; el cliente no recalcula precios comerciales ni envía totales. El detalle admite más de 100 renglones, paginados por revisión; exige consultarlos todos antes de aceptar o editar. La API mantiene autoridad sobre permisos, revisión, precio, stock e idempotencia. No hay nuevas dependencias, cambios de backend/migraciones ni almacenamiento comercial en el navegador.

`tests/sales.test.ts` valida contrato, centavos, estados inconsistentes, páginas y cantidades. `tests/e2e/sales.spec.ts` recorre ambos roles contra HTTP/PostgreSQL reales: acumulación/edición, precio cambiado aceptado o rechazado, stock antes/después de iniciar, recepción explícita y único movimiento VENTA, respuesta perdida en las tres escrituras, consulta ajena/histórica, filtros, paginación, vacío, desconexión y revocación. La pérdida de respuesta se induce **después** de recibir la respuesta real persistida; no acredita proveedores externos. Los productos y ventas masivas son fixtures exclusivos de la base desechable.

Para reproducir sobre builds con Vite preview, conservando los proyectos y aserciones originales:

```powershell
node --env-file=.env.e2e node_modules/@playwright/test/cli.js test --config=playwright.preview.config.ts --project=chrome-1366 --max-failures=1
```

Repetir para `chrome-1920`, `msedge-1366` y `msedge-1920`. La configuración compila dos artefactos aislados bajo `dist/` con `NODE_ENV=production`, uno con `/api` y otro sin configuración para verificar ese error. Sirve los puertos 5179/5180; los fixtures mantienen `NODE_ENV=test` y roles separados en la API/base desechables. No cambia los tiempos, reintentos ni las aserciones de los recorridos. Esta variante prueba el build; no declara resuelto el cierre nativo del servidor de desarrollo documentado anteriormente.

## Lectura de códigos en Ventas

Colocar el foco en **Código de barras**, escribir o usar un lector en modo teclado y finalizar con **Enter**. Cada lectura válida agrega una unidad; repetirla acumula, también junto con la selección manual. Se conservan ceros y mayúsculas/minúsculas. La búsqueda es exacta, independiente de la página del catálogo y sin buscar por código interno. Enter en ese campo no guarda ni inicia/recibe un cobro; mantenerlo presionado no repite la unidad.

Las lecturas se consultan por separado y sus respuestas acumulan sobre el detalle vigente por UUID. La pantalla informa las consultas pendientes y bloquea guardado y retirada de productos hasta recibirlas. Un código escrito sin Enter también impide guardar hasta enviarlo o vaciarlo. Formato inválido, producto inexistente/inactivo, ambigüedad, contrato inesperado, desconexión o límite de cantidad no agregan unidades. Los errores permanecen aunque una lectura posterior funcione: revisar el detalle, corregir/reingresar lo necesario y elegir **Revisé los errores; continuar** antes de guardar. No hay reintentos automáticos.

Salir del detalle, descartar la edición o perder/cerrar la sesión cancela las consultas y descarta respuestas tardías. No se guarda el borrador en el navegador. Retirar o reutilizar un código después de agregar un producto no cambia su UUID en el detalle. El agregado solo prepara cantidades: no reserva ni mueve stock, no fija importes ni crea cobros. El recorrido existente sigue revalidando permisos, actividad, precio y stock al guardar/iniciar, exige revisar y aceptar el total y registra la recepción de efectivo por separado. Las ventas ajenas o con importes fijados no habilitan este editor.

## Estructura y decisiones

- `src/App.tsx`: navegación inicial por fragmentos, con enlaces, historial y estado de ruta desconocida. No requiere reglas de reescritura en el servidor.
- `src/Availability.tsx`: presentación del resultado de la consulta y reintento explícito. Cancela solicitudes al salir y descarta resultados de consultas abandonadas; reemplaza el éxito anterior al volver a consultar.
- `src/api/http.ts`: transporte REST GET/POST, con plazo de 8 segundos, cancelación y resultados controlados. Las lecturas públicas omiten credenciales; sesión usa cookies del mismo origen. No refleja cuerpos de error ni diagnósticos internos.
- `src/api/session.ts`, `src/session.ts` y `src/Session.tsx`: contrato, estado de sesión y formulario; descartan respuestas abandonadas y ocultan identidad al perder la verificación.
- `src/api/availability.ts`: valida el contrato `{ "status": "ok" }` antes de mostrar disponibilidad.
- `src/Products.tsx` y `src/api/products.ts`: catálogo, detalle, mantenimiento administrativo y validación del contrato de productos.
- `src/Stock.tsx` y `src/api/stock.ts`: conteo/revisión, recuperación del ajuste por su referencia, historial y bajo stock; validación del contrato existente.
- `src/Sales.tsx` y `src/api/sales.ts`: preparación, aceptación del detalle, declaración de efectivo y consulta histórica; referencias estables y validación de importes/estados recibidos.
- `src/config.ts`: validación de direcciones; `vite.config.ts`: proxy local.
- `tests/`: pruebas de configuración y cliente; `tests/e2e/`: recorridos en navegadores reales.

React 19.3.1 y Vite 8.3.6 cumplen el stack aprobado. TypeScript 6.0.3, ESLint 10.14.0 y typescript-eslint 8.72.1 conservan la base de herramientas del backend. Se usa `fetch` nativo, CSS y navegación simple, sin bibliotecas adicionales de estado/interfaz. Playwright 1.65.0 verifica los navegadores instalados. Las versiones directas son exactas y `package-lock.json` permite reproducir la instalación. El override de minimatch 11.0.1 conserva la corrección de [GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249); revisarlo al actualizar las herramientas.

Referencias: [React con Vite](https://react.dev/learn/build-a-react-app-from-scratch), [variables de entorno de Vite](https://vite.dev/guide/env-and-mode) y [configuración de Playwright](https://playwright.dev/docs/test-configuration).

## Verificaciones

Desde `web/`:

```powershell
npm test
npm run lint
npm run typecheck
npm run build
npm run test:e2e
```

Las pruebas unitarias no necesitan servicios. La suite E2E requiere Chrome y Edge instalados, dependencias del backend y una **base PostgreSQL desechable exclusiva para E2E**, con nombre `sgci_*test`, distinta de la base de regresión backend. Esa regresión crea tablas auxiliares con referencias históricas que impiden el reinicio de datos E2E. Nunca usar datos de trabajo: antes de cada recorrido con backend, el preparador migra la base E2E, vacía productos, sesiones, contadores y usuarios, y crea dos cuentas sintéticas con contraseña aleatoria. La desactivación y las fechas vencidas se preparan directamente en esa base; no se simulan respuestas de autorización.

Preparar dos roles distintos conforme al [README backend](../backend/README.md): propietario de la base de pruebas y rol HTTP sin privilegios administrativos. Ambos necesitan CONNECT; el propietario concede los permisos mínimos de tablas al rol HTTP durante la preparación. Definir en el proceso (o en un `.env.e2e` privado basado en [.env.e2e.example](.env.e2e.example)) PG* para el rol HTTP, `SGCI_E2E_DB_USER`/`SGCI_E2E_DB_PASSWORD` para el propietario, `NODE_ENV=test` y `SGCI_TEST_ALLOW_RESET=yes`. No se toman credenciales de la base de trabajo para preparar datos. Si se usa el archivo privado:

```powershell
node --env-file=.env.e2e node_modules/@playwright/test/cli.js test
```

La suite inicia un backend propio en `127.0.0.1:3187` con origen `http://127.0.0.1:5179` y dos servidores Vite en 5179/5180. La configuración E2E fija `CI=true` en Vite para que el cierre de stdin no cierre el servidor. Ejecutar desde una terminal que permanezca abierta hasta terminar la suite. Esos puertos deben estar libres; solo detiene procesos que creó. La API usa el rol HTTP restringido; únicamente el preparador de pruebas usa el propietario. No cambiar ni compartir esta base durante la ejecución.

La conexión correcta y el backend detenido se prueban con el servidor y PostgreSQL reales. Los estados vacío, error HTTP y respuesta inesperada se inducen mediante interceptación de red en el navegador; la desconexión se induce con el modo offline del navegador. Esos casos no acreditan integraciones externas. Las capturas y trazas se generan en `test-results/`, excluido de Git.

La suite de sesión recorre ambos roles, recarga, rechazo, quinto fallo bloqueado, cierre e inutilización de la cookie anterior, inactividad, vencimiento absoluto, revocación, cierre en otra pestaña, teclado y doble envío. La pérdida de conexión y de respuesta de logout se inducen de forma controlada; las respuestas restantes provienen de la API real. Las pruebas unitarias verifican además contrato inválido, origen externo, respuestas tardías y ausencia de polling.

La disponibilidad es una lectura de vida del proceso, no una garantía sobre PostgreSQL después del arranque ni sobre pagos o fiscalidad. Su prueba no acredita autorización comercial, aplicación Mobile, TLS de despliegue, rendimiento académico ni Mercado Pago/POS/ARCA. Los módulos protegidos tienen sus verificaciones específicas a continuación. Tampoco se declara un MVP completo ni la entrega del Parcial 2 cumplida.

## Gestión de Cajeros

El Administrador accede a **Cajeros** para consultar cuentas en páginas de hasta 100, crear una cuenta habilitada, editar usuario/nombre, habilitar/desactivar o asignar una contraseña nueva. El backend valida todas las operaciones y excluye al Administrador inicial de este mantenimiento. No se eligen roles ni se borran cuentas.

Desactivar solicita confirmación con la cuenta afectada y el efecto sobre sus sesiones; cancelar conserva el estado. Restablecer contraseña informa la invalidación de sesiones Web/Mobile y exige confirmarla. Los formularios no conocen la contraseña anterior ni almacenan credenciales en el navegador. Una respuesta perdida se informa como cambio sin confirmar y exige volver a consultar antes de continuar; no se reenvía automáticamente.

## Catálogo de productos

El formulario administra código interno, código de barras opcional, nombre, descripción opcional, precio final en ARS con IVA 21% incluido y stock mínimo. Acepta coma o punto decimal sin separadores de miles y transmite el precio como texto decimal, sin conversiones de dinero a `Number`. La presentación conserva los centavos incluso en importes grandes. La creación parte de stock cero; el saldo global es de solo lectura. Los límites de texto y unidades reflejan el contrato existente, sin introducir nuevas reglas comerciales.

Desactivar exige confirmar producto, código y efecto: deja de estar disponible para nuevas ventas y conserva stock e historia, incluso con saldo positivo. Cancelar no envía la operación. Los errores corregibles preservan el formulario. Si una escritura pierde su respuesta, se informa incertidumbre y se exige consultar el estado antes de continuar; no hay reenvío automático ni éxito supuesto. Las lecturas fallidas ocultan resultados anteriores; una sesión rechazada oculta el módulo hasta verificar el acceso.

`products.test.ts` verifica contratos, paginación e importes/entradas exactos. `products.spec.ts` recorre ambos roles, alta/edición, confirmación/desistimiento de baja, reactivación, duplicados, validación, 101 productos en dos páginas, vacío, desconexión y revocación contra API/PostgreSQL reales. Solo se inducen una respuesta inválida y la pérdida de respuesta después de persistir un alta. El preparador concede al rol HTTP lectura y escritura de columnas comerciales, sin escritura de saldo, identidad ni borrado de productos.

## Códigos de barras en Productos

**Quitar código de barras** vacía el campo; el retiro se efectúa al guardar. El aviso explica que el valor quedará disponible para otro producto. Cancelar conserva la asignación. Desactivar mantiene el código reservado y los productos sin código siguen siendo válidos. El Cajero consulta el dato en productos activos y no dispone de mantenimiento; el backend rechaza escrituras no autorizadas.

Cada edición envía el código, incluido `null` si se retira, y la versión textual leída. Un duplicado tiene un mensaje distinto del conflicto del código interno. Ante una versión vencida no se guarda ningún campo: la propuesta permanece editable y **Guardar producto** queda deshabilitado. **Consultar código vigente** muestra el valor actual junto a la propuesta; **Revisé el código vigente; continuar editando** acepta esa versión sin escribir. Solo un nuevo guardado envía los cambios. Una segunda modificación concurrente vuelve a rechazarse. Si falla esa consulta se conserva la propuesta sin habilitar el guardado; si vence la sesión se oculta el editor. La respuesta perdida de una escritura conserva el tratamiento de incertidumbre del catálogo, sin reintentar automáticamente.

`product-barcodes.spec.ts` recorre alta/edición, ausencia, formato, ceros/caso, 64 caracteres, duplicados activos/inactivos, retiro/reutilización, dos formularios concurrentes, segunda carrera tras revisión, red, sesión vencida y permisos contra API/PostgreSQL reales. Los fallos de lectura y la pérdida de respuesta tras persistir se inducen expresamente; la concurrencia usa escrituras reales. Las pruebas unitarias validan formato, versiones fuera del rango seguro de `Number`, respuestas incompletas y códigos de error permitidos sin exponer mensajes privados. El preparador E2E concede escritura de `barcode`, sin conceder escritura directa de versión ni saldo.

## Stock

El conteo físico y su motivo generan una revisión sin modificar el saldo. Antes de confirmar se muestran producto, responsable, saldo anterior, conteo, diferencia y efecto. Desistir vuelve al producto sin confirmar. Si cambió la versión del saldo, la API rechaza la confirmación y la pantalla exige obtener una nueva revisión; esa nueva diferencia requiere otra confirmación explícita. Un conteo igual al saldo se confirma sin generar movimiento. Ajustar un producto inactivo no lo reactiva.

La dirección de la revisión conserva su UUID para recuperarla después de una recarga o verificación de sesión. Si se pierde la respuesta de confirmación, **Consultar resultado** lee esa misma revisión antes de habilitar cualquier nuevo envío. Una revisión aún pendiente permite confirmar explícitamente el mismo UUID; la idempotencia sigue a cargo del backend. No hay reenvíos automáticos ni almacenamiento local de credenciales. La referencia por sí sola no concede acceso.

El historial se consulta por producto y período de días completos e inclusivos de Buenos Aires, con hasta 100 movimientos por página. Muestra fecha, datos históricos del producto, saldos anterior/posterior, diferencia, responsable y motivo. Los movimientos `AJUSTE` enlazan a su revisión de origen; los movimientos `VENTA` muestran el UUID de la venta, consultable desde Ventas. No permite edición o borrado. Cambiar los filtros u obtener una respuesta inválida retira los resultados anteriores; un error de consulta se distingue de un resultado vacío. La anulación completa permanece pendiente.

La matriz E2E final aprobó **156/156 recorridos**, incluidos los 40 nuevos de stock, sin reintentos automáticos: Chrome 156.0.8078.80 y Edge 157.0.4341.42, ambos a 1366×768 y 1920×1080. Se revisaron capturas de revisión, historial, saldo cambiado, resultado incierto, bajo stock y desconexión. Dos intentos dirigidos anteriores se interrumpieron al perder el servidor Vite; una ejecución dirigida posterior aprobó 10/10. El primer intento de matriz completa se interrumpió después de 68 aprobados y un fallo de ingreso, también con `ERR_CONNECTION_REFUSED` de Vite. La repetición final se ejecutó en un proceso persistente separado, manteniendo los mismos casos y criterios; la configuración fija `CI=true` para los servidores E2E. No se estableció una causa definitiva para todos los cierres. Las trazas de los intentos y las capturas quedan en `test-results/`, fuera de Git.

## Resolución de ventas

**Cancelar venta** muestra referencia, responsable, importe y efecto definitivo sin restitución de stock. Exige declarar expresamente que no se recibió dinero ni existe incertidumbre, conforme a la definición confirmada por el equipo el 11/11/2026. Desistir no modifica nada. Si había efectivo pendiente, su registro queda CANCELADO; si hubo recepción o hay dudas, no se autoriza ese camino. Una venta cancelada permanece consultable y otro intento requiere una nueva venta.

**Resolver confirmación**, exclusivo del Administrador, pide confirmar el detalle pagado y explica la revalidación de productos/stock. Si una condición falla, permanece pendiente y se exige consultar nuevamente antes de actuar. El éxito muestra quién resolvió, fecha e impedimento anterior, junto al responsable original y los importes históricos. No genera otro cobro ni ofrece devoluciones o anulación.

Ambas confirmaciones bloquean el doble envío. Ante respuesta perdida se ocultan las acciones, se conservan referencia y advertencia de datos no actuales, y se exige consultar el resultado persistido; no se reenvía automáticamente. La consulta por otro rol conserva los mismos datos históricos sin conceder gestión.

`tests/e2e/sales.spec.ts` agrega siete casos por navegador/resolución: cancelación por ambos roles con desistimiento/doble envío; efectivo no recibido; resolución con y sin stock; pérdida de respuesta tras cada cierre; y atención de Cajero desactivado frente a denegación mientras sigue activo. Usan API/PostgreSQL reales; solo se intercepta la respuesta después de persistir para inducir la incertidumbre de red. Los tests backend cubren además concurrencia, rollback, estados negativos controlados, permisos por canal e inmutabilidad.


## Devolución y cierre separado

El registro aparece en el historial y detalle, con total, fecha externa, motivo, constancia, Administrador y hora de registro en Buenos Aires. La venta permanece PENDIENTE o CONFIRMADA y el pago APROBADO. Una pendiente devuelta ya no ofrece confirmar/cobrar: el Administrador puede **Cerrar pendiente devuelta** mediante otra confirmación, que conserva el registro y cierra CANCELADA sin mover stock. Una confirmada devuelta muestra anulación pendiente sin ofrecer un cierre anticipado; faltan factura original, NC y el circuito fiscal correspondiente.

## Gastos

El listado filtra por fecha del gasto, con límites inclusivos y estados todos/vigentes/bajas, y muestra fecha, concepto, importe, responsable y estado. La consulta inicial abarca desde el primer día del mes hasta el día actual de Buenos Aires. Cada página contiene hasta 100 registros; una consulta nueva reinicia el cursor. El detalle conserva los datos originales, la fecha de registro y, si existe, la fecha y responsable de la baja. La fecha del gasto se presenta sin convertirla de zona; los instantes se muestran en Buenos Aires. Una consulta fallida oculta la lista anterior e informa el error, sin presentarla como actual.

**Nuevo gasto** solicita fecha, concepto e importe positivo ARS. Admite punto o coma decimal, hasta dos decimales y ningún separador de miles; conserva el importe como texto exacto. Un error de validación conserva los campos para corregir. **Revisar baja** muestra el gasto y su efecto, exige confirmación explícita y permite desistir. El original dado de baja continúa consultable, queda excluido de los gastos vigentes y no se edita ni reactiva. La nueva carga es opcional e independiente: abandonarla o interrumpirla no revierte la baja anterior. No se infiere un vínculo entre registros por sus datos.

Cada carga tiene un UUID en su dirección `#/gastos/nuevo/:id`, generado antes del primer envío. El bloqueo de doble clic y la idempotencia del backend evitan duplicarla. Ante respuesta perdida, inválida o conflicto se retiran las acciones y se exige **Consultar resultado** sobre la misma referencia. La consulta no escribe ni reenvía automáticamente. Si no existe todavía, permite corregir/reintentar con ese UUID; si ya existe, muestra el registro conservado. Recargar esa dirección consulta la misma referencia. Los campos no persistidos se conservan en memoria mientras permanezca abierta la pantalla; no hay almacenamiento comercial offline. Para reintentar una carga incierta se usa su referencia, no **Nuevo gasto**.

## Resumen comercial

**Consultar resumen** realiza una nueva lectura. Editar las fechas oculta los resultados y cancela la lectura anterior, para que una respuesta tardía no se atribuya al nuevo intervalo. Carga, período inválido, ausencia de operaciones y fallo de consulta tienen estados separados. Un error, respuesta incompleta o de otro período no se sustituye por ceros ni conserva totales anteriores como actuales. Un 401/403 retira el acceso y exige verificar la sesión. No hay escritura comercial, caché de resultados, polling ni reenvíos automáticos.

**Consultar bajo stock actual** abre la consulta ya existente de productos activos con saldo actual menor o igual al mínimo. Su texto y acceso están separados de los totales por período: no aplica fechas históricas al stock. La navegación admite ajuste de línea al incorporar Resumen.

## Demostración HTTPS en perfiles aislados

Preparar e iniciar la API y la Web compilada con el [procedimiento del backend](../backend/README.md#demostración-local-con-https). En demostración `VITE_API_BASE_URL=/api`: Web y API comparten `https://localhost:3443`, sin proxy HTTP de desarrollo. Configurar esta variable explícitamente antes del build; la aplicación no habilita ingreso si falta una conexión válida.

No instalar la CA en Windows personal. El preparador siguiente crea perfiles nuevos bajo `.local`, comprueba primero que el navegador rechaza la CA desconocida, la incorpora exclusivamente al almacén `ServerCertificate` de ese perfil y comprueba HTTPS. Mantiene el verificador TLS normal, con restricciones a las tres direcciones locales; no usa excepciones de certificado ni banderas que omitan verificación. Exige el esquema conocido del almacén de Chromium y falla ante incompatibilidad, en lugar de cambiar la confianza del sistema.

Desde la raíz, con `web/node_modules` instalado y la API iniciada:

```powershell
node tools/demo/browser-profile.mjs chrome .local/demo/chrome .local/demo/pki/ca.crt
node tools/demo/browser-profile.mjs msedge .local/demo/edge .local/demo/pki/ca.crt
```

Abrir el navegador con `--user-data-dir` apuntando **exactamente** al perfil nuevo. No iniciar sesión en Google/Microsoft ni reutilizar perfiles habituales. Ejemplo, ajustando la ruta de Chrome instalada:

```powershell
$profile = Join-Path (Get-Location).Path '.local/demo/chrome'
& 'C:\Program Files\Google\Chrome\Application\chrome.exe' "--user-data-dir=$profile" 'https://localhost:3443'
```

Para Edge usar su ejecutable y `.local/demo/edge`. Al terminar, cerrar todas las ventanas de esos perfiles y retirar la CA:

```powershell
node tools/demo/browser-profile.mjs chrome .local/demo/chrome .local/demo/pki/ca.crt --remove
node tools/demo/browser-profile.mjs msedge .local/demo/edge .local/demo/pki/ca.crt --remove
```

La retirada verifica que el mismo perfil vuelve a rechazar el certificado, con la API aún iniciada. No elimina datos del navegador ni toca Windows. Para repetir una demostración usar perfiles nuevos. El formato por perfil está documentado en el [código de Chromium](https://chromium.googlesource.com/chromium/src/+/main/chrome/browser/net/server_certificate_database_service_factory.cc); su esquema puede cambiar entre versiones. Si el preparador falla, conservar el bloqueo y revisar la compatibilidad, sin aceptar certificados inválidos.

`node tools/demo/browser-check.mjs .local/demo/config .local/demo/chrome .local/demo/edge` ejecuta login, consulta y logout en Chrome/Edge a 1366×768 y 1920×1080; crea un producto sintético desde la UI Web y guarda su código en la evidencia privada. No usar con datos reales. La comprobación de que Android consulta ese producto se realiza en el emulador según su README.

## Inicio e identidad visual Web

Inicio presenta un panel de bienvenida con accesos rápidos a Productos, Ventas, Stock, Cajeros, Gastos y Resumen para el Administrador; el Cajero conserva únicamente Productos y Ventas. Los enlaces abren las pantallas existentes y mantienen sus controles de acceso. **Conexión** permanece en la navegación, fuera del contenido principal de bienvenida. El panel identifica las operaciones disponibles y las integraciones todavía pendientes.

La paleta compartida utiliza azul profundo en el encabezado, azul eléctrico en acciones, cian en detalles y superficies claras con texto gris azulado. Los tokens están centralizados en `src/styles.css`. Éxito y advertencia conservan colores semánticos y texto; los estados activos también usan subrayado, y los controles mantienen foco visible. No se modifican contratos, permisos, reglas comerciales, backend ni Mobile.


## Evidencia del corte de entrega

Resultados y limitaciones del ensayo del 16/11/2026 en [Validación del corte](../docs/VALIDACION_ENTREGA.md). Los comandos anteriores permiten repetir verificaciones; su presencia no significa que se hayan ejecutado nuevamente al publicar esta copia.
