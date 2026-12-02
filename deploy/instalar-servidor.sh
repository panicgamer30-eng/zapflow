#!/usr/bin/env bash
# Prepara um servidor Ubuntu 24.04 novo (rodar como root, uma única vez).
# Uso: ACME_EMAIL=seu-email@dominio ./instalar-servidor.sh
set -euo pipefail
cd "$(dirname "$0")"

apt-get update
apt-get install -y docker.io docker-compose-v2 git ufw openssl cron
systemctl enable --now docker

# Firewall: só SSH e web
ufw allow OpenSSH
ufw allow 80/tcp
ufw allow 443/tcp
ufw allow 443/udp
ufw --force enable

# Atualizações de segurança automáticas do sistema
apt-get install -y unattended-upgrades
dpkg-reconfigure -f noninteractive unattended-upgrades

# E-mail usado pelo Let's Encrypt para avisos de certificado
if [ -n "${ACME_EMAIL:-}" ]; then
  grep -q '^ACME_EMAIL=' /etc/environment || echo "ACME_EMAIL=${ACME_EMAIL}" >> /etc/environment
fi

# Backup diário às 03:17
DIR="$(pwd)"
( crontab -l 2>/dev/null | grep -v 'closrflow-backup' ; echo "17 3 * * * cd $DIR && ./backup.sh >> $DIR/backup.log 2>&1 # closrflow-backup" ) | crontab -

docker build -t closrflow:latest ..
echo "Servidor pronto. Cadastre a primeira clínica com ./nova-clinica.sh"
