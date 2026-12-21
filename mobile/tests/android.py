"""Native Android smoke suite; real backend/DB, disposable test accounts only.

Run from mobile/ with Metro on 8084 and backend on 3188. This suite owns a
loopback fault proxy on 3189 (EXPO_PUBLIC_API_URL=http://10.0.2.2:3189/api).
It uses only Python's standard library and adb; it never logs credentials.
"""
import http.client
import json
import os
from pathlib import Path
import re
import shlex
import subprocess
import threading
import time
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT = Path(__file__).resolve().parents[1]
ADB = str(Path(os.environ['ANDROID_HOME']) / 'platform-tools' / ('adb.exe' if os.name == 'nt' else 'adb'))
SERIAL = os.environ.get('ANDROID_SERIAL', 'emulator-5560')
URL = 'exp://127.0.0.1:8084?__expo_disable_fab=1&__expo_disable_auto_launch=1&__expo_disable_onboarding=1'
RESULTS = ROOT / 'test-results'
RESULTS.mkdir(exist_ok=True)
mode = 'online'
passed = []
transport = []


class Proxy(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def handle_request(self):
        started = time.monotonic()
        if mode == 'offline':
            transport.append({'path': self.path, 'result': 'offline'})
            self.close_connection = True
            return
        connection = http.client.HTTPConnection('127.0.0.1', 3188, timeout=10)
        try:
            body = self.rfile.read(int(self.headers.get('Content-Length', '0')))
            headers = {k: v for k, v in self.headers.items() if k.lower() not in ('host', 'connection')}
            connection.request(self.command, self.path, body=body, headers=headers)
            response = connection.getresponse()
            data = response.read()
            transport.append({'path': self.path, 'status': response.status, 'bytes': len(data), 'ms': round((time.monotonic() - started) * 1000)})
            if mode == 'lost-logout' and self.path == '/api/auth/logout':
                self.close_connection = True
                return  # Server committed; deliberately lose the response.
            self.send_response(response.status)
            for key, value in response.getheaders():
                if key.lower() not in ('connection', 'transfer-encoding', 'content-length'):
                    self.send_header(key, value)
            self.send_header('Content-Length', str(len(data)))
            self.end_headers()
            self.wfile.write(data)
        except (OSError, http.client.HTTPException):
            transport.append({'path': self.path, 'result': 'transport-error', 'ms': round((time.monotonic() - started) * 1000)})
            self.close_connection = True
        finally:
            connection.close()
            (RESULTS / 'transport.json').write_text(json.dumps(transport, indent=2), encoding='utf-8')

    do_GET = handle_request
    do_POST = handle_request


class FaultProxy(Proxy):
    # Avoid premature EOF for full catalog pages in the Android emulator.
    protocol_version = 'HTTP/1.1'

    def handle_request(self):
        if self.path.startswith(self.server.fault_paths) and mode in ('invalid', 'forbidden', 'unavailable'):
            status = {'invalid': 200, 'forbidden': 403, 'unavailable': 503}[mode]
            data = b'{invalid' if mode == 'invalid' else b'{}'
            transport.append({'path': self.path, 'injected_status': status})
            self.send_response(status)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(data)))
            self.end_headers()
            self.wfile.write(data)
        else:
            super().handle_request()
    do_GET = handle_request


def start_fault_proxy(paths):
    server = ThreadingHTTPServer(('127.0.0.1', 3189), FaultProxy)
    server.fault_paths = paths
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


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


def adb(*args, binary=False):
    try:
        result = subprocess.run([ADB, '-s', SERIAL, *args], capture_output=True, timeout=40)
    except subprocess.TimeoutExpired:
        raise AssertionError('ADB no respondió a tiempo.') from None
    if result.returncode:
        raise AssertionError('Falló una operación ADB; no se imprimen argumentos ni entradas.')
    return result.stdout if binary else result.stdout.decode('utf-8', errors='replace')


def fixture(action, script='database.mjs'):
    result = subprocess.run(['node', '--env-file=.env.test', 'tests/' + script, action],
                            cwd=ROOT, capture_output=True, timeout=40)
    if result.returncode:
        raise AssertionError('Falló la preparación de la base desechable.')
    return json.loads(result.stdout) if result.stdout.strip() else None


def tree():
    xml = adb('exec-out', 'uiautomator', 'dump', '/dev/tty')
    start, end = xml.find('<?xml'), xml.rfind('</hierarchy>')
    if start < 0 or end < 0:
        return None
    return ET.fromstring(xml[start:end + len('</hierarchy>')])


def find(label, exact=False, button=False):
    root = tree()
    if root is None:
        return None
    for element in root.iter('node'):
        bounds = list(map(int, re.findall(r'\d+', element.get('bounds', ''))))
        if len(bounds) != 4 or bounds[2] <= bounds[0] or bounds[3] <= bounds[1]:
            continue
        if button and element.get('clickable') != 'true':
            continue
        values = [element.get('text', ''), element.get('content-desc', ''), element.get('resource-id', '')]
        if any(value == label if exact else label in value for value in values):
            return element
    return None


def wait(label, timeout=45):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        element = find(label)
        if element is not None:
            return element
        time.sleep(1)
    # No XML dump: it can contain input credentials.
    raise AssertionError(f'No apareció el estado esperado: {label}')


def tap(label):
    # Administrative navigation can move session controls below the 360x800 viewport.
    if label in ('Cerrar sesión', 'Verificar sesión'):
        for _ in range(8):
            if find(label, exact=True, button=True) is not None:
                break
            adb('shell', 'input', 'swipe', '360', '1100', '360', '650', '600')
    element = wait(label)
    numbers = list(map(int, re.findall(r'\d+', element.get('bounds', ''))))
    assert len(numbers) == 4
    adb('shell', 'input', 'tap', str((numbers[0] + numbers[2]) // 2), str((numbers[1] + numbers[3]) // 2))


def fill(label, value):
    # Keyboard resize can move the next input between its lookup and the tap.
    for _ in range(4):
        tap(label)
        time.sleep(0.4)
        field = find(label, exact=True)
        if field is not None and field.get('focused') == 'true':
            break
    else:
        raise AssertionError('No se pudo enfocar el campo de ingreso.')
    adb('shell', 'input', 'keyevent', 'KEYCODE_MOVE_END')
    adb('shell', 'input', 'keyevent', '--longpress', 'KEYCODE_DEL')
    # Select all existing text before replacing, also on a reused login screen.
    adb('shell', 'input', 'keycombination', '113', '29')  # Ctrl+A
    adb('shell', 'input', 'text', value)


def login(username, password):
    wait('username')
    fill('username', username)
    adb('shell', 'input', 'keyevent', 'KEYCODE_BACK')
    fill('password', password)
    adb('shell', 'input', 'keyevent', 'KEYCODE_BACK')
    tap('Ingresar')


def restart():
    adb('shell', 'am', 'force-stop', 'host.exp.exponent')
    # Expo Go cold start needs its host activity before opening the project link.
    adb('shell', 'am', 'start', '-W', '-n', 'host.exp.exponent/.experience.HomeActivity')
    adb('shell', 'am', 'start', '-W', '-a', 'android.intent.action.VIEW', '-d', shlex.quote(URL), '-p', 'host.exp.exponent')


def record(name):
    passed.append(name)
    print('PASS:', name, flush=True)


def screenshot(name):
    (RESULTS / (name + '.png')).write_bytes(adb('exec-out', 'screencap', '-p', binary=True))


def direct_authorization(password):
    def request(path, token=None, data=None):
        headers = {'Content-Type': 'application/json'}
        if token:
            headers['Authorization'] = 'Bearer ' + token
        req = urllib.request.Request('http://127.0.0.1:3188/api/' + path,
                                     data=None if data is None else json.dumps(data).encode(), headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=20) as response:
                return response.status, json.loads(response.read() or b'{}')
        except urllib.error.HTTPError as error:
            return error.code, {}
    assert request('auth/session')[0] == 401
    status, data = request('auth/mobile/login', data={'username': 'mobile.admin', 'password': password})
    assert status == 200 and data['user']['channel'] == 'MOBILE'
    token = data['sessionToken']
    assert request('cashiers', token)[0] == 403
    assert request('cashiers', token, {'username': 'not.created', 'displayName': 'No crear', 'password': password})[0] == 403
    assert request('auth/logout', token, {})[0] == 204
    assert request('auth/session', token)[0] == 401


if __name__ == '__main__':
    server = ThreadingHTTPServer(('127.0.0.1', 3189), Proxy)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        password = fixture('prepare')['password']
        adb('reverse', 'tcp:8084', 'tcp:8084')
        restart()
        wait('username', timeout=120)
        screenshot('login')
        login('mobile.cajero', 'invalid-password')
        wait('Revisá las credenciales')
        record('Credenciales inválidas rechazadas sin mostrar identidad')
        login('mobile.cajero', password)
        wait('Sesión verificada')
        wait('Cajero de prueba')
        screenshot('session')
        record('Ingreso real de Cajero en Android 360×800 dp')
        restart()
        wait('Sesión verificada')
        record('SecureStore conserva la sesión entre reinicios y el servidor la verifica')
        mode = 'offline'
        tap('Verificar sesión')
        wait('No pudimos comprobar')
        assert find('Cajero de prueba') is None
        screenshot('offline')
        mode = 'online'
        tap('Verificar sesión')
        wait('Sesión verificada')
        record('Interrupción de transporte oculta identidad y permite verificar al recuperar conexión')
        fixture('expire')
        tap('Verificar sesión')
        wait('La sesión venció o fue revocada')
        record('Vencimiento real en PostgreSQL devuelve al ingreso')
        login('mobile.cajero', password)
        wait('Sesión verificada')
        fixture('deactivate')
        tap('Verificar sesión')
        wait('La sesión venció o fue revocada')
        fixture('activate')
        record('Desactivación invalida la sesión en el cliente nativo')
        login('mobile.admin', password)
        wait('Administrador de prueba')
        mode = 'offline'
        tap('Cerrar sesión')
        wait('Reintentar cierre')
        restart()
        wait('Reintentar cierre')
        assert find('Administrador de prueba') is None
        mode = 'online'
        tap('Reintentar cierre')
        wait('Sesión cerrada')
        record('Cierre desconectado persiste intención entre reinicios y revoca al reintentar')
        login('mobile.admin', password)
        wait('Sesión verificada')
        mode = 'lost-logout'
        tap('Cerrar sesión')
        wait('Reintentar cierre')
        mode = 'online'
        tap('Reintentar cierre')
        wait('Sesión cerrada')
        record('Respuesta de cierre perdida se reconcilia con la revocación real')
        login('mobile.cajero', password)
        wait('Sesión verificada')
        tap('Cerrar sesión')
        wait('Sesión cerrada')
        restart()
        wait('Ingresá con tu cuenta')
        record('Cierre confirmado elimina la credencial y no restaura sesión al reiniciar')
        direct_authorization(password)
        record('HTTP real: sin sesión 401; Administrador Mobile no consulta ni modifica Cajeros (403); token revocado 401')
        counts = fixture('inspect')
        assert counts['other_channels'] == 0
        report = {'passed': passed, 'sessions': counts, 'android': adb('shell', 'getprop', 'ro.build.version.release').strip(),
                  'size': adb('shell', 'wm', 'size').strip(), 'density': adb('shell', 'wm', 'density').strip(),
                  'expo_go': re.search(r'versionName=(\S+)', adb('shell', 'dumpsys', 'package', 'host.exp.exponent')).group(1)}
        (RESULTS / 'android.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
        print(f'{len(passed)} recorridos Android/HTTP aprobados.', flush=True)
    finally:
        (RESULTS / 'transport.json').write_text(json.dumps(transport, indent=2), encoding='utf-8')
        mode = 'online'
        fixture('activate')
        server.shutdown()
        server.server_close()
