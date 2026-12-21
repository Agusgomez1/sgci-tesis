"""Read-only administration on Android, existing Web UI and real disposable PostgreSQL."""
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
from android import request


def fixture(action):
    return a.fixture(action, 'administration-database.mjs')


def seek(label, up=False, button=False):
    for _ in range(18):
        element = a.find(label, exact=button, button=button)
        if element is not None:
            return element
        a.adb('shell', 'input', 'swipe', '360', '650' if up else '1100', '360', '1100' if up else '650', '600')
    raise AssertionError('No se encontró el control nativo: ' + label)


def tap(label, up=False):
    element = seek(label, up, button=True)
    assert element is not None
    x1, y1, x2, y2 = map(int, re.findall(r'\d+', element.get('bounds', '')))
    a.adb('shell', 'input', 'tap', str((x1 + x2) // 2), str((y1 + y2) // 2))
    time.sleep(0.4)


def read(label):
    seek('Consultado a las')
    seek(label)


def dates(start, end):
    seek('list-filters', up=True)
    if a.find('admin-from') is None:
        tap('list-filters')
    seek('Desde (AAAA-MM-DD)')
    a.fill('admin-from', start)
    a.adb('shell', 'input', 'keyevent', 'KEYCODE_BACK')
    seek('Hasta (AAAA-MM-DD)')
    a.fill('admin-through', end)
    a.adb('shell', 'input', 'keyevent', 'KEYCODE_BACK')
    tap('Aplicar filtros')


def web(action, expense_id=None, start=None, end=None):
    result = subprocess.run(['node', 'tests/web-administration.mjs'],
                            input=json.dumps({'password': password, 'id': expense_id, 'action': action, 'from': start or month, 'through': end or day}),
                            encoding='utf-8', capture_output=True, cwd=a.ROOT, timeout=100)
    assert result.returncode == 0, result.stderr or 'Falló el recorrido Web administrativo.'
    return json.loads(result.stdout)


server = a.start_fault_proxy(('/api/expenses', '/api/summary'))
try:
    password = a.fixture('prepare')['password']
    a.fixture('products')
    day = datetime.datetime.now(datetime.timezone(datetime.timedelta(hours=-3))).date().isoformat()
    month = day[:8] + '01'
    period = 'from=' + month + '&through=' + day
    expense_id = str(uuid.uuid4())
    a.adb('reverse', 'tcp:8084', 'tcp:8084')
    a.restart()
    a.login('mobile.admin', password)
    a.wait('Sesión verificada')
    tap('Consultar gastos')
    read('No hay gastos para el período')
    a.screenshot('administration-empty')
    dates('2026-02-30', day)
    seek('Ingresá fechas reales')
    assert a.find('No hay gastos para el período') is None
    dates(month, day)
    read('No hay gastos para el período')
    a.record('Gastos vacíos y fecha imposible se distinguen; editar filtros retira la lectura anterior')

    created = web('create', expense_id)
    assert created['state'] == 'VIGENTE' and created['amount'] == '0.30'
    before = fixture('commercial')
    tap('Actualizar consulta', up=True)
    read('Ver gasto ' + expense_id)
    tap('Ver gasto ' + expense_id)
    read('Insumos compartidos')
    seek('ARS 0,30')
    seek('Responsable: Administrador de prueba (mobile.admin)')
    seek('Observaciones: Sin observaciones')
    a.screenshot('administration-expense')
    assert fixture('commercial') == before
    a.record('Alta realizada en la UI Web se consulta en Android con importe, estado y responsable idénticos')

    for fault in ('offline', 'invalid', 'forbidden', 'unavailable'):
        a.mode = fault
        tap('Actualizar consulta', up=True)
        a.wait('Lectura no actualizada')
        assert a.find('Insumos compartidos') is None
        a.screenshot('administration-expense-' + fault)
        a.mode = 'online'
        tap('Actualizar consulta', up=True)
        read('Insumos compartidos')
    a.record('Gastos: desconexión, contrato inválido, 403 y 503 retiran datos; relectura explícita recupera el detalle')

    tap('Volver a mi cuenta', up=True)
    tap('Consultar resumen')
    read('Ventas confirmadas: 0')
    seek('ARS -0,30')
    a.screenshot('administration-negative')
    status, login, _ = request('auth/mobile/login', data={'username': 'mobile.admin', 'password': password})
    assert status == 200
    token = login['sessionToken']
    native_summary = request('summary?' + period, token)[1]['summary']
    assert native_summary == web('summary')
    assert native_summary['salesTotal'] == '0.00' and native_summary['expensesTotal'] == '0.30' and native_summary['difference'] == '-0.30'
    assert request('expenses/' + expense_id, token)[1]['expense'] == created
    a.record('Resumen negativo exacto coincide entre UI Android, UI Web y API para el mismo período')

    for fault in ('offline', 'invalid', 'forbidden', 'unavailable'):
        a.mode = fault
        tap('Actualizar consulta', up=True)
        a.wait('Lectura no actualizada')
        assert a.find('Ventas confirmadas:') is None and a.find('ARS -0,30') is None
        a.screenshot('administration-summary-' + fault)
        a.mode = 'online'
        tap('Actualizar consulta', up=True)
        read('Ventas confirmadas: 0')
    a.record('Resumen: desconexión, contrato inválido, 403 y 503 no se confunden con ceros ni conservan totales anteriores')

    voided = web('void', expense_id)
    assert voided['state'] == 'BAJA' and voided['void'] is not None
    tap('Actualizar consulta', up=True)
    read('Ventas confirmadas: 0')
    seek('ARS 0,00')
    current = request('summary?' + period, token)[1]['summary']
    assert current == web('summary') and current['expensesTotal'] == '0.00' and current['difference'] == '0.00'
    a.screenshot('administration-zero')
    a.record('Baja en la UI Web se excluye al actualizar Android; resumen vacío real coincide con Web y API')

    status, _, cookie = request('auth/web/login', data={'username': 'mobile.admin', 'password': password})
    assert status == 200
    sale_id = str(uuid.uuid4())
    status, data, _ = request('sales', cookie=cookie, data={'id': sale_id, 'items': [{'productId': '00000000-0000-4000-8000-000000000002', 'quantity': 1}]})
    assert status == 201
    revision = data['sale']['revisionId']
    status, data, _ = request('sales/' + sale_id + '/cash-payment', cookie=cookie, data={'revisionId': revision, 'accepted': True})
    assert status == 200
    status, data, _ = request('sales/' + sale_id + '/cash-payment/receive', cookie=cookie, data={'paymentId': data['sale']['payment']['id'], 'received': True})
    assert status == 200 and data['sale']['state'] == 'CONFIRMADA'
    assert request('sales', cookie=cookie, data={'id': str(uuid.uuid4()), 'items': [{'productId': '00000000-0000-4000-8000-000000000002', 'quantity': 1}]})[0] == 201
    tap('Actualizar consulta', up=True)
    read('Ventas confirmadas: 1')
    seek('ARS 1.234,56')
    current = request('summary?' + period, token)[1]['summary']
    assert current == web('summary') and current['salesCount'] == '1' and current['salesTotal'] == '1234.56' and current['difference'] == '1234.56'
    a.screenshot('administration-positive')
    a.record('Venta confirmada y pendiente reales: solo la confirmada suma; Android, Web y API conservan el mismo total')

    dates('2000-01-01', '2000-01-01')
    read('Ventas confirmadas: 0')
    tap('Consultar bajo stock actual', up=True)
    read('Producto 001')
    seek('Stock disponible: 0')
    a.screenshot('administration-low-stock')
    a.record('Bajo stock actual accesible desde resumen; independiente del período histórico vacío')

    tap('Volver a mi cuenta', up=True)
    tap('Consultar gastos')
    tap('list-filters', up=True)
    tap('Bajas')
    tap('Aplicar filtros')
    read('Ver gasto ' + expense_id)
    tap('Ver gasto ' + expense_id)
    read('BAJA')
    seek('Baja realizada por: Administrador de prueba (mobile.admin)')
    assert voided['responsible'] == created['responsible']
    assert all(voided[field] == created[field] for field in ('id', 'spentOn', 'concept', 'amount', 'registeredAt'))
    tap('Actualizar consulta', up=True)
    read('Responsable: Administrador de prueba (mobile.admin)')
    seek('Baja realizada por: Administrador de prueba (mobile.admin)')
    a.screenshot('administration-void-history')
    tap('Volver al listado', up=True)
    tap('list-filters', up=True)
    tap('Vigentes')
    tap('Aplicar filtros')
    read('No hay gastos para el período')
    a.record('Filtro vigente/baja, detalle y responsables históricos conservan el gasto original tras la baja y una nueva lectura')

    fixture('pages')
    tap('list-filters', up=True)
    tap('Todos')
    dates('2001-01-01', '2001-01-01')
    read('Página siguiente de gastos')
    status, first, _ = request('expenses?from=2001-01-01&through=2001-01-01', token)
    assert status == 200 and len(first['expenses']) == 100 and first['next']
    status, second, _ = request('expenses?from=2001-01-01&through=2001-01-01&after=' + first['next'], token)
    assert status == 200 and len(second['expenses']) == 1 and second['next'] is None
    for offset in (26, 51, 76, 101):
        tap('Página siguiente de gastos', up=True)
        read(f'Mostrando {offset}–')
    last_expense = second['expenses'][0]
    read(last_expense['concept'])
    tap('Ver gasto ' + last_expense['id'])
    read(last_expense['concept'])
    tap('Volver al listado', up=True)
    read('Mostrando 101–')
    seek(last_expense['concept'])
    assert a.find('Página siguiente de gastos', exact=True, button=True) is None
    a.screenshot('administration-page-five')
    tap('Primera página de gastos', up=True)
    read('Página siguiente de gastos')
    a.record('101 gastos consultables en cinco páginas de hasta 25, sin limitar el historial ni perder filtros')

    before = fixture('commercial')
    for username in ('mobile.admin', 'mobile.cajero'):
        status, login, _ = request('auth/mobile/login', data={'username': username, 'password': password})
        assert status == 200
        bearer = login['sessionToken']
        expected = 200 if username == 'mobile.admin' else 403
        for path in ('expenses?' + period, 'expenses/' + expense_id, 'summary?' + period, 'products/low-stock'):
            assert request(path, bearer)[0] == expected
        assert request('expenses', bearer, {'id': str(uuid.uuid4()), 'spentOn': day, 'concept': 'No crear', 'amount': '1.00'})[0] == 403
        assert request('expenses/' + expense_id + '/void', bearer, {'confirmed': True})[0] == 403
    assert request('expenses?' + period)[0] == 401 and request('summary?' + period)[0] == 401
    assert fixture('commercial') == before
    a.record('Ambos roles MOBILE no crean ni dan de baja gastos; Cajero no lee administración ni bajo stock; sin efectos comerciales')

    a.fixture('expire')
    tap('Actualizar consulta', up=True)
    a.wait('La sesión venció o fue revocada')
    a.login('mobile.cajero', password)
    a.wait('Sesión verificada')
    assert a.find('Consultar gastos') is None and a.find('Consultar resumen') is None
    a.screenshot('administration-cashier')
    tap('Cerrar sesión')
    a.wait('Sesión cerrada')
    a.restart()
    a.wait('Ingresá con tu cuenta')
    assert a.find('Insumos compartidos') is None
    a.record('401 retira administración; Cajero no ofrece accesos; cierre y reinicio no restauran datos comerciales')
    report = {'passed': a.passed, 'android': a.adb('shell', 'getprop', 'ro.build.version.release').strip(),
              'size': a.adb('shell', 'wm', 'size').strip(), 'density': a.adb('shell', 'wm', 'density').strip()}
    (a.RESULTS / 'administration-android.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    print(f'{len(a.passed)} recorridos administrativos Android/Web/HTTP aprobados.', flush=True)
finally:
    (a.RESULTS / 'administration-transport.json').write_text(json.dumps(a.transport, indent=2), encoding='utf-8')
    a.mode = 'online'
    server.shutdown()
    server.server_close()
