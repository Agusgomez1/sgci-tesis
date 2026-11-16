# Autenticación del backend

## Política de acceso

**Dos contadores independientes, por cuenta y por IP**. Cada uno limita a 5 fallos en una ventana móvil de 15 minutos. El quinto fallo activa 15 minutos de bloqueo; basta con que uno esté bloqueado para denegar el ingreso. Los intentos durante el bloqueo no lo prolongan. Un ingreso correcto no borra fallos recientes. Al vencer, se recupera el acceso y los fallos fuera de ventana dejan de contar. Una IP compartida bloqueada afecta a todas las cuentas de ese origen; una cuenta bloqueada no elude el control cambiando de IP o canal.

Las cuentas inexistentes usan la misma respuesta y costo de verificación. Sus intentos también cuentan. Los contadores se guardan en PostgreSQL y se bloquean en orden fijo al validar, por lo que sobreviven al reinicio y no pierden incrementos concurrentes. Sus claves contienen SHA-256 del identificador normalizado, no contraseñas ni tokens. No constituyen un registro permanente de auditoría de accesos.

Los nombres de usuario son únicos sin distinguir mayúsculas: 3–64 caracteres ASCII, inicio alfanumérico y continuación alfanumérica, punto, guion o guion bajo. El nombre visible admite hasta 120 caracteres. Las contraseñas nuevas admiten 12–128 caracteres Unicode, sin truncamiento ni reglas obligatorias de composición; no se normalizan ni recortan. El alta inicial se ejecuta fuera de HTTP con `npm run admin:create`; una ejecución repetida/concurrente nunca reemplaza al Administrador existente. No hay registro público ni recuperación por correo.

Se utiliza `scrypt` asíncrono de Node, con N=131072, r=8, p=1, sal aleatoria de 16 bytes y resultado de 64 bytes. El formato almacena parámetros y sal; la comparación usa `timingSafeEqual`. Se eligió el primitivo estable incluido en Node para evitar otra dependencia de ejecución. Se limitan las derivaciones simultáneas a 2 y la espera a 20; la saturación devuelve 503 sin modificar la política de bloqueo.

Referencias técnicas: [perfil scrypt de OWASP](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html#scrypt) y [crypto.scrypt de Node 24](https://nodejs.org/docs/latest-v24.x/api/crypto.html#cryptoscryptpassword-salt-keylen-options-callback).

## Sesiones y autorización

Cada login genera un token opaco de 32 bytes aleatorios; PostgreSQL conserva solo SHA-256, usuario, versión de credencial, canal, fechas y revocación. No se reutilizan identificadores enviados por el cliente. El backend verifica cuenta activa y versión en cada solicitud protegida, con **30 minutos de inactividad** y **8 horas de duración máxima**. La actividad actualiza la inactividad sin extender la fecha máxima; una sesión vencida no revive.

Logout revoca la sesión utilizada y preserva las otras. El trigger de usuarios incrementa la versión al desactivar un Cajero o cambiar su hash de contraseña; invalida todas sus sesiones Web/Mobile, también después de reactivarlo. El rol y el identificador son inmutables. El Administrador inicial queda fuera del mantenimiento de Cajeros. Los contratos de mantenimiento están en [README.md](README.md#gestión-de-cajeros).

El servidor asigna WEB o MOBILE según la ruta de autenticación y lo conserva en la sesión. WEB usa cookie HttpOnly; MOBILE usa Bearer. Intercambiar el transporte, alterar un token o enviar un rol/canal distinto no cambia los permisos. El canal identifica la sesión del cliente: no se pretende acreditar el dispositivo físico mediante User-Agent ni impedir abrir la Web desde un navegador móvil.

`requireSession` valida la sesión y aplica `authorize` antes de continuar. La matriz fija distingue consultas compartidas, consultas administrativas, escrituras Web y operaciones del responsable. La propiedad de un registro se obtiene en el servidor; nunca de un campo `ownerId` recibido como autoridad. Los estados de venta/pago/fiscalidad y su autorización específica siguen perteneciendo a sus incrementos. Los endpoints de prueba de permisos existen únicamente dentro de la suite.

Web usa cookies `SameSite=Strict`, `HttpOnly`, `Path=/` y, en producción, `Secure` con nombre `__Host-sgci_session`. Toda solicitud Web protegida que pueda modificar datos exige el Origin configurado; el login Web también. Se rechazan credenciales ambiguas (cookie y Bearer simultáneos). El token Web no se devuelve a JavaScript. Mobile recibe su token únicamente al iniciar sesión y lo guarda mediante SecureStore; la justificación y ejecución del cliente están en [mobile/README.md](../mobile/README.md). No se registra en logs.

Referencia: [gestión de sesiones de OWASP](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html).

## Contrato HTTP

Las rutas están bajo `/api`. Login requiere `Content-Type: application/json` y exactamente `username` y `password`; otros campos se rechazan. El cliente no selecciona usuario autenticado, rol ni permisos mediante datos adicionales.

| Método y ruta | Entrada o credencial | Resultado |
|---|---|---|
| `POST /auth/web/login` | JSON de credenciales y Origin válido | 200, cookie HttpOnly y `user` |
| `POST /auth/mobile/login` | JSON de credenciales | 200, `user` y `sessionToken` |
| `GET /auth/session` | Cookie Web o Bearer Mobile | 200 y `user`; renueva actividad dentro del máximo |
| `POST /auth/logout` | Misma credencial; Origin para Web | 204; revoca la sesión y limpia la cookie Web |

`user` contiene `userId`, `username`, `displayName`, `role`, `channel` y `expiresAt` (ISO UTC, vencimiento absoluto). Todos provienen del servidor. No incluye hashes ni versiones internas. El contrato de errores conserva `error.code`, `error.message` y `error.requestId`:

| HTTP | Código | Condición |
|---|---|---|
| 400 | `INVALID_INPUT` | Datos o campos no admitidos |
| 401 | `AUTH_FAILED` | Credenciales incorrectas, usuario inexistente o desactivado |
| 401 | `UNAUTHENTICATED` | Sesión ausente, inválida, vencida, revocada o transporte incorrecto |
| 403 | `FORBIDDEN` | Permiso/propiedad/canal no autorizado, Origin incorrecto o HTTP en producción |
| 429 | `AUTH_THROTTLED` | Bloqueo temporal por cuenta o IP |
| 503 | `AUTH_BUSY` | Cola de derivaciones saturada |

Login fallido y limitación se confirman en la base antes de devolver el error; no se pierden por un rollback del manejo HTTP. Las respuestas y los fallos internos mantienen diagnóstico sanitizado y `Cache-Control: no-store`.

## Configuración y preparación

Además de NODE_ENV/PG* del README, el servidor exige `AUTH_WEB_ORIGIN`. Las variables siguientes admiten configuración externa; los valores de P1 son los aprobados para el proyecto y cualquier cambio de política requiere acuerdo y nueva verificación.

| Variable | Valor aprobado/predeterminado |
|---|---|
| `AUTH_IDLE_MINUTES` | 30 |
| `AUTH_LIFETIME_MINUTES` | 480 |
| `AUTH_MAX_FAILURES` | 5 |
| `AUTH_WINDOW_MINUTES` | 15 |
| `AUTH_BLOCK_MINUTES` | 15 |
| `AUTH_TRUSTED_PROXY` | Ausente en conexión directa; opcionalmente una IP exacta controlada |

La Web consume `/api` mediante el proxy del mismo origen; no se habilita CORS con credenciales. Mobile usará Bearer sobre HTTPS en el entorno de demostración. Los ejemplos HTTP sirven solo al desarrollo local aislado con datos de prueba.


