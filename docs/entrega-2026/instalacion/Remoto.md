# Acceso al despliegue académico remoto

Actualización del 28/11/2026. Corte funcional original: `79c83e87a747a0d04eb9cbd057187341b4f7682f` (27/11/2026). Versión integrada y desplegada: `21de53294899dee2dc5d3dc88c36d19389e798d1`. Las instrucciones y resultados del corte anterior conservan su fecha y alcance.

## Web y usuarios

Abrir [https://sgci-academico.onrender.com](https://sgci-academico.onrender.com) desde un navegador con Internet. Web y `/api` comparten origen HTTPS. Usar `admin.demo` (Administrador) o `caja.demo` (Cajero); las contraseñas se comunican privadamente. Los datos son ficticios. No se necesita la CA de la demo ni una PC local encendida.

Render Free y Neon Free están configurados sin coste de plan (USD 0), sujetos a cuotas. Auto-deploy permanece desactivado. El primer acceso tras inactividad puede demorar; esperar la reactivación y reintentar el ingreso si vence el timeout. Los datos y sesiones se guardan en PostgreSQL, no en el disco efímero de Render.

## APK Android

Archivo: `sgci-academico-arm64.apk`, paquete `ar.edu.davinci.sgci.academico`, versión 0.1.0 (1). Requiere **ARM64 y Android 7.0 o posterior** (API 24; target 36). Incorpora `EXPO_PUBLIC_API_URL=https://sgci-academico.onrender.com/api` y un bundle Hermes release. Firma académica RSA3072 con esquemas v2/v3; sin clave de firma, secretos o CA privada en el paquete.

SHA-256:
`f3318938cddbf79d2b93a13f46f1d4041c59815fe321c2c9378d1e81b3b4f9e0`

[Descargar APK ARM64](https://github.com/Agusgomez1/sgci-tesis/releases/download/academico-remoto-20261128/sgci-academico-arm64.apk) desde la [Release privada academico-remoto-20261128](https://github.com/Agusgomez1/sgci-tesis/releases/tag/academico-remoto-20261128), publicada sobre el commit docente integrado `e2499a2e244243ed6c72175a2c53841a0c173444`. Iniciar sesión en GitHub con una cuenta autorizada. La descarga autenticada del equipo conserva el SHA-256 indicado; no acredita el acceso individual del profesor. PL03 contiene el enlace definitivo. El ZIP incluye el mismo APK y el código fuente no versiona el binario.

1. Transferir el APK firmado al teléfono por USB o un canal privado y verificar su SHA-256.
2. Autorizar personalmente la instalación desde esa fuente y abrir SGCI Académico. No requiere Metro ni `adb reverse`.
3. Ingresar con una cuenta de evaluación y consultar productos y ventas; con Administrador, consultar también gastos y resumen.
4. Desde otra red, contrastar el mismo producto/venta en Web y APK y comprobar cierre y reapertura de sesión. Registrar dispositivo, Android, fecha real y resultado.

**Prueba física pendiente:** no había dispositivo ADB conectado al comprobar el paquete. Los ensayos de la API Mobile no acreditan instalación ni uso físico del APK.

## Arquitectura y evidencia

Render ejecuta Node 24.22.1 y Express; Neon proporciona PostgreSQL 18.7. Se aplicaron las 22 migraciones, con roles `sgci_migrator` y `sgci_app` separados. Solo el rol restringido de aplicación está en Render. TLS PostgreSQL usa `verify-full`; el APK y Web no reciben credenciales de base.

El perfil de proxy aprobado es `render-free`, limitado al subdominio del proveedor y a su peer inmediato, sin confiar globalmente en encabezados. Cookies Secure/HttpOnly/SameSite=Strict y validación de Origin conservadas. QR/Point siguen comercialmente bloqueados y ARCA pendiente.

Ver [validación remota del 28/11](../evidencia/despliegue-remoto-20261128.txt). El ensayo inicial dejó cinco productos, dos ventas por ARS 3.800, gastos por ARS 1.550 y diferencia ARS 2.250. Son valores históricos de validación que pueden cambiar al evaluar. No acreditan aceptación integral ni objetivos de disponibilidad/carga.

## Presentación

PL03 enlaza los diez documentos obligatorios y el repositorio privado. La fecha efectiva y el acceso individual del profesor siguen pendientes de confirmación. Comunicar contraseñas por separado; nunca incorporarlas al repositorio, ZIP, formulario o Release. La clave de firma y los respaldos privados quedan bajo custodia del equipo.
