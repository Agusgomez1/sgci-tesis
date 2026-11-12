"""T19: real Android/Web/API/DB; run after android.py, never concurrently."""
import sys
sys.dont_write_bytecode = True
import json
import re
import subprocess
import threading
import urllib.error
import urllib.request
import android as a

PRODUCT = '00000000-0000-4000-8000-000000000001'
INACTIVE = '00000000-0000-4000-8000-000000000003'


def request(path, token=None, data=None, cookie=None):
    headers = {'Content-Type': 'application/json', 'Origin': 'http://127.0.0.1:5173'}
    if token:
        headers['Authorization'] = 'Bearer ' + token
    if cookie:
        headers['Cookie'] = cookie
    req = urllib.request.Request('http://127.0.0.1:3188/api/' + path,
                                 data=None if data is None else json.dumps(data).encode(), headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=20) as response:
            return response.status, json.loads(response.read() or b'{}'), response.headers.get('Set-Cookie', '').split(';')[0]
    except urllib.error.HTTPError as error:
        return error.code, {}, ''


def seek(label, up=False, button=False):
    for _ in range(12):
        if a.find(label, exact=button, button=button) is not None:
            return
        a.adb('shell', 'input', 'swipe', '360', '450' if up else '1300', '360', '1300' if up else '450', '180')
    raise AssertionError('No se encontró el control nativo: ' + label)


def tap(label, up=False):
    seek(label, up, button=True)
    element = a.find(label, exact=True, button=True)
    assert element is not None
    x1, y1, x2, y2 = map(int, re.findall(r'\d+', element.get('bounds', '')))
    a.adb('shell', 'input', 'tap', str((x1 + x2) // 2), str((y1 + y2) // 2))


def read(label):
    a.wait('Consultado a las')
    seek(label)


class FaultProxy(a.Proxy):
    # Avoid premature EOF for full catalog pages in the Android emulator.
    protocol_version = 'HTTP/1.1'

    def handle_request(self):
        if self.path.startswith('/api/products') and a.mode in ('invalid', 'forbidden', 'unavailable'):
            status = {'invalid': 200, 'forbidden': 403, 'unavailable': 503}[a.mode]
            data = b'{invalid' if a.mode == 'invalid' else b'{}'
            a.transport.append({'path': self.path, 'injected_status': status})
            self.send_response(status)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(data)))
            self.end_headers()
            self.wfile.write(data)
        else:
            super().handle_request()
    do_GET = handle_request


server = a.ThreadingHTTPServer(('127.0.0.1', 3189), FaultProxy)
threading.Thread(target=server.serve_forever, daemon=True).start()
try:
    password = a.fixture('prepare')['password']
    a.fixture('products')
    a.adb('reverse', 'tcp:8084', 'tcp:8084')
    a.restart()
    a.login('mobile.cajero', password)
    a.wait('Sesión verificada')
    tap('Consultar productos')
    read('Producto 001')
    assert a.find('Bajo stock', exact=True) is None
    tap('Ver detalle de P001')
    read('Stock disponible: 0')
    seek('ARS 1.234,56')
    seek('Descripción de prueba compartida')
    a.screenshot('products-cajero-detail')
    a.record('Cajero consulta detalle, precio final exacto y stock cero en Android')
    result = subprocess.run(['node', 'tests/web-stock.mjs'], input=json.dumps({'password': password}),
                            text=True, capture_output=True, cwd=a.ROOT, timeout=90)
    assert result.returncode == 0, 'Falló el recorrido Web del ajuste.'
    web = json.loads(result.stdout)
    assert web == {'code': 'P001', 'stock': 7}
    tap('Actualizar consulta', up=True)
    read('Stock disponible: 7')
    a.screenshot('products-mobile-stock-7')
    a.record('Ajuste confirmado en la UI Web aparece en una nueva lectura Android del mismo producto')
    a.mode = 'offline'
    tap('Actualizar consulta', up=True)
    a.wait('Lectura no actualizada')
    assert a.find('Stock disponible:') is None
    a.screenshot('products-offline')
    a.mode = 'online'
    tap('Actualizar consulta')
    read('Stock disponible: 7')
    a.record('Desconexión oculta la lectura anterior y recuperación consulta al backend')
    for fault in ('invalid', 'forbidden', 'unavailable'):
        a.mode = fault
        tap('Actualizar consulta', up=True)
        a.wait('Lectura no actualizada')
        assert a.find('Stock disponible:') is None
        a.mode = 'online'
        tap('Actualizar consulta')
        read('Stock disponible: 7')
    a.record('Contrato inválido, 403 y 503 controlados no muestran datos anteriores como actuales')
    tap('Catálogo', up=True)
    read('Página siguiente')
    tap('Página siguiente')
    read('Producto 102')
    assert a.find('Página siguiente', exact=True) is None
    tap('Primera página', up=True)
    read('Producto 001')
    a.record('Paginación real de 101 activos: segunda página y regreso a la primera')
    status, data, _ = request('auth/mobile/login', data={'username': 'mobile.cajero', 'password': password})
    assert status == 200
    cashier = data['sessionToken']
    status, data, _ = request('products', cashier)
    assert status == 200 and len(data['products']) == 100 and all(p['active'] for p in data['products'])
    assert request('products/' + INACTIVE, cashier)[0] == 404
    assert request('products/low-stock', cashier)[0] == 403
    status, _, cookie = request('auth/web/login', data={'username': 'mobile.admin', 'password': password})
    assert status == 200
    assert request('products/' + PRODUCT + '/activation', data={'active': False}, cookie=cookie)[0] == 200
    # The cashier had this product visible before Web deactivated it.
    tap('Ver detalle de P001')
    a.wait('El producto no está disponible')
    assert a.find('Stock disponible:') is None
    assert request('products/' + PRODUCT + '/activation', data={'active': True}, cookie=cookie)[0] == 200
    a.record('Inactivos no consultables por Cajero, incluso si Web los desactiva entre listado y detalle')
    a.fixture('expire')
    tap('Catálogo', up=True)
    a.wait('La sesión venció o fue revocada')
    assert a.find('Stock disponible:') is None
    a.record('401 real durante consulta retira datos comerciales y vuelve al ingreso')
    a.login('mobile.admin', password)
    a.wait('Sesión verificada')
    tap('Consultar productos')
    read('Producto 001')
    tap('Página siguiente', up=True)
    read('Producto 101')
    seek('Producto 102')
    tap('Primera página', up=True)
    read('Producto 001')
    tap('Ver detalle de P003')
    read('Inactivo')
    seek('Stock disponible: 10')
    a.screenshot('products-admin-inactive')
    a.record('Administrador consulta 102 productos y detalle inactivo; lista paginada sin duplicados')
    tap('Bajo stock', up=True)
    read('Producto 002')
    assert a.find('Producto 001') is None
    tap('Ver detalle de P002')
    read('Stock disponible: 5')
    seek('Stock mínimo: 5')
    a.screenshot('products-low-stock-equal')
    a.record('Bajo stock administrativo incluye igualdad con mínimo y excluye inactivos/saldo superior')
    # Restore zero through the backend Web adjustment contract, then query from Android.
    status, _, cookie = request('auth/web/login', data={'username': 'mobile.admin', 'password': password})
    assert status == 200
    status, data, _ = request('stock/products/' + PRODUCT + '/adjustments', data={'count': 0, 'reason': 'Recuento de prueba a cero'}, cookie=cookie)
    assert status == 201
    review = data['review']['id']
    assert request('stock/adjustments/' + review + '/confirm', data={'confirmed': True}, cookie=cookie)[0] == 200
    tap('Bajo stock', up=True)
    read('Producto 001')
    tap('Ver detalle de P001')
    read('Stock disponible: 0')
    seek('Stock mínimo: 0')
    a.record('Bajo stock incluye cero con mínimo cero después de una actualización real')
    status, data, _ = request('auth/mobile/login', data={'username': 'mobile.admin', 'password': password})
    assert status == 200
    admin = data['sessionToken']
    before = a.fixture('balances')
    for token in (admin, cashier):
        # The cashier token expired; use a freshly verified one for denial assertions.
        if token == cashier:
            status, data, _ = request('auth/mobile/login', data={'username': 'mobile.cajero', 'password': password})
            assert status == 200
            token = data['sessionToken']
        for path, body in [('products', {'code': 'NO', 'name': 'No crear', 'description': '', 'price': '1.00', 'minimumStock': 0}),
                           ('products/' + PRODUCT + '/details', {'code': 'NO', 'name': 'No editar', 'description': '', 'price': '1.00', 'minimumStock': 0}),
                           ('products/' + PRODUCT + '/activation', {'active': False}),
                           ('stock/products/' + PRODUCT + '/adjustments', {'count': 99, 'reason': 'No permitido'}),
                           ('stock/adjustments/' + review + '/confirm', {'confirmed': True})]:
            assert request(path, token, body)[0] == 403
    assert request('products')[0] == 401
    assert a.fixture('balances') == before
    a.record('Ambos roles MOBILE: escrituras de catálogo/stock rechazadas 403 sin cambios; sin sesión 401')
    a.fixture('empty')
    tap('Catálogo', up=True)
    a.wait('No hay productos disponibles')
    tap('Bajo stock')
    a.wait('No hay productos activos con bajo stock')
    a.screenshot('products-empty')
    a.record('Catálogo y bajo stock vacíos se distinguen de errores de consulta')
    a.adb('shell', 'input', 'keyevent', 'KEYCODE_HOME')
    a.restart()
    a.wait('Sesión verificada')
    tap('Consultar productos')
    a.wait('No hay productos disponibles')
    tap('Volver a mi cuenta', up=True)
    tap('Cerrar sesión')
    a.wait('Sesión cerrada')
    a.record('Reinicio verifica sesión y vuelve a consultar sin caché comercial; cierre real disponible')
    report = {'passed': a.passed, 'web_mobile': web, 'android': a.adb('shell', 'getprop', 'ro.build.version.release').strip(),
              'size': a.adb('shell', 'wm', 'size').strip(), 'density': a.adb('shell', 'wm', 'density').strip(),
              'expo_go': re.search(r'versionName=(\S+)', a.adb('shell', 'dumpsys', 'package', 'host.exp.exponent')).group(1)}
    (a.RESULTS / 'products-android.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    print(f'{len(a.passed)} recorridos de productos Android/Web/HTTP aprobados.', flush=True)
finally:
    (a.RESULTS / 'products-transport.json').write_text(json.dumps(a.transport, indent=2), encoding='utf-8')
    a.mode = 'online'
    a.fixture('activate')
    server.shutdown()
    server.server_close()
