# Acceso, sesiones y permisos

## Cuentas

El [procedimiento de instalación](README.md) crea el primer Administrador fuera de la API con `npm run admin:create`. Repetir la orden no reemplaza una cuenta existente. El Administrador gestiona los Cajeros desde la Web. No hay registro público ni contraseñas predeterminadas.

- **Usuario.** De 3 a 64 caracteres ASCII. Empieza con una letra o un dígito y admite también punto, guion y guion bajo en las posiciones siguientes. Se compara en minúsculas.
- **Nombre visible.** Obligatorio, hasta 120 caracteres.
- **Contraseña nueva (RNF-01).** De 12 a 128 caracteres Unicode, sin carácter nulo. Se conservan los espacios. El servidor almacena una derivación `scrypt` con sal aleatoria, nunca la contraseña original. Cada persona recibe sus accesos por un canal privado.

## Contrato de sesión

Las rutas usan el prefijo `/api`. El ingreso recibe un objeto JSON con los campos exactos `username` y `password`. El servidor determina el usuario y el rol. La ruta de ingreso fija el canal de la sesión.

| Método y ruta | Resultado correcto |
| --- | --- |
| `POST /auth/web/login` | 200, `user` y cookie de sesión `HttpOnly` con `SameSite=Strict`. |
| `POST /auth/mobile/login` | 200, `user` y `sessionToken`. Android guarda el token en SecureStore. |
| `GET /auth/session` | 200 y `user` si se mantiene el acceso. |
| `POST /auth/logout` | 204. Revoca la sesión presentada y elimina la cookie si corresponde. |

El objeto `user` contiene `userId`, `username`, `displayName`, `role`, `channel` y `expiresAt`. La fecha expresa el vencimiento absoluto en UTC. PostgreSQL conserva la huella del token. La Web usa la cookie del mismo origen. Android envía `Authorization: Bearer` con su token. No se admiten ambas credenciales en la misma solicitud.

Para el ingreso Web y las operaciones protegidas de escritura, `Origin` debe coincidir con `AUTH_WEB_ORIGIN`. En producción se exige HTTPS y la cookie `__Host-sgci_session` lleva `Secure`. En desarrollo directo dejá sin definir `AUTH_TRUSTED_PROXY`. No confíes en cabeceras de reenvío de clientes arbitrarios.

## Alcance por rol y canal

| Acceso | Facultades principales |
| --- | --- |
| Ambos roles en Web y Android | Consultar productos activos, ventas e historial, incluida la información fiscal disponible. |
| Administrador en ambos canales | Consultar también productos inactivos, bajo stock, gastos y resumen. |
| Ambos roles en Web | Preparar ventas y cobrar o cancelar las propias cuando el estado lo admite. El Cajero puede completar el receptor de su propia venta en el perfil asistido. |
| Administrador en Web | Gestionar Cajeros y catálogo, consultar movimientos, ajustar stock y gestionar gastos. Resolver operaciones y registrar devoluciones, comprobantes y anulaciones según el perfil y las condiciones de cada venta. |

La aplicación Android 0.2.3 es de **consulta comercial**. La API verifica canal, permisos, responsable registrado y estado en cada operación. Conservar una referencia o conocer una ruta no concede permisos.

## Vencimiento y errores

Una sesión vence tras 30 minutos sin actividad o al cumplir 8 horas desde el ingreso. Las consultas pasivas no reinician el plazo. Cada solicitud protegida verifica actividad de la cuenta, canal, revocación y versión de la credencial. Cambiar la contraseña o desactivar un Cajero invalida todas sus sesiones. Reactivarlo no las recupera.

Los fallos de ingreso se cuentan por separado para cada cuenta y dirección IP. Al quinto fallo en 15 minutos se bloquea el acceso durante 15 minutos. Se conserva el mismo mensaje para usuario inexistente, inactivo o contraseña incorrecta.

| HTTP | Interpretación |
| --- | --- |
| 400 | Solicitud inválida o campos no admitidos. |
| 401 | Ingreso rechazado o sesión ausente, inválida, revocada o vencida. |
| 403 | Origen, transporte o permiso incompatible con la acción. |
| 429 | Límite de intentos alcanzado. Esperá a que termine el bloqueo. |
| 503 | Autenticación temporalmente saturada. |

Para investigar un error usá `error.code` y `error.requestId`. Evitá compartir cuerpos de ingreso, cookies, archivos de configuración o capturas con credenciales. Ante una pérdida de conexión durante un cobro, consultá la misma venta antes de tomar otra acción.
