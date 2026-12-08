#!/bin/bash
# Instala/atualiza o Amigo Secreto numa VM Ubuntu 24.04 (rodar como root, a partir da pasta do projeto copiada para /tmp/amigo-secreto).
set -euo pipefail
NODE_VER=v24.22.0  # mesma versão testada no Mac
SRC=/tmp/amigo-secreto

# Node (binário oficial, conferido pelo SHASUMS256)
if [ "$(/opt/node/bin/node -v 2>/dev/null)" != "$NODE_VER" ]; then
  cd /tmp
  curl -fsSLO "https://nodejs.org/dist/$NODE_VER/node-$NODE_VER-linux-x64.tar.xz"
  curl -fsSL "https://nodejs.org/dist/$NODE_VER/SHASUMS256.txt" | grep " node-$NODE_VER-linux-x64.tar.xz\$" | sha256sum -c -
  rm -rf /opt/node && mkdir -p /opt/node
  tar -xJf "node-$NODE_VER-linux-x64.tar.xz" -C /opt/node --strip-components=1
  rm "node-$NODE_VER-linux-x64.tar.xz"
fi

# Pacotes
command -v sqlite3 >/dev/null || { apt-get update -qq; DEBIAN_FRONTEND=noninteractive apt-get install -y -qq sqlite3 qemu-guest-agent >/dev/null; systemctl enable --now qemu-guest-agent || true; }

# Usuário e código
id amigo >/dev/null 2>&1 || useradd --system --home /nonexistent --shell /usr/sbin/nologin amigo
mkdir -p /opt/amigo-secreto
rm -rf /opt/amigo-secreto/server /opt/amigo-secreto/public
cp -r "$SRC/server" "$SRC/public" /opt/amigo-secreto/
chown -R root:root /opt/amigo-secreto && chmod -R go-w /opt/amigo-secreto

# Serviço + backup
install -m 644 "$SRC/deploy/amigo-secreto.service" /etc/systemd/system/amigo-secreto.service
install -m 755 "$SRC/deploy/backup.sh" /usr/local/sbin/amigo-backup
echo '30 4 * * * root /usr/local/sbin/amigo-backup' > /etc/cron.d/amigo-backup
systemctl daemon-reload
systemctl enable amigo-secreto >/dev/null 2>&1
systemctl restart amigo-secreto
sleep 1
curl -fsS http://127.0.0.1:8080/saude && echo " ← amigo-secreto ok"
