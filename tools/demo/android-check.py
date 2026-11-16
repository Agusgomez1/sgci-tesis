"""Real isolated demo APK checks via adb; no Expo Go, proxy, or TLS bypass."""
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time
import xml.etree.ElementTree as ET

adb_bin = str(Path(os.environ['ANDROID_HOME']) / 'platform-tools/adb.exe')
serial = os.environ['ANDROID_SERIAL']
package = 'ar.edu.davinci.sgci.demo'
config = Path(sys.argv[1])
mode = sys.argv[2]
assert mode in ('normal', 'reject')
assert os.environ.get('SGCI_DEMO_TEST_ALLOW_RESET') == 'yes'
credentials = dict(line.split('=', 1) for line in (config / 'administrator.env').read_text().splitlines() if '=' in line)


def adb(*args, input_text=None):
    result = subprocess.run([adb_bin, '-s', serial, *args], input=input_text,
                            capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=45)
    if result.returncode:
        raise AssertionError('Falló ADB; se omiten argumentos sensibles.')
    return result.stdout


def tree():
    value = adb('exec-out', 'uiautomator', 'dump', '/dev/tty')
    begin, end = value.find('<?xml'), value.rfind('</hierarchy>')
    return ET.fromstring(value[begin:end + 12]) if begin >= 0 and end >= 0 else ET.Element('empty')


def find(label):
    for node in tree().iter('node'):
        if any(label in node.get(key, '') for key in ('text', 'content-desc', 'resource-id')):
            return node
    return None


def wait(label, timeout=45):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        node = find(label)
        if node is not None:
            return node
        time.sleep(1)
    raise AssertionError(f'No apareció el estado esperado: {label}')


def tap(label):
    node = wait(label)
    x1, y1, x2, y2 = map(int, re.findall(r'\d+', node.get('bounds')))
    adb('shell', 'input', 'tap', str((x1 + x2) // 2), str((y1 + y2) // 2))


def fill(label, value):
    assert re.fullmatch(r'[a-zA-Z0-9.]+', value)
    tap(label)
    adb('shell', 'input', 'keycombination', '113', '29')
    adb('shell', input_text=f'input text {value}\n')
    adb('shell', 'input', 'keyevent', 'KEYCODE_BACK')


adb('shell', 'pm', 'clear', package)  # Only this disposable demo package.
adb('shell', 'am', 'start', '-n', f'{package}/.MainActivity')
wait('Iniciar sesión')
fill('username', credentials['SGCI_ADMIN_USERNAME'])
fill('password', credentials['SGCI_ADMIN_PASSWORD'])
tap('Ingresar')
if mode == 'reject':
    wait('No pudimos confirmar el ingreso')
    assert find('Sesión verificada') is None
    print('Android: certificado inválido rechazado; sin sesión autenticada.')
else:
    wait('Sesión verificada')
    tap('Consultar productos')
    evidence = json.loads((config / 'browser-evidence.json').read_text())
    wait(evidence['code'])
    print('Android: ingreso HTTPS y producto creado desde Web visibles en el mismo backend.')
