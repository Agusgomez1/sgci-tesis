"""Sales read journeys on Android, existing Web UI, HTTP and disposable PostgreSQL."""
import sys
sys.dont_write_bytecode = True
import datetime
import json
import re
import subprocess
import threading
import time
import urllib.error
import urllib.request
import uuid
import android as a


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


def fixture(action):
    result = subprocess.run(['node', '--env-file=.env.test', 'tests/sales-database.mjs', action], cwd=a.ROOT, capture_output=True, timeout=40)
    assert result.returncode == 0, 'Falló el fixture de ventas.'
    return json.loads(result.stdout) if result.stdout.strip() else None


def seek(label, up=False, button=False):
    for _ in range(15):
        if a.find(label, exact=button, button=button) is not None:
            return
        # Overlapping viewports prevent a fling from skipping the header of a long list.
        a.adb('shell', 'input', 'swipe', '360', '650' if up else '1100', '360', '1100' if up else '650', '600')
    raise AssertionError('No se encontró el control nativo: ' + label)


def tap(label, up=False):
    seek(label, up, button=True)
    element = a.find(label, exact=True, button=True)
    assert element is not None
    x1, y1, x2, y2 = map(int, re.findall(r'\d+', element.get('bounds', '')))
    a.adb('shell', 'input', 'tap', str((x1 + x2) // 2), str((y1 + y2) // 2))
    time.sleep(0.4)


def read(label):
    seek('Consultado a las')
    seek(label)


def web(action, sale_id, username='mobile.cajero'):
    result = subprocess.run(['node', 'tests/web-sales.mjs'], input=json.dumps({'password': password, 'id': sale_id, 'action': action, 'username': username}),
                            encoding='utf-8', capture_output=True, cwd=a.ROOT, timeout=90)
    assert result.returncode == 0, 'Falló el recorrido Web de ventas.'
    return json.loads(result.stdout)


class FaultProxy(a.Proxy):
    # HTTP/1.0 closed large replies prematurely in the Android emulator (EOF).
    # Keep Content-Length framing and a persistent connection for full pages.
    protocol_version = 'HTTP/1.1'

    def handle_request(self):
        if self.path.startswith('/api/sales') and a.mode in ('invalid', 'forbidden', 'unavailable'):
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
    fixture('seed')
    day = datetime.datetime.now(datetime.timezone(datetime.timedelta(hours=-3))).date().isoformat()
    period = 'from=' + day + '&through=' + day
    a.adb('reverse', 'tcp:8084', 'tcp:8084')
    a.restart()
    a.login('mobile.cajero', password)
    a.wait('Sesión verificada')
    tap('Consultar ventas')
    read('No hay ventas para el período')
    a.screenshot('sales-empty')
    seek('Desde (AAAA-MM-DD)', up=True)
    a.fill('sales-from', '2026-02-30')
    a.adb('shell', 'input', 'keyevent', 'KEYCODE_BACK')
    tap('Aplicar filtros')
    a.wait('Ingresá fechas reales')
    seek('Desde (AAAA-MM-DD)', up=True)
    a.fill('sales-from', day)
    a.adb('shell', 'input', 'keyevent', 'KEYCODE_BACK')
    tap('Aplicar filtros')
    read('No hay ventas para el período')
    a.record('Listado vacío y fecha imposible se distinguen sin inventar resultados ni ejecutar escrituras')

    sale_id = str(uuid.uuid4())
    original = web('create', sale_id)
    assert original['state'] == 'PENDIENTE' and original['total'] == '2469.12' and original['payment'] is None
    before_reads = fixture('commercial')
    tap('Actualizar consulta', up=True)
    read('Ver venta ' + sale_id)
    tap('Ver venta ' + sale_id)
    read('PENDIENTE')
    seek('ARS 2.469,12')
    seek('Producto 001')
    seek('Cantidad: 2')
    a.screenshot('sales-pending-detail')
    assert fixture('commercial') == before_reads
    a.record('Venta preparada en la UI Web aparece en Android con responsable, detalle e importe idénticos')

    confirmed = web('receive', sale_id)
    assert confirmed['state'] == 'CONFIRMADA' and confirmed['payment']['state'] == 'APROBADO'
    before_reads = fixture('commercial')
    tap('Actualizar consulta', up=True)
    read('CONFIRMADA')
    seek('Efectivo · APROBADO')
    seek('Obligación fiscal pendiente.')
    seek('Sin comprobante almacenado.')
    a.screenshot('sales-confirmed-fiscal')
    assert fixture('commercial') == before_reads
    a.record('Cobro confirmado en Web se refleja al actualizar Android; obligación pendiente distinta de comprobante ausente')

    tap('Volver al listado', up=True)
    tap('Canceladas', up=True)
    tap('Aplicar filtros')
    read('No hay ventas para el período')
    tap('Confirmadas', up=True)
    tap('Aplicar filtros')
    read('Ver venta ' + sale_id)
    a.record('Filtros por estado conservan el período de registro y diferencian resultado vacío')
    status, _, admin_cookie = request('auth/web/login', data={'username': 'mobile.admin', 'password': password})
    assert status == 200
    admin_sale = str(uuid.uuid4())
    status, data, _ = request('sales', data={'id': admin_sale, 'items': [{'productId': original['items'][0]['productId'], 'quantity': 1}]}, cookie=admin_cookie)
    assert status == 201
    tap('Todas', up=True)
    tap('Aplicar filtros')
    read('Ver venta ' + admin_sale)
    tap('Ver venta ' + admin_sale)
    read('Responsable: Administrador de prueba (mobile.admin)')
    assert a.find('Iniciar cobro en efectivo') is None
    a.screenshot('sales-cashier-other-owner')
    a.record('Cajero consulta una venta ajena del Administrador sin acciones de gestión')
    tap('Volver a mi cuenta', up=True)
    tap('Cerrar sesión')
    a.wait('Sesión cerrada')
    a.login('mobile.admin', password)
    a.wait('Sesión verificada')
    tap('Consultar ventas')
    read('Ver venta ' + sale_id)
    tap('Ver venta ' + sale_id)
    read('CONFIRMADA')
    seek('Responsable: Cajero de prueba (mobile.cajero)')
    a.screenshot('sales-admin-other-owner')
    for username in ('mobile.admin', 'mobile.cajero'):
        status, data, _ = request('auth/mobile/login', data={'username': username, 'password': password})
        assert status == 200
        token = data['sessionToken']
        status, data, _ = request('sales/' + sale_id, token)
        assert status == 200 and data['sale']['actions'] == {'cancel': False, 'confirm': False}
        historical = {k: v for k, v in data['sale'].items() if k != 'actions'}
        assert historical == confirmed, 'Diferencia Web/API en: ' + ', '.join(k for k in historical if historical[k] != confirmed.get(k))
    assert web('inspect', sale_id, 'mobile.admin') == confirmed
    a.record('Ambos roles consultan propia/ajena con mismos datos entre Android, API y vista Web')

    for fault in ('offline', 'invalid', 'forbidden', 'unavailable'):
        a.mode = fault
        tap('Actualizar consulta', up=True)
        a.wait('Lectura no actualizada')
        assert a.find('ARS 2.469,12') is None
        a.screenshot('sales-' + fault)
        a.mode = 'online'
        tap('Actualizar consulta')
        read('CONFIRMADA')
    a.record('Desconexión, contrato inválido, 403 y 503 controlados retiran la lectura anterior; reconsulta real recupera datos')

    status, data, _ = request('auth/mobile/login', data={'username': 'mobile.admin', 'password': password})
    assert status == 200
    mobile_admin = data['sessionToken']
    status, data, _ = request('auth/mobile/login', data={'username': 'mobile.cajero', 'password': password})
    assert status == 200
    mobile_cash = data['sessionToken']
    before_reads = fixture('commercial')
    for token in (mobile_admin, mobile_cash):
        for path, body in [('sales', {'id': str(uuid.uuid4()), 'items': [{'productId': original['items'][0]['productId'], 'quantity': 1}]}),
                           ('sales/' + sale_id + '/preparation', {'expectedRevisionId': confirmed['revisionId'], 'items': [{'productId': original['items'][0]['productId'], 'quantity': 1}]}),
                           ('sales/' + sale_id + '/review', {'expectedRevisionId': confirmed['revisionId']}),
                           ('sales/' + sale_id + '/cash-payment', {'revisionId': confirmed['revisionId'], 'accepted': True}),
                           ('sales/' + sale_id + '/cash-payment/receive', {'paymentId': confirmed['payment']['id'], 'received': True}),
                           ('sales/' + sale_id + '/cancel', {'revisionId': confirmed['revisionId'], 'paymentId': confirmed['payment']['id'], 'confirmed': True, 'noCashReceived': True}),
                           ('sales/' + sale_id + '/resolve', {'paymentId': confirmed['payment']['id'], 'confirmed': True})]:
            assert request(path, token, body)[0] == 403
    assert request('sales?' + period)[0] == 401
    assert fixture('commercial') == before_reads
    a.record('Catorce escrituras directas MOBILE rechazadas 403, sin cambiar ventas, pagos, renglones, stock ni movimientos')

    fixture('history')
    tap('Actualizar consulta', up=True)
    read('Responsable: Cajero de prueba (mobile.cajero)')
    seek('Producto 001')
    seek('Código: P001')
    seek('Subtotal: ARS 2.469,12')
    a.screenshot('sales-history-after-deactivation')
    status, data, _ = request('sales/' + sale_id, mobile_admin)
    assert status == 200 and {k: v for k, v in data['sale'].items() if k != 'actions'} == confirmed
    a.record('Edición/baja de producto y cuenta conserva los datos e importes históricos de la venta')

    fixture('pages')
    tap('Volver al listado', up=True)
    read('Página siguiente de ventas')
    before_reads = fixture('commercial')
    tap('Página siguiente de ventas')
    read('Sin pago registrado')
    assert a.find('Página siguiente de ventas', exact=True) is None
    tap('Primera página de ventas', up=True)
    read('Ver venta ' + sale_id)
    assert fixture('commercial') == before_reads
    a.record('Más de 100 ventas: segunda página real y regreso a la primera sin escrituras')

    status, _, cookie = request('auth/web/login', data={'username': 'mobile.admin', 'password': password})
    assert status == 200
    many_id = str(uuid.uuid4())
    items = [{'productId': '00000000-0000-4000-8000-' + str(n).zfill(12), 'quantity': 1} for n in range(2, 103)]
    status, data, _ = request('sales', data={'id': many_id, 'items': items}, cookie=cookie)
    assert status == 201 and data['sale']['itemCount'] == 101
    many = data['sale']
    tap('Actualizar consulta', up=True)
    read('Ver venta ' + many_id)
    tap('Ver venta ' + many_id)
    read('Productos · 101 en total')
    tap('Página siguiente de productos')
    read('Producto 102')
    assert a.find('Página siguiente de productos', exact=True) is None
    a.screenshot('sales-last-line')
    tap('Primeros productos', up=True)
    read('Productos · 101 en total')
    assert request('sales/' + many_id + '/review', data={'expectedRevisionId': many['revisionId']}, cookie=cookie)[0] == 200
    tap('Página siguiente de productos')
    a.wait('El detalle cambió')
    assert a.find('Producto 102') is None
    tap('Actualizar consulta', up=True)
    read('Productos · 101 en total')
    a.record('Detalle de 101 renglones: página final y revisión reemplazada rechazada, con reconsulta desde el inicio')

    status, data, _ = request('sales/' + many_id, cookie=cookie)
    assert status == 200
    cancel = data['sale']
    assert request('sales/' + many_id + '/cancel', data={'revisionId': cancel['revisionId'], 'paymentId': None, 'confirmed': True, 'noCashReceived': True}, cookie=cookie)[0] == 200
    tap('Actualizar consulta', up=True)
    read('CANCELADA')
    seek('Cancelación registrada')
    seek('Realizada por: Administrador de prueba')
    a.screenshot('sales-cancelled-resolution')
    a.record('Cancelación registrada por Web/API queda visible con resolución y responsable, sin acciones Mobile')

    blocked_id = str(uuid.uuid4())
    status, data, _ = request('sales', data={'id': blocked_id, 'items': [items[0]]}, cookie=cookie)
    assert status == 201
    status, data, _ = request('sales/' + blocked_id + '/cash-payment', data={'revisionId': data['sale']['revisionId'], 'accepted': True}, cookie=cookie)
    assert status == 200
    payment_id = data['sale']['payment']['id']
    fixture('block')
    status, data, _ = request('sales/' + blocked_id + '/cash-payment/receive', data={'paymentId': payment_id, 'received': True}, cookie=cookie)
    assert status == 200 and data['sale']['state'] == 'PENDIENTE' and data['sale']['payment']['state'] == 'APROBADO'
    tap('Volver al listado', up=True)
    read('Ver venta ' + blocked_id)
    tap('Ver venta ' + blocked_id)
    read('PENDIENTE')
    seek('El pago está aprobado y la venta sigue pendiente')
    seek('Requiere atención administrativa en Web')
    a.screenshot('sales-blocked')
    fixture('unblock')
    status, data, _ = request('sales/' + blocked_id + '/resolve', data={'paymentId': payment_id, 'confirmed': True}, cookie=cookie)
    assert status == 200 and data['sale']['state'] == 'CONFIRMADA'
    tap('Actualizar consulta', up=True)
    read('CONFIRMADA')
    seek('Confirmación administrativa')
    seek('Impedimento anterior: Producto inactivo')
    a.screenshot('sales-resolved')
    a.record('Pago aprobado con impedimento permanece pendiente; resolución Web/API posterior conserva causa e historia')

    a.fixture('expire')
    tap('Actualizar consulta', up=True)
    a.wait('La sesión venció o fue revocada')
    assert a.find('Cancelación registrada') is None
    a.record('401 real retira la historia y exige iniciar sesión nuevamente')
    a.login('mobile.admin', password)
    a.wait('Sesión verificada')
    tap('Consultar ventas')
    read('Ver venta ' + many_id)
    a.adb('shell', 'input', 'keyevent', 'KEYCODE_HOME')
    a.restart()
    a.wait('Sesión verificada')
    tap('Consultar ventas')
    read('Ver venta ' + many_id)
    tap('Volver a mi cuenta', up=True)
    tap('Cerrar sesión')
    a.wait('Sesión cerrada')
    a.record('Reinicio verifica sesión y consulta de nuevo sin caché comercial; cierre real disponible')
    report = {'passed': a.passed, 'shared_sale': {'id': sale_id, 'total': confirmed['total'], 'state': confirmed['state']},
              'android': a.adb('shell', 'getprop', 'ro.build.version.release').strip(),
              'size': a.adb('shell', 'wm', 'size').strip(), 'density': a.adb('shell', 'wm', 'density').strip(),
              'expo_go': re.search(r'versionName=(\S+)', a.adb('shell', 'dumpsys', 'package', 'host.exp.exponent')).group(1)}
    (a.RESULTS / 'sales-android.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    print('PASS:', len(a.passed), 'recorridos Android/Web/HTTP de ventas', flush=True)
finally:
    server.shutdown()
    server.server_close()
    (a.RESULTS / 'sales-transport.json').write_text(json.dumps(a.transport, indent=2), encoding='utf-8')
