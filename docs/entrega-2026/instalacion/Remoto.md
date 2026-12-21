# Instalación remota histórica · Noviembre de 2026

> **Antecedente histórico del 28/11/2026.** Las versiones, accesos y pruebas de esta página pertenecen a ese corte. Para evaluar SGCI, consultá el [índice vigente](../../entrega-final/README.md) y la [guía del proyecto](../../../README.md).

Actualización del 28/11/2026. Corte funcional original: `79c83e87a747a0d04eb9cbd057187341b4f7682f` (27/11/2026). Versión integrada y desplegada: `21de53294899dee2dc5d3dc88c36d19389e798d1`. Las instrucciones y resultados del corte anterior conservan su fecha y alcance.

## Web y usuarios

Abrir [https://sgci-academico.onrender.com](https://sgci-academico.onrender.com) desde un navegador con Internet. Web y `/api` comparten origen HTTPS. Usar `admin.demo` (Administrador) o `caja.demo` (Cajero); las contraseñas se comunican privadamente. Los datos son ficticios. No se necesita la CA de la demo ni una PC local encendida.

Render Free y Neon Free están configurados sin coste de plan (USD 0), sujetos a cuotas. Auto-deploy permanece desactivado. El primer acceso tras inactividad puede demorar; esperar la reactivación y reintentar el ingreso si vence el timeout. Los datos y sesiones se guardan en PostgreSQL, no en el disco efímero de Render.

## APK Android del 28 de noviembre · Versión anterior

Archivo: `sgci-academico-arm64.apk`, paquete `ar.edu.davinci.sgci.academico`, versión 0.1.0 (1). Requiere **ARM64 y Android 7.0 o posterior** (API 24; target 36). Incorpora `EXPO_PUBLIC_API_URL=https://sgci-academico.onrender.com/api` y un bundle Hermes release. Firma académica RSA3072 con esquemas v2/v3; sin clave de firma, secretos o CA privada en el paquete.

SHA-256:
`f3318938cddbf79d2b93a13f46f1d4041c59815fe321c2c9378d1e81b3b4f9e0`

La [Release del 28/11](https://github.com/Agusgomez1/sgci-tesis/releases/tag/academico-remoto-20261128) corresponde al commit docente `e2499a2e244243ed6c72175a2c53841a0c173444`. La descarga autenticada original se verificó para ese archivo. El procedimiento que sigue corresponde a la versión 0.1.0.

1. Transferir el APK firmado al teléfono por USB o un canal privado y verificar su SHA-256.
2. Autorizar personalmente la instalación desde esa fuente y abrir SGCI Académico. No requiere Metro ni `adb reverse`.
3. Ingresar con una cuenta de evaluación y consultar productos y ventas; con Administrador, consultar también gastos y resumen.
4. Desde otra red, contrastar el mismo producto/venta en Web y APK y comprobar cierre y reapertura de sesión. Registrar dispositivo, Android, fecha real y resultado.

**Prueba física pendiente al 28/11.** no había dispositivo ADB conectado al comprobar el paquete. Los ensayos de la API Mobile no acreditan instalación ni uso físico del APK.

## Arquitectura y evidencia

En esa revisión, Render ejecutaba Node 24.22.1 y Express. Neon proporcionaba PostgreSQL 18.7. Se aplicaron las 22 migraciones, con roles `sgci_migrator` y `sgci_app` separados. Solo el rol restringido de aplicación está en Render. TLS PostgreSQL usa `verify-full`; el APK y Web no reciben credenciales de base.

El perfil de proxy aprobado entonces era `render-free`, limitado al subdominio del proveedor y a su peer inmediato, sin confiar globalmente en encabezados. Cookies Secure/HttpOnly/SameSite=Strict y validación de Origin conservadas. QR y Point estaban bloqueados para uso comercial y ARCA quedaba pendiente.

Ver [validación remota del 28/11](../evidencia/despliegue-remoto-20261128.txt). El ensayo inicial dejó cinco productos, dos ventas por ARS 3.800, gastos por ARS 1.550 y diferencia ARS 2.250. Son valores históricos de validación que pueden cambiar al evaluar. No acreditan aceptación integral ni objetivos de disponibilidad/carga.

## Presentación

El PL03 de noviembre reflejaba los diez documentos obligatorios y los permisos del repositorio en aquel momento. Los accesos de evaluación, la clave de firma y los respaldos se mantienen en privado.
