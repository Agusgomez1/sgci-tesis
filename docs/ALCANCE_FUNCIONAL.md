# Alcance funcional de SGCI

Este documento define los requisitos del SGCI: alcance, actores, entidades, reglas funcionales y condiciones de calidad. Las capacidades implementadas se presentan en el [README principal](../README.md#aplicaciones-y-funcionalidades); los resultados de las pruebas y las verificaciones pendientes se detallan en [Validación de entrega](VALIDACION_ENTREGA.md). Las reglas y matrices siguientes expresan requisitos del sistema, incluidos los que aún requieren implementación o validación.

## 1. Alcance del MVP académico

Se incluyen **los 30 RF (RF-01 a RF-30), los 18 CU (CU-01 a CU-18) y los 18 RNF vigentes**, más los parámetros de calidad acordados. Una prioridad «Media» no significa opcional.

**Restricciones del negocio:** una instalación para un comercio; un emisor fiscal Responsable Inscripto; dos roles fijos (Administrador y Cajero); moneda **ARS**, importes con dos decimales; zona horaria **America/Argentina/Buenos_Aires**; stock global no negativo en unidades enteras, sin reservas ni ubicaciones; un solo pago lógico por venta y por el total; Web operativa y Mobile exclusivamente de consulta. Mercado Pago, POS y ARCA forman parte del MVP completo.

**Escenario fiscal acotado aprobado (pendiente de validación académica):** los productos admitidos tributan **IVA 21%** y su precio comercial es **final, con IVA incluido**; los tratamientos exentos, no gravados u otras alícuotas quedan fuera de esta implementación inicial. Esta precisión no habilita por sí sola a declarar resueltos los contratos fiscales ni la aceptación docente de la restricción.

**Fuera del alcance vigente:** registro público, multicomercio, sucursales/depósitos/transferencias, compras y proveedores, categorías, clientes comerciales reutilizables, pedidos/presupuestos/reservas, costos y contabilidad, caja/arqueo, fracciones y multimoneda, pagos divididos, descuentos/promociones, devoluciones parciales, notas de débito, reportes avanzados/exportaciones, inteligencia artificial, alertas automáticas/notificaciones complejas, permisos configurables y escritura Mobile.

### Objetivo del Parcial 2

La consigna requiere código fuente funcional de **Web (frontend y backend) y Mobile**, repositorio GitHub accesible al docente, `README.md` principal (descripción, instalación, ejecución local, variables de entorno, arquitectura y librerías), README específico de Mobile (incluidas instrucciones de instalación), estructura por capas, validación de entradas y protección de secretos; además, **informe técnico PDF/DOCX** con avance, decisiones tecnológicas, cambios respecto del diseño y responsabilidades individuales. El diagrama de arquitectura actualizado es opcional, pero recomendado.

La evaluación requiere documentar la cobertura real de los requisitos. La aceptación de una entrega parcial debe consultarse al docente y permanece pendiente de confirmación.

El alcance incluye el **código de barras opcional de producto y su lectura en Ventas Web**, conforme a las secciones 4.2 y 4.3. Esta ampliación se limita a Web y conserva los demás requisitos del sistema; su inclusión en el alcance no sustituye la evidencia de implementación, ensayo ni aceptación académica.

## 2. Actores, canales y permisos

| Actor | Web | Mobile |
|---|---|---|
| **Administrador** | Gestiona Cajeros, catálogo, stock, gastos, emisor, ventas, cobros, recuperaciones, regularizaciones, facturas/NC y anulaciones; consulta toda la información autorizada. | Solo consultas de productos (activos/inactivos), stock, bajo stock de activos, todas las ventas y fiscalidad, gastos y resumen. |
| **Cajero** | Consulta productos activos; registra y cobra ventas propias; recupera cobros integrados propios; cancela operaciones propias cuando corresponde; solicita factura inicial de su venta; consulta todas las ventas y su fiscalidad, sin facultades administrativas sobre ellas. | Solo consultas de productos activos, stock, todas las ventas y su información fiscal almacenada. |
| **Usuario no autenticado** | Inicia sesión con cuenta habilitada. | Inicia sesión con cuenta habilitada. |

**Sistemas externos:** Mercado Pago y POS intervienen en cobros; ARCA, en facturas y NC. Web/Mobile son canales, no actores. Las consultas no ejecutan cobros, recuperaciones externas ni cambios. Toda autorización real se aplica en backend por identidad, cuenta activa, rol, operación, registro y canal (RF-02).

## 3. Información que el sistema debe conservar

Conceptos de dominio, **no nombres obligatorios de tablas o clases**:

- **Usuario y sesión:** identificador de acceso, datos identificatorios, rol, estado, credencial protegida y revocación de sesiones.
- **Producto:** identificación y código interno, código de barras opcional e independiente del código interno, nombre, descripción, **precio final con IVA 21% incluido** en el escenario aprobado, stock mínimo, saldo global y estado activo/inactivo.
- **Movimiento de stock:** tipo AJUSTE/VENTA/ANULACION, producto, variación, saldos anterior/posterior, fecha, responsable, motivo/origen y venta vinculada cuando corresponda.
- **Venta y detalle:** responsable, fechas de registro y confirmación, estado, productos, cantidades, **precios finales (IVA incluido)**, subtotales y total históricos; deben permitir reconstruir el desglose fiscal sin alterar el total cobrado.
- **Pago:** venta, medio (efectivo/MP/POS), importe, moneda, estado, responsable y referencia/evidencia externa conocida.
- **Regularización monetaria externa:** cobro afectado, importe total, fecha de devolución, motivo, responsable, fecha/hora de registro, declaración y referencia/justificación según disponibilidad.
- **Emisor y comprobantes fiscales:** datos vigentes del único emisor; datos del receptor por operación; **desglose fiscal y datos históricos usados al emitir**; solicitudes, **estado propio de cada factura y de cada NC**, evidencia de autorización/rechazo, factura original y relación con NC total.
- **Gasto:** fecha, concepto, importe, responsable, vigencia/baja lógica y responsable de corrección.

Conservar vínculos y datos históricos aun si cambian el catálogo o las cuentas; prohibir borrados que destruyan la historia.

## 4. Reglas funcionales verificables

### 4.1 Acceso y Cajeros — RF-01 a RF-03; CU-01, CU-02

- Inicio de sesión mediante **nombre de usuario único dentro de la instalación** y contraseña. Sin correo obligatorio, autorregistro ni recuperación por email.
- La cuenta inicial del Administrador se prepara al configurar el sistema, fuera del mantenimiento de usuarios. No se usa una contraseña pública predeterminada.
- El Administrador crea, consulta, modifica datos identificatorios, activa/desactiva Cajeros, asigna contraseña inicial y puede restablecerla sin conocer la anterior. No crea otros Administradores ni cambia roles.
- El restablecimiento de contraseña de un Cajero invalida **todas** sus sesiones Web y Mobile; el cierre de sesión y la desactivación impiden nuevas solicitudes protegidas con sesiones anteriores.
- Guardar solo hashes seguros; nunca revelar contraseñas, tokens o secretos.

### 4.2 Productos y stock — RF-04 a RF-08; CU-03 a CU-06

- Alta de producto con precio positivo, mínimo entero ≥ 0 y saldo cero. El saldo no se edita desde el catálogo.
- Cada producto puede tener **un código de barras opcional**, único entre todos los productos, incluidos los inactivos, e independiente del código interno. Los productos existentes siguen siendo válidos sin él. No reemplaza la identidad del producto ni sus vínculos históricos.
- El valor presente admite **1–64 caracteres ASCII**, exclusivamente `A-Z`, `a-z`, `0-9`, `-`, `_` y `.` (patrón `^[A-Za-z0-9._-]{1,64}$`). Se conserva como texto y se compara de forma **exacta**, con ceros iniciales y distinción de mayúsculas/minúsculas; no convertir a número, normalizar el caso ni corregir silenciosamente caracteres no admitidos. No hay validación GTIN/GS1 obligatoria.
- Solo el **Administrador, desde Productos Web**, puede registrarlo, modificarlo o quitarlo. La ausencia del dato no es un código vacío compartido. Desactivar un producto conserva su código de barras; quitarlo libera ese valor para asignarlo a otro producto. La unicidad debe mantenerse también ante operaciones concurrentes, sin sobrescribir cambios de código de barras que el operador no haya revisado.
- Ajustar stock únicamente por **conteo físico entero ≥ 0 y motivo**, mostrando diferencia/efecto antes de confirmar; si no hay diferencia, no registrar movimiento. Si el saldo observado **cambia entre la revisión y la confirmación**, invalidar esa confirmación y exigir revisar nuevamente el conteo y la diferencia antes de ejecutar el ajuste; nunca sobrescribir silenciosamente movimientos concurrentes.
- Una venta descuenta stock únicamente cuando se confirma; una anulación completada restituye cantidades históricas una sola vez. Movimientos con saldos anterior/posterior y responsable, sin saldos negativos.
- Un producto inactivo no participa en nuevas ventas, pero conserva historia y stock; una restitución no lo reactiva.
- Administrador consulta catálogo completo; Cajero solo productos activos. **Bajo stock:** solo productos **ACTIVOS** con saldo **actual ≤ mínimo**, no un cálculo histórico ni una alerta.

### 4.3 Preparación, cobro y confirmación — RF-09 a RF-16; CU-07 a CU-09

- Venta con al menos un producto activo, cantidades enteras positivas, subtotal y total sin descuentos comerciales. Acumular cantidades repetidas del mismo producto para validar stock.
- En **Ventas Web**, al preparar un detalle editable autorizado, ingresar el código de barras manualmente o mediante un lector USB que emula teclado y finalizar con **Enter** agrega **una unidad** del producto identificado. Lecturas intencionales repetidas acumulan cantidades del mismo producto, también si ya se agregó por selección manual; esta selección se conserva. La búsqueda utiliza únicamente el código de barras exacto, sin confundirlo con el código interno.
- Un código inválido, inexistente, ambiguo o de producto inactivo **no agrega artículos**; informar el resultado sin elegir una coincidencia arbitraria. Lecturas rápidas y respuestas demoradas no deben perder ni duplicar unidades ni afectar otro detalle o sesión. Enter en el campo de lectura no ejecuta otras acciones del formulario.
- La lectura solo prepara el detalle: **no confirma ventas, cobra, reserva ni modifica stock**. Conserva las autorizaciones y restricciones de edición, revisión de precios, cantidades, stock, fijación de importes y cobro existentes. Cambiar o reutilizar un código de barras no reasigna productos ya incorporados a un detalle ni altera ventas históricas.
- Registrar venta `PENDIENTE` sin reservar ni descontar. Revalidar existencia, actividad, cantidades, **precios vigentes y total** antes de iniciar el cobro. Si cambió un precio desde la preparación, mostrar el nuevo detalle/total y exigir **aceptación explícita del operador** antes de cobrar; si no acepta, puede corregir o desistir sin cobrar. Al iniciar el cobro, fijar productos, cantidades, **precios finales con IVA incluido** e importe históricos; modificaciones posteriores del catálogo no los alteran.
- Medios admitidos: **efectivo, Mercado Pago o POS**; exactamente un pago lógico por total, sin mezcla ni reemplazo del cobro incierto/aprobado.
- Efectivo: el operador **declara haber recibido el total**; sin esa declaración no hay Pago `APROBADO`.
- MP/POS: conservar referencia y evidencia, comparar operación/importe/moneda, distinguir estados de Pago `PENDIENTE`, `APROBADO`, `RECHAZADO`, `CANCELADO`. Un timeout no prueba rechazo; recuperar **la misma** operación, sin generar otra.
- **Cobro definitivamente `RECHAZADO` o `CANCELADO`:** no reintentar dentro de la misma venta, no cambiar su medio ni reutilizar su cobro. El operador autorizado **debe confirmar el cierre** de la operación como Venta `CANCELADA` conforme a CU-10, conservando venta/pago históricos; **cualquier nuevo intento requiere una venta nueva**. El cierre no es una cancelación automática por timeout o transcurso del tiempo. No cerrar una operación cuyo resultado sigue incierto.
- Con pago total válido, revalidar stock y productos. Confirmar **atómicamente** Venta `CONFIRMADA`, detalle histórico, fecha, descuento **de unidades del stock global** y movimientos VENTA. «Descuento» no implica descuentos comerciales.
- Respuestas repetidas, tardías o solicitudes concurrentes no producen segundos pagos lógicos, confirmaciones, descuentos ni movimientos. No permitir stock negativo.
- Estados de Venta: `PENDIENTE`, `CONFIRMADA`, `CANCELADA` (nunca confirmada) y `ANULADA` (antes confirmada, cierre total completado). Estado fiscal separado: `PENDIENTE`, `AUTORIZADO`, `RECHAZADO`.
- Administrador y Cajero consultan **todas** las ventas, sus detalles, pagos, regularizaciones e información fiscal, pero la consulta no concede facultad de gestión sobre ventas ajenas.

### 4.4 Pago aprobado sin venta confirmada — RF-14, RF-15, RF-17, RF-18; CU-08, CU-10, CU-11

- Si el cobro está `APROBADO` pero no se consolida, conservar **Venta `PENDIENTE` / Pago `APROBADO`** y motivo; no registrar movimiento VENTA, pago nuevo, stock negativo, rechazo ficticio ni borrado.
- **Solo el Administrador** resuelve: (a) revalida condiciones **reales** y confirma una sola vez, sin cambiar el detalle asociado al cobro; o (b) registra devolución total ya realizada externamente y cancela.
- La operación no vence ni se cancela automáticamente; permanece pendiente hasta resolución administrativa. No inventar stock ni hacer ajustes ficticios para forzar la confirmación.
- **Límite entre recuperación normal y excepción administrativa:** ante una primera aprobación recuperada de MP/POS, si **no existe aún un impedimento de consolidación registrado** y las condiciones reales siguen siendo válidas, SGCI puede completar una sola vez el flujo normal de CU-07, aun si la recuperación la inició el Cajero responsable. Si la aprobación ya fue conservada pero todavía no existe evidencia de intento/resultado de consolidación (p. ej., caída entre ambos pasos), el backend debe determinar de forma segura si corresponde completar el flujo normal o registrar un impedimento, sin duplicar efectos. **Una vez establecido Pago `APROBADO` / Venta `PENDIENTE` por imposibilidad de consolidar, solo Administrador puede resolver**; recuperar desde una cuenta de Cajero no elude esa restricción.
- Cajero puede recuperar resultados inciertos de cobros **propios**, pero no resolver la excepción administrativa ya establecida.
- La cancelación ordinaria de una venta **nunca confirmada** y sin cobro/incertidumbre o con rechazo/cancelación definitivos está disponible al responsable de su operación; si hay incertidumbre debe recuperarse antes. Cancelar conserva historia y no restituye stock.

### 4.5 Devoluciones monetarias externas — RF-18; CU-11

- Solo el Administrador registra una **devolución total efectivamente realizada fuera de SGCI**, por el medio de origen. No ejecuta el reembolso desde SGCI ni registra intenciones como hechos cumplidos.
- Conservar venta y cobro original, fecha de devolución, importe total, motivo, Administrador responsable, fecha/hora del registro y **confirmación explícita** de que el dinero ya se devolvió.
- **Efectivo:** la declaración registrada del Administrador es evidencia interna mínima; referencia adicional solo si existe.
- **Mercado Pago/POS:** conservar identificador o comprobante de devolución si el proveedor lo entrega. Si no existe, exigir declaración del Administrador **y justificación explícita de la ausencia de constancia**.
- Evitar regularizaciones duplicadas; no transformar Pago `APROBADO` en `RECHAZADO`. Registrar la regularización no modifica stock ni cancela/anula la venta por sí mismo.
- **Si Venta está `PENDIENTE` y ya tiene una devolución total registrada**, queda **definitivamente prohibido confirmarla**, aunque luego haya stock; solo el Administrador podrá completar el cierre como `CANCELADA` (CU-10). Si Venta está `CONFIRMADA`, la devolución no la cambia de estado y se debe completar la anulación con las condiciones fiscales aplicables (CU-12).
- Registrar una devolución y confirmar una venta son operaciones **mutuamente excluyentes** a nivel de persistencia bajo concurrencia; verificar el estado y la existencia de regularización de manera atómica para impedir resultados incompatibles.

### 4.6 Anulación total — RF-19, RF-24; CU-12

- Solo Administrador, sobre venta `CONFIRMADA` y no `ANULADA`. Verificar la regularización monetaria necesaria y la situación fiscal.
- Toda factura autorizada que se anule exige NC **total** autorizada del mismo tipo A/B, vinculada al original. La ausencia/rechazo de factura no permite omitir la obligación fiscal pendiente.
- **Secuencia para anular si aún no hay factura autorizada:** primero gestionar la factura inicial si nunca se solicitó; si fue rechazada, corregir y tramitar conforme a CU-15; si está incierta, recuperar la **misma** gestión sin emitir a ciegas. Solo tras la **autorización de la factura original** gestionar la **NC total correspondiente**; esperar autorización de NC y completar la regularización monetaria requerida antes de cerrar como `ANULADA`. Cada comprobante conserva **su propio estado e historial**; la factura autorizada permanece autorizada mientras la NC esté `PENDIENTE`/`RECHAZADA`.
- Mientras falte una condición o exista incertidumbre monetaria/fiscal, conservar Venta `CONFIRMADA` y no restituir anticipadamente.
- Al cerrar, aplicar una sola transacción local: Venta `ANULADA`, restitución de cantidades históricas y movimientos ANULACION. Conservar pago, comprobantes, regularizaciones y responsables; un producto inactivo sigue inactivo.

### 4.7 Fiscalidad — RF-20 a RF-25; CU-13 a CU-15

- Un emisor Responsable Inscripto; **Factura A/B** en toda venta confirmada y **NC A/B total** para anulación fiscal correspondiente. No crear clientes comerciales reutilizables ni otros regímenes o tipos de comprobante.
- **Precios finales con IVA incluido:** escenario inicial admitido de productos **gravados al 21%**. El cobro se basa en el precio final; al solicitar Factura A/B, calcular y conservar el desglose entre base imponible e IVA conforme a las reglas fiscales aplicables **sin alterar el total comercial/cobrado**. La asignación de importes por renglón/comprobante, precisión decimal, redondeos, selección A/B y validaciones del proveedor deben definirse y probarse contra **WSFEv1/homologación** antes de cerrar los criterios fiscales. No asumir que el cálculo ilustrativo basta para todas las facturas.
- Conservar snapshot de datos de emisor/receptor usados por operación/comprobante; validar datos fiscales según reglas del servicio efectivamente seleccionado.
- El Cajero solicita **solo la factura inicial de su propia venta**; el Administrador gestiona solicitudes autorizadas, recuperaciones, correcciones, rechazos y NC.
- Conservar estados fiscales `PENDIENTE`, `AUTORIZADO`, `RECHAZADO` **por cada solicitud de factura o NC**, con sus referencias/autorizaciones e historial conocidos. Recuperar emisión incierta antes de reenviar; evitar comprobantes equivalentes duplicados.
- Un error fiscal **no revierte** una venta confirmada ni su stock. Factura/NC no cambia stock ni completa por sí sola la anulación.

### 4.8 Gastos y resumen — RF-26 a RF-29; CU-16 a CU-18

- Solo Administrador registra gastos con fecha, concepto e importe positivo, sin categorías ni contabilidad. Para corregir: baja lógica y eventual nueva carga; preservar original y responsables, sin contar ambos en el total.
- Consultar gastos vigentes y dados de baja por fechas válidas; no editar importes históricos.
- Resumen por días completos en la zona horaria aprobada: **total y cantidad de ventas que siguen `CONFIRMADA` por fecha de confirmación**, gastos vigentes por su fecha y diferencia **ventas − gastos**. Excluir pendientes, canceladas, anuladas y gastos dados de baja; no denominar la diferencia «ganancia».
- Una NC no suma ventas/gastos; una devolución monetaria no quita la venta del resumen hasta el cierre como `ANULADA`. El acceso a bajo stock muestra siempre el saldo **actual**.

### 4.9 Mobile — RF-30; CU-01, CU-04, CU-09, CU-17, CU-18

- React Native + Expo con la misma autenticación, API y datos persistidos que Web.
- Ambos roles consultan productos permitidos, stock, todas las ventas, detalle y fiscalidad almacenada; Administrador también bajo stock, gastos y resumen.
- **Sin escritura** comercial/administrativa, cobro, emisión, recuperación de terceros, regularización, ajustes ni cambios de configuración. Sin base comercial independiente ni funcionalidad offline de escritura; cada nueva consulta obtiene datos actualizados registrados, sin exigencia de tiempo real.
- La ampliación de códigos de barras es Web: **no agrega lectura de códigos en Mobile** ni altera sus consultas y permisos vigentes.

## 5. Trazabilidad RF → CU

| RF | Tema | CU |
|---|---|---|
| RF-01 | Inicio y cierre de sesión | CU-01 |
| RF-02 | Autorización transversal | CU-01 a CU-18 |
| RF-03 | Cuentas de Cajeros | CU-02 |
| RF-04 | Mantener productos | CU-03 |
| RF-05 | Productos y stock global | CU-04 |
| RF-06 | Ajuste por conteo | CU-05 |
| RF-07 | Historial de movimientos | CU-06 |
| RF-08 | Stock bajo | CU-04, CU-18 |
| RF-09 | Preparar venta | CU-07 |
| RF-10 | Cobro único | CU-07 |
| RF-11 | Efectivo | CU-07 |
| RF-12 | Mercado Pago | CU-07, CU-08 |
| RF-13 | POS | CU-07, CU-08 |
| RF-14 | Recuperación de cobro | CU-08 |
| RF-15 | Confirmación con stock | CU-07, CU-08, CU-10 |
| RF-16 | Consultar ventas | CU-09 |
| RF-17 | Cancelar nunca confirmada | CU-10 |
| RF-18 | Regularización monetaria externa | CU-11 |
| RF-19 | Anulación total | CU-12 |
| RF-20 | Emisor fiscal | CU-13 |
| RF-21 | Receptor fiscal por operación | CU-14 |
| RF-22 | Factura A/B | CU-14 |
| RF-23 | Recuperación/corrección fiscal | CU-15 |
| RF-24 | NC total | CU-12, CU-15 |
| RF-25 | Consulta de comprobantes | CU-09 |
| RF-26 | Registrar gasto | CU-16 |
| RF-27 | Consultar gastos | CU-17 |
| RF-28 | Corregir gasto | CU-16 |
| RF-29 | Resumen comercial | CU-18 |
| RF-30 | Mobile de consulta | CU-01, CU-04, CU-09, CU-17, CU-18 |

Los criterios completos de aceptación se interpretan conforme a **RF v3.1 y CU v2.1**, no solo desde esta tabla. Para los RNF se preservan los IDs **RNF-01 a RNF-18** y sus criterios originales; los parámetros ratificados del Parcial 1 se especifican a continuación.

La ampliación de códigos de barras descrita en las secciones 4.2 y 4.3 se vincula a **RF-04 / CU-03** (mantenimiento), **RF-05 / CU-04** (identificación y consulta) y **RF-09 / CU-07** (preparación). **RF-02** conserva permisos; **RF-10, RF-11 y RF-15** conservan cobro y stock, y **RF-30** conserva Mobile de consulta. No se renumeran ni crean RF/RNF/CU; tampoco se atribuye esta ampliación al texto de las fuentes originales.

## 6. Calidad y pruebas de aceptación

| ID | Restricción de calidad |
|---|---|
| RNF-01 | Hash seguro de contraseñas; no exposición. |
| RNF-02 | Sesiones revocables y autorización en backend. |
| RNF-03 | Limitación de intentos fallidos. |
| RNF-04 | Transporte cifrado en comunicación sensible. |
| RNF-05 | Validación de entradas y relaciones en backend. |
| RNF-06 | Atomicidad local, concurrencia y consistencia. |
| RNF-07 | Integridad referencial y conservación histórica. |
| RNF-08 | Idempotencia de efectos críticos. |
| RNF-09 | Resiliencia ante fallos MP/POS/ARCA. |
| RNF-10 | Errores controlados y diagnóstico mínimo seguro. |
| RNF-11 | Estados, errores y formatos inequívocos. |
| RNF-12 | Confirmaciones explícitas de acciones críticas. |
| RNF-13 | Compatibilidad Web/Mobile. |
| RNF-14 | Rendimiento medible, listados acotados. |
| RNF-15 | Backend REST compartido; separación de responsabilidades. |
| RNF-16 | Entornos/configuración y secretos fuera del código/cliente. |
| RNF-17 | Respaldo y restauración verificables. |
| RNF-18 | Recuperación básica del servicio. |

**Parámetros P1–P5 ratificados a partir del Parcial 1:**

- **P1 — Seguridad:** inactividad máxima de **30 minutos**, duración de sesión máxima **8 horas**; tras **5 fallos de acceso en 15 minutos por cuenta y origen**, bloqueo temporal de **15 minutos**. Cierre, desactivación y cambio administrativo de contraseña revocan sesiones correspondientes.
- **P2 — Rendimiento:** entorno académico de referencia con backend/base en **2 vCPU y 4 GB RAM**, generador de carga separado y red local estable. Carga base durante **10 minutos**: **2 usuarios concurrentes**, **1.000 productos**, **10.000 ventas de 5 ítems** y **1.000 gastos**. **p95 ≤ 2 s** para login y consultas de productos, ventas y gastos; **p95 ≤ 3 s** para resumen. Máximo **100 registros por página/respuesta**; tiempos de terceros separados.
- **P3 — Compatibilidad:** Web en **Chrome y Edge estables sobre Windows 11**, resoluciones **1366×768 y 1920×1080**; Mobile **Android** en emulador compatible con Expo, **360×800 dp**. Registrar versiones probadas.
- **P4 — Respaldo:** respaldo diario y antes de cambios relevantes; conservar **7 copias diarias protegidas separadas** de base activa. Objetivos académicos: pérdida máxima **24 h** y restauración en **60 min**. Antes de reanudar tras restauración, contrastar gestiones externas posteriores al respaldo.
- **P5 — Recuperación:** procedimiento manual documentado durante demostraciones, objetivo de **15 min** para fallos recuperables del backend sin restaurar datos. Distinguir de caídas de proveedores.
- **Prueba ampliada RNF-P12:** **5 usuarios concurrentes**, **2.000 productos**, **20.000 ventas de 5 ítems** y **2.000 gastos** en el mismo entorno, manteniendo los p95 anteriores sin errores atribuibles a carga ni rediseño del núcleo. **Obligatoria** para el MVP académico.

**Escenarios críticos de prueba:** sesiones cerradas/vencidas/revocadas; acceso indebido; producto inactivo; cantidades inválidas; venta concurrente del último stock; **cambio de stock antes de confirmar conteo**; **cambio de precio antes de iniciar cobro y aceptación del nuevo total**; **rechazo definitivo seguido de cancelación y nueva venta**; pago repetido/tardío/incierto; recuperación que consolida y excepción administrativa ya establecida; pago aprobado no consolidado; **carrera entre devolución y confirmación**; devolución registrada que bloquea confirmación posterior; factura/NC pendiente o rechazada, cada una con estado propio; **factura pendiente/rechazada → autorización → NC total → anulación**; **precios finales con IVA 21% y desglose fiscal sin alterar el total**; anulación con restitución única; historial inmutable; baja de gasto sin doble conteo; Mobile sin escrituras. No afirmar pruebas hasta ejecutarlas.

## 7. Arquitectura y límites técnicos

- **Web:** React + Vite.
- **Backend compartido:** Node.js + Express, API REST; autoridad de reglas comerciales, autorización, transacciones e integración.
- **Persistencia:** PostgreSQL; sin acceso directo desde Web o Mobile.
- **Mobile:** React Native + Expo, consumiendo la misma API.
- **Integraciones:** adaptadores aislados para Mercado Pago, POS y ARCA, sin duplicar reglas en clientes.

## 8. Integraciones candidatas y validaciones abiertas

| Integración | Candidata acordada | Validación pendiente |
|---|---|---|
| **Mercado Pago** | Checkout Pro en entorno oficial de pruebas | Inicio, correlación venta/importe/moneda, evidencias, estados, Webhooks/consulta y recuperación idempotente. |
| **POS** | Mercado Pago Point con terminal virtual oficial | Contrato y viabilidad sin terminal física; comprobar que la demostración satisface la obligación académica de integración POS. |
| **ARCA** | WSAA + WSFEv1 en homologación | Credenciales/certificados, emisor de prueba apto para Factura A/B y NC total, reglas de tipo/identificación, consulta de autorización, recuperación e idempotencia. |

Las alternativas de esta tabla requieren validación técnica contra los servicios oficiales; una simulación propia no acredita la integración. Una imposibilidad técnica o incompatibilidad fiscal material exige detener la funcionalidad afectada y obtener una decisión explícita sobre el alcance antes de sustituirla o alterar el RF. El emisor académico debe conservar la condición de Responsable Inscripto, con independencia de la situación tributaria personal de los integrantes.

Quedan por comprobar contratos, campos, códigos, límites, timeouts y recuperación concretos; **factibilidad y aceptación docente del escenario tributario limitado a IVA 21%**; determinación A/B por condición fiscal del receptor, datos requeridos de emisor/receptor, punto de venta y numeración fiscal, **desglose/redondeo e importes exactos** según ARCA; custodia de credenciales/ambientes; infraestructura de entrega; decisiones visuales Mobile. Son pendientes técnicos o de validación académica, **no permisos para omitir RF**.


