# SGCI · Sistema de Gestión Comercial Inteligente

**Francisco Gerardi y Agustín Gómez** · Escuela Da Vinci · Analista de Sistemas · Seminario Final 2026

SGCI reúne el trabajo de caja, el inventario, los gastos y la gestión fiscal de un comercio. La Web registra operaciones. La aplicación Android permite consultar la misma información desde el teléfono, según el rol del usuario.

[Web académica](https://sgci-academico.onrender.com/) · [Manual de usuario](docs/entrega-final/01-Manual.pdf) · [Índice de los 14 documentos](docs/entrega-final/README.md) · [Pruebas y resultados](docs/entrega-final/03-Casos-de-prueba.pdf)

## Qué se puede evaluar

| Canal | Recorrido |
| --- | --- |
| Web · Cajero | Buscar productos o leer un código de barras, preparar una venta, cobrar y consultar el ticket y el historial. |
| Web · Administrador | Gestionar catálogo y Cajeros, consultar bajo stock y movimientos, ajustar existencias, registrar gastos, revisar el resumen y gestionar comprobantes y anulaciones. |
| Android · ambos roles | Consultar productos, ventas y detalle fiscal. El Administrador también accede a Bajo stock, Gastos y Resumen. |

La instalación académica usa **datos sintéticos sin validez fiscal**. El efectivo se registra al declarar su recepción. El QR y Point débito o crédito en una cuota son simulaciones. No transfieren dinero. Las pruebas oficiales realizadas por separado y sus pendientes se detallan en los casos CP-16 y CP-17.

La gestión fiscal asistida prepara datos, registra facturas y notas de crédito de ensayo y permite exportar una planilla para el contador. La emisión automática ante ARCA queda pendiente de homologación. La alternativa tiene aceptación docente condicionada. El alcance original, los resultados y los límites se pueden contrastar en la [matriz de trazabilidad](docs/entrega-final/13-Matriz-de-trazabilidad.pdf).

## Ejecutar en una computadora

Usá **Node.js 24** desde 24.15.0, **npm 11** y **PostgreSQL 18**. Para probar el circuito sin cuentas externas, seguí la [demostración local](backend/README.md). En PowerShell, con los binarios de PostgreSQL en el PATH y desde la raíz de una copia limpia, ejecutá cada paso tras comprobar el anterior.

```powershell
npm ci --prefix backend
npm ci --prefix web
$env:SGCI_PG_BIN = Split-Path (Get-Command pg_ctl).Source
node tools/fiscal-local.mjs demo --demo-unificada
```

Abrí `http://127.0.0.1:3498`. Los accesos generados para esa instalación quedan en `.local/demo-unificada/accesos.txt`. Mantenelos en privado. Esta alternativa tiene su propia base y un simulador fiscal local. El APK académico requiere Internet y consulta el servidor remoto.

| Para revisar | Guía y pruebas |
| --- | --- |
| API y base de datos | [Instalación, 25 migraciones y pruebas aisladas](backend/README.md) · [Cuentas y permisos](backend/AUTH.md) |
| Web | [Desarrollo, compilación y Playwright](web/README.md) |
| Android | [Cliente, exportación y emulador](mobile/README.md) · [Receta de compilación](tools/deploy/README.md) |
| Validación conjunta | [Flujo de calidad](.github/workflows/calidad.yml) con tres módulos y pruebas de integración en PostgreSQL descartable. |

## Estado de la entrega

- La Web académica puede demorar en responder después de un período de inactividad. El equipo comunica las credenciales de evaluación por un canal privado.
- El equipo informó la prueba física del APK **0.2.3**, código 5, para Android 7 o posterior en ARM64. Su publicación en GitHub Releases está pendiente. La versión de noviembre es un antecedente. El [índice](docs/entrega-final/README.md) contiene el nombre y la huella del archivo aprobado.
- Los documentos están en revisión. Falta confirmar los enlaces de Drive y del instalador en el formulario PL03. Sigue pendiente la medición de referencia con dos equipos (CP-18).

## Autoría y herramientas

El equipo utilizó Codex y ChatGPT para asistir en la implementación, las pruebas, la revisión y la documentación. Francisco y Agustín definieron el alcance y revisaron los resultados. El [informe técnico](docs/entrega-final/12-Informe-tecnico.pdf) detalla los aportes, el uso de IA y las limitaciones que quedan abiertas.

La [entrega de noviembre](docs/entrega-2026/README.md) conserva sus archivos originales y sus resultados históricos.
