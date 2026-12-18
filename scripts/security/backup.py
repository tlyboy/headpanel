"""Run as root with the panel stopped. Backups use a separate recovery key."""
import os
from pathlib import Path
import sys
import tempfile
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

base = Path('/var/backups/headpanel')
secret = Path('/etc/headpanel/backup.key')


def store(source, dest, cipher):
    if source.is_symlink() or not source.is_file():
        raise ValueError('not a regular file')
    data = source.read_bytes()
    nonce = os.urandom(12)
    name = source.name.encode()
    with dest.open('xb') as out:
        out.write(nonce + cipher.encrypt(nonce, data, name))
    raw = dest.read_bytes()
    if cipher.decrypt(raw[:12], raw[12:], name) != data:
        raise ValueError('backup verification failed')


if __name__ == '__main__':
    os.umask(0o077)
    if not secret.exists():
        if next(base.glob('**/*.hpenc'), None):
            raise RuntimeError('restore backup.key before making more backups')
        with secret.open('xb') as f:
            f.write(os.urandom(32))
    cipher = AESGCM(secret.read_bytes())
    if len(sys.argv) == 3 and sys.argv[1] == 'restore':
        src = Path(sys.argv[2])
        raw = src.read_bytes()
        plain = cipher.decrypt(raw[:12], raw[12:], src.stem.encode())
        with Path(src.stem).open('xb') as out:
            out.write(plain)
    elif len(sys.argv) == 3 and sys.argv[1] == 'protect':
        src = Path(sys.argv[2])
        store(src, src.with_name(src.name + '.hpenc'), cipher)
        src.unlink()
    elif len(sys.argv) == 1:
        import subprocess
        if subprocess.run(['systemctl','is-active','--quiet','headpanel']).returncode != 3:
            raise RuntimeError('stop headpanel before copying SQLite')
        dest = Path(tempfile.mkdtemp(dir=base,prefix='encrypted.'))
        for name in ('headpanel.env','policy-baseline.json','vault.key'):
            src = Path('/etc/headpanel') / name
            store(src,dest/(name+'.hpenc'),cipher)
        for suffix in ('','-wal','-shm'):
            src = Path('/var/lib/headpanel/headpanel.db'+suffix)
            if not suffix or src.exists():
                store(src,dest/(src.name+'.hpenc'),cipher)
        print(dest)
    else:
        raise SystemExit('usage: backup.py [restore FILE.hpenc | protect FILE]')
