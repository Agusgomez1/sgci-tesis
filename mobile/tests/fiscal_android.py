"""Read an annulled synthetic sale in the running fiscal fixture from both Android sessions."""
import os
import re
import sys
from pathlib import Path
from android import adb, login, tap, tree, wait

credentials_file, sale, port, *profile = sys.argv[1:]
assisted = profile == ["asistida"]
assert not profile or assisted
assert os.environ['ANDROID_SERIAL'].startswith('emulator-')
assert re.fullmatch(r'[0-9a-f-]{36}', sale)
credentials = dict(line.split() for line in Path(credentials_file).read_text().splitlines())
assert set(credentials) == {'fiscal.admin', 'fiscal.caja'}

def labels():
    root = tree()
    return [] if root is None else [n.get(k, '') for n in root.iter('node') for k in ('text', 'content-desc')]

def scroll(down):
    size = list(map(int, re.findall(r'(\d+)x(\d+)', adb('shell', 'wm', 'size'))[-1]))
    upper, lower = int(size[1]*0.25), int(size[1]*0.72)
    start, end = (lower, upper) if down else (upper, lower)
    adb('shell', 'input', 'swipe', str(size[0]//2), str(start), str(size[0]//2), str(end), '480')

def seek(label, down=True):
    for _ in range(56):
        current = labels()
        if any("No se pudo actualizar la consulta" in value or "No se pudo leer la página fiscal" in value for value in current):
            raise AssertionError(next(value for value in current if "No se pudo" in value))
        if any(label in value for value in current):
            return
        scroll(down)
    raise AssertionError('No se encontró el control histórico esperado: '+label)

device_port = 'tcp:3502' if assisted else ('tcp:3498' if port == '3498' else 'tcp:3497')
adb('reverse', device_port, 'tcp:'+str(int(port)))
try:
    if port == '3498' and any('Reintentar conexión con la demo' in value for value in labels()):
        tap('Reintentar conexión con la demo')
    for username in ('fiscal.admin', 'fiscal.caja'):
        login(username, credentials[username])
        wait('Sesión verificada')
        if port == '3498':
            wait('DEMOSTRACIÓN')
        seek('Consultar ventas')
        tap('Consultar ventas')
        seek('Ver venta '+sale)
        tap('Ver venta '+sale)
        wait('Detalle de venta')
        seek('ANULADA')
        if assisted:
            seek('Ensayo sintético sin validez fiscal')
            seek('Base 300.00 · IVA 63.00 · Total ARS 363.00')
            seek('Stock restituido')
        else:
            seek('Simulación sin validez fiscal')
        seek('FACTURA B')
        seek('NC B')
        if assisted:
            seek('Factura original')
            evidence = os.environ.get('SGCI_FISCAL_ANDROID_CAPTURAS')
            if evidence:
                Path(evidence, username + '-fiscal.png').write_bytes(adb('exec-out', 'screencap', '-p', binary=True))
        else:
            seek('Stock restituido')
        seek('Volver a mi cuenta', down=False)
        tap('Volver a mi cuenta')
        seek('Cerrar sesión')
        tap('Cerrar sesión')
        wait('username')
        print('Android · '+username+' · factura, NC, venta anulada, restitución y salida verificadas', flush=True)
finally:
    adb('reverse', '--remove', device_port)
