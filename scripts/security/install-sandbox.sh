#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
app=$(systemctl show headpanel -p WorkingDirectory --value)
[[ "$app" =~ ^/[a-zA-Z0-9_./-]+$ ]]
[[ $1 =~ ^[0-9.]+$ && $2 =~ ^[0-9]+$ ]]
systemctl is-active --quiet headpanel-ingress.service
systemctl is-active --quiet headpanel-host.socket
test -f /etc/headpanel/vault.key
install -d /etc/systemd/system/headpanel.service.d
{
  cat panel.conf
  echo "BindReadOnlyPaths=$app"
  echo "InaccessiblePaths=-$app/.git"
  echo "ExecStartPre=/usr/local/libexec/headpanel-node $app/scripts/security/migrate.mjs"
  echo "ExecStart="
  echo "ExecStart=/usr/local/libexec/headpanel-node $app/node_modules/next/dist/bin/next start -H $1 -p $2"
} >/etc/systemd/system/headpanel.service.d/security.conf
systemctl daemon-reload
