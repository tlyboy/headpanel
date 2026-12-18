#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
if ! id headpanel >/dev/null 2>&1; then
  useradd --system --user-group --home-dir /var/lib/headpanel --shell /usr/sbin/nologin headpanel
fi
install -D -m 0644 host.py /usr/local/libexec/headpanel-host.py
install -m 0644 headpanel-host.socket headpanel-host@.service /etc/systemd/system/
echo 'd /run/headpanel-prefix 0700 root root -' >/etc/tmpfiles.d/headpanel-prefix.conf
systemd-tmpfiles --create /etc/tmpfiles.d/headpanel-prefix.conf
systemctl daemon-reload
systemctl enable --now headpanel-host.socket
client=(runuser -u headpanel -- /usr/bin/python3 -I /usr/local/libexec/headpanel-host.py)
"${client[@]}" nodes | python3 -c 'import json,sys; print("node metadata",len(json.load(sys.stdin)))'
"${client[@]}" prefixes | python3 -c 'import json,sys; assert "v4:" in json.load(sys.stdin)'
