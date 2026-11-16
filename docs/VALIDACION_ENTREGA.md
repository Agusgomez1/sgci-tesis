# Validación técnica de SGCI

Ensayo independiente realizado por Agustín Gómez el **16/11/2026**, desde una instalación nueva y con datos sintéticos.

Referencia técnica equivalente en este repositorio: [`89be7df7f06ae680966cf00fc156449c53f8f9ab`](https://github.com/Agusgomez1/sgci-tesis/commit/89be7df7f06ae680966cf00fc156449c53f8f9ab). La correspondencia se verificó contra el mapeo original y mediante la igualdad de los **201 archivos funcionales** —aplicación, pruebas, migraciones, herramientas y dependencias— del código utilizado en el ensayo. La trazabilidad original se conserva privadamente. Esta referencia identifica contenido equivalente: no atribuye una nueva ejecución de las pruebas al commit ni a esta revisión editorial.

## Resultados por caso: N01–N12

| Caso | Resultado revisado | Evidencia y alcance |
|---|---|---|
| N01 Instalación | APROBADO con observación | Checkout físico limpio, dependencias, 14 migraciones, API/Web HTTPS y APK nuevo operativos. El check de versiones Expo terminó en 1 por recomendaciones, sin incompatibilidad de ejecución demostrada. |
| N02 Inicio y permisos | APROBADO | Chrome/Edge, ambos roles, 1366×768 y 1920×1080; navegación, foco y accesos autorizados. |
| N03 Productos y barras | APROBADO | Formato, ceros/caso, ausencia, duplicado activo/inactivo, retiro/reutilización. Dos intentos del arnés interrumpidos se conservaron; continuación desde el estado real satisfactoria. |
| N04 Lectura | APROBADO | Enter, tres repeticiones y selección manual sumaron cinco; códigos rechazados no agregaron ni generaron cobro/venta/movimiento. Lector físico no probado. |
| N05 Efectivo | APROBADO | Cambio de precio exigió aceptar 200,20; recepción confirmó una vez y dejó stock A=8. |
| N06 Historia | APROBADO | Precio histórico 100,10 conservado pese al precio actual 110,10, en Web y Android. Cancelación sin cobro ni movimiento. |
| N07 Excepciones comerciales | APROBADO | Última unidad, pago impedido, reposición/resolución, devolución registrada y cancelación separada. Sin anulación/restock ficticios. |
| N08 Gastos y resumen | APROBADO | Cuatro ventas confirmadas por 290,20; gastos vigentes 12,34; diferencia 277,86. |
| N09 Android | APROBADO | Ambos roles consultaron productos, stock 8/0 y venta histórica. Administrador consultó gastos, bajo stock y resumen; escrituras Mobile denegadas. |
| N10 Cierre | APROBADO con salvedades | Cierres principales verificados. Seis sesiones auxiliares de intentos/inspección no solicitaron logout; no constituyen un fallo de revocación. |
| N11 HTTPS y secretos | APROBADO | Cadena/nombre validados; CA ajena y nombre incorrecto rechazados en Chrome/Edge/APK con cero solicitudes HTTP. Confianza retirada y recursos exclusivos detenidos. |
| N12 Documentación | APROBADO con salvedad | PDF original de 12 páginas inspeccionado; contenido DOCX leído, maquetación del editable no verificada. Esta entrega incluye una edición PDF específica, no el DOCX original. |

N01 y N10 fueron informados inicialmente como FALLIDOS. La revisión posterior conservó esos resultados originales y distinguió el aviso de versiones del fallo de instalación, y las sesiones independientes nunca cerradas de un logout fallido. No se reejecutó el ensayo para reemplazar su evidencia ni se modificó retrospectivamente la base.

## Pruebas y compilaciones ejecutadas

116 pruebas unitarias (35 backend, 40 Web y 41 Mobile), 169 de integración PostgreSQL y 112 de regresión Web Chrome aprobadas, sin omisiones ni reintentos. Lint/typecheck de los tres componentes, build Web, exportación Hermes y APK satisfactorios. Backend ejecuta TypeScript directamente y no tiene build separado. La matriz de navegación Chrome/Edge no equivale a ejecutar toda la regresión en Edge.

APK: 313 tareas Gradle ejecutadas, 7 min 49 s. Se revisaron 622 entradas Web/APK contra los secretos de esa instalación. Esto no sustituye una auditoría integral de seguridad.

## Entorno utilizado

Windows 11 Pro 10.0.26300, Node 24.15.0, npm 11.12.1, PostgreSQL 18.4, OpenSSL 3.2.1; Chrome 157.0.8103.51, Edge 157.0.4341.60; JDK 21.0.8, Gradle 9.4.1, NDK 27.1.12297006, CMake 3.22.1, Ninja 1.10.2, ADB 36.0.0 y emulador 36.2.12, API 36.1 x86_64, 360×800 dp. Base, credenciales, PKI, perfiles, APK, caché Gradle y AVD fueron nuevos; las herramientas instaladas y clave ADB del equipo se reutilizaron.

## Incidencias y observaciones del ensayo

- **F05:** corrección E2E incluida en el contenido equivalente identificado: la consulta de devolución espera la finalización verificable de la operación HTTP. La regresión completa pasó.
- **F04 y F06:** no reaparecieron en el ensayo nuevo; no se declara identificada ni corregida su causa histórica. El AVD nuevo no registró ANR desde su arranque.
- **Expo:** `expo install --check` informó código 1: Expo 58.0.23 frente a ~58.0.25, SecureStore 58.0.2 frente a ~58.0.3 y StatusBar 58.0.4 frente a ~58.0.5. Son recomendaciones de mejor compatibilidad; no se actualizaron dependencias automáticamente. Builds y ejecución pasaron en el entorno indicado.
- **Sesiones:** diez cierres solicitados figuran revocados. Las cookies principales Web y los Bearer auxiliares HTTP devolvieron 401 al reutilizarlos tras logout. En APK se verificaron revocación, cierre por UI y reapertura sin sesión; no se reutilizó directamente su token nativo. Las seis sesiones auxiliares sin logout no son revocaciones fallidas; cerrar navegador no equivale a logout. En futuras automatizaciones se debe controlar la limpieza de cada contexto.
- Los arneses privados tuvieron una consulta SQL inicial con columna incorrecta, una navegación al mismo hash sin volver al catálogo y un intento repetido de alta que la aplicación rechazó por duplicado. Se conservaron los fallos y se corrigió solo la comprobación auxiliar, sin resetear datos ni modificar producción.

## Verificaciones y condiciones pendientes

- MP, POS/Point y ARCA oficiales, fiscalidad/anulación completas, aceptación integral y prueba con lector USB siguen pendientes. Las devoluciones registran declaraciones sintéticas; no ejecutaron transferencias reales.
- Permanecen pendientes G-IVA (validación académica de IVA 21%), G-POS (aceptación del POS virtual), fecha oficial, aceptación de entrega parcial, acceso docente efectivo y fuentes todavía no recuperadas. Una invitación al repositorio no acredita aceptación ni consulta de los archivos por el docente.

## Conservación de evidencias

Las evidencias originales y su revisión se conservan privadamente por los integrantes. No se publican logs completos, credenciales, bases, perfiles, certificados privados ni el paquete de evidencia. Los resultados de este documento corresponden al ensayo indicado; las condiciones pendientes se mantienen diferenciadas de las comprobaciones satisfactorias.
