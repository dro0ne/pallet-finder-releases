# Build with: python -m PyInstaller --noconfirm PalletFinder.spec
from pathlib import Path

root = Path(SPECPATH)
a = Analysis(
    [str(root / 'launcher.py')],
    pathex=[str(root)],
    binaries=[],
    datas=[(str(root / 'Поиск палет.html'), '.'), (str(root / 'app.ico'), '.')] + [
        (str(root / 'worker_web' / name), 'worker_web') for name in ('index.html','check.js','check.css')
    ],
    hiddenimports=[],
    hookspath=[],
    runtime_hooks=[],
    excludes=['tkinter', 'numpy', 'pandas', 'PIL', 'openpyxl', 'pytest'],
    noarchive=False,
)
pyz = PYZ(a.pure)
exe = EXE(
    pyz,
    a.scripts,
    a.binaries,
    a.datas,
    [],
    name='PalletFinder',
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=False,
    disable_windowed_traceback=False,
    icon=str(root / 'app.ico'),
    version=str(root / 'windows-version.txt'),
    uac_admin=False,
    uac_uiaccess=False,
)
