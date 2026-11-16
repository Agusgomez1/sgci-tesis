"""Scan actual demo outputs for the private values used in this installation."""
from pathlib import Path
import sys
import zipfile

config, pki, web, apk = map(Path, sys.argv[1:])
secrets = []
for source in config.glob('*.env'):
    for line in source.read_text().splitlines():
        if '=' in line:
            name, value = line.split('=', 1)
            if 'PASSWORD' in name and value:
                secrets.append(value.encode())
for source in pki.glob('*.key'):
    text = source.read_bytes()
    secrets.append(text)
    # Also catch a private key embedded as continuous base64 or DER.
    import base64
    content = b''.join(line for line in text.splitlines() if not line.startswith(b'---'))
    secrets.extend([content, base64.b64decode(content)])
assert secrets
count = 0


def check(data):
    global count
    if any(secret in data for secret in secrets):
        raise AssertionError('Se detectó material privado en un artefacto; no se imprime su contenido.')
    count += 1


for source in web.rglob('*'):
    if source.is_file():
        check(source.read_bytes())
with zipfile.ZipFile(apk) as archive:
    names = archive.namelist()
    public_ca = (pki / 'ca.crt').read_bytes()
    found_ca = 0
    for name in names:
        assert not Path(name).name.startswith('.env')
        data = archive.read(name)
        found_ca += data == public_ca  # Release packaging can shorten resource names.
        check(data)
    assert found_ca == 1
print(f'{count} entradas Web/APK revisadas; CA pública correcta y ningún secreto de esta instalación encontrado.')
