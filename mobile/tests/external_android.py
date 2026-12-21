"""T88 native reads using a self-contained APK, synthetic DB and an explicitly selected isolated emulator.

No Metro, payment provider or browser involved. Set SGCI_TEST_NATIVE_PACKAGE and ANDROID_SERIAL.
Inherited PG* / SGCI_E2E_DB_* must target a disposable test database; never a demo installation.
"""
import json
import os
import re
import subprocess
import sys
import time
sys.dont_write_bytecode = True
import android as a


def fixture(action):
    result = subprocess.run(['node', 'tests/external-database.mjs', action], cwd=a.ROOT,
                            capture_output=True, timeout=40, encoding='utf8')
    assert result.returncode == 0, 'Falló el fixture aislado.'
    return json.loads(result.stdout) if action == 'prepare' else result.stdout


def seek(label, up=False, button=False):
    for _ in range(24):
        element = a.find(label, exact=button, button=button)
        if element is not None:
            return element
        a.adb('shell', 'input', 'swipe', '360', '600' if up else '1100', '360', '1100' if up else '600', '450')
    raise AssertionError('No apareció un control esperado de consulta.')


def tap(label, up=False):
    element = seek(label, up, True)
    x1, y1, x2, y2 = map(int, re.findall(r'\d+', element.get('bounds', '')))
    a.adb('shell', 'input', 'tap', str((x1+x2)//2), str((y1+y2)//2))
    time.sleep(0.5)


if __name__ == '__main__':
    assert os.environ.get('SGCI_TEST_ALLOW_RESET') == 'yes'
    assert os.environ.get('ANDROID_SERIAL', '').startswith('emulator-')
    package = os.environ['SGCI_TEST_NATIVE_PACKAGE']
    assert re.fullmatch(r'[a-z][a-z0-9_.]+', package)
    data = fixture('prepare')
    before = fixture('snapshot')
    a.adb('shell', 'am', 'force-stop', package)
    a.adb('shell', 'monkey', '-p', package, '-c', 'android.intent.category.LAUNCHER', '1')
    for username in ['mobile.admin', 'mobile.cajero']:
        a.login(username, data['password'])
        a.wait('Consultar ventas')
        a.tap('Consultar ventas')
        a.wait('Consultado a las')
        for name, label in [('qr', 'Mercado Pago · QR'), ('debit', 'Mercado Pago · Point · Débito'),
                            ('credit', 'Mercado Pago · Point · Crédito'), ('pending', 'Preparado, sin envío'),
                            ('incident', 'Requiere revisión administrativa')]:
            # Start each search at the list header to include all five synthetic sales.
            seek('Volver a mi cuenta', up=True, button=True)
            tap('Ver venta ' + data['ids'][name])
            a.wait('Detalle de venta')
            seek(label)
            seek('Última comprobación con el proveedor')
            # No commercial command is rendered in the visible payment section.
            for forbidden in ['Confirmar recepción del efectivo', 'Iniciar cobro en efectivo', 'Registrar devolución']:
                assert a.find(forbidden, exact=True, button=True) is None
            tap('Volver al listado', up=True)
            a.wait('Volver a mi cuenta')
        tap('Volver a mi cuenta', up=True)
        a.tap('Cerrar sesión')
        a.wait('username')
        a.record(username + ': QR, Point débito/crédito, incertidumbre e incidencia; solo consulta')
    assert fixture('snapshot') == before, 'La consulta modificó evidencia o datos comerciales.'
    a.record('Historia, pagos, evidencia, ocupación y stock intactos tras ambos roles')
    (a.RESULTS / 'external-android.json').write_text(json.dumps({'passed': a.passed, 'provider': 'synthetic-only'}, ensure_ascii=False), encoding='utf8')
    print('Android T88 conforme; los dobles no acreditan Mercado Pago.', flush=True)
