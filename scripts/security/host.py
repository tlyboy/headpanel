import fcntl
import ipaddress
import json
import os
from pathlib import Path
import re
import socket
import sqlite3
import subprocess
import sys
import tempfile
import time

CONFIG = Path('/etc/headscale/config.yaml')
SOCKET = '/run/headpanel-host.sock'


def configtest(path):
    subprocess.run(['/usr/bin/headscale', 'configtest', '-c', path],
                   check=True, stdout=subprocess.DEVNULL, timeout=15)


def dispatch(command):
    if command == 'nodes':
        with sqlite3.connect('file:/var/lib/headscale/db.sqlite?mode=ro', uri=True) as db:
            db.row_factory = sqlite3.Row
            return [dict(r) for r in db.execute('SELECT id,endpoints,host_info FROM nodes')]

    with open('/run/headpanel-prefix/write.lock','a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        original = CONFIG.read_text()
        block = re.search(r'^prefixes:\n(?:[ \t]+.*\n?)+', original, re.M)
        if not block:
            raise ValueError()
        if command == 'prefixes':
            fields = re.findall(r'^[ \t]+(?:v4|v6|allocation):[^#\n]*', block[0], re.M)
            return 'prefixes:\n' + '\n'.join(fields) + '\n'
        network = ipaddress.IPv4Network(command)
        if str(network) != command or not network.subnet_of(ipaddress.IPv4Network('100.64.0.0/10')):
            raise ValueError()
        match = re.search(r'^[ \t]+v4:[ \t]*([^#\s]+)', block[0], re.M)
        if not match or match[1] == command:
            raise ValueError()
        updated = original[:block.start()+match.start(1)] + command + original[block.start()+match.end(1):]
        with tempfile.TemporaryDirectory(dir=CONFIG.parent) as folder:
            candidate = Path(folder) / 'config.yaml'
            candidate.write_text(updated)
            configtest(candidate)
            backup = CONFIG.with_name('config.yaml.bak-prefix-' + str(time.time_ns()))
            with backup.open('x') as output:
                output.write(original)
            stat = CONFIG.stat()
            os.chown(candidate, stat.st_uid, stat.st_gid)
            candidate.chmod(stat.st_mode & 0o777)
            os.replace(candidate, CONFIG)
            try:
                subprocess.run(['/usr/bin/systemctl','restart','headscale'],check=True,timeout=30,stdout=subprocess.DEVNULL)
            except Exception:
                os.chown(backup, stat.st_uid, stat.st_gid)
                backup.chmod(stat.st_mode & 0o777)
                os.replace(backup, CONFIG)
                subprocess.run(['/usr/bin/systemctl','restart','headscale'],timeout=30,stdout=subprocess.DEVNULL)
                raise
            return str(backup)


if __name__ == '__main__':
    if len(sys.argv) == 1:
        print(json.dumps(dispatch(sys.stdin.readline(80).strip())))
    else:
        with socket.socket(socket.AF_UNIX) as client:
            client.settimeout(85)
            client.connect(SOCKET)
            client.sendall(sys.argv[1].encode() + b'\n')
            client.shutdown(socket.SHUT_WR)
            print(client.makefile().read())
