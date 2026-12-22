#!/bin/bash
# 무한의 발판 서버 첫 설치(Vultr 시작 스크립트, server/make_startup.py가 만듦). 서버가 처음 켜질 때 root로 한 번 돈다.
set -euo pipefail
exec > >(tee -a /var/log/tiles-setup.log) 2>&1
echo "=== 설치 시작 $(date) ==="
DIR=/opt/infinite-tiles
mkdir -p "$DIR"
base64 -d > /tmp/tiles-server.tgz <<'B64'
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
B64
tar -xzf /tmp/tiles-server.tgz -C "$DIR"
export DEBIAN_FRONTEND=noninteractive
apt-get update < /dev/null
apt-get install -y curl ufw < /dev/null
ufw allow 22/tcp; ufw allow 80/tcp; ufw allow 443/tcp; ufw --force enable
if ! command -v docker >/dev/null; then curl -fsSL https://get.docker.com | sh < /dev/null; fi
systemctl enable --now docker
cd "$DIR"
if [ ! -f .env ]; then
	IP=$(curl -fsS https://api.ipify.org || hostname -I | awk '{print $1}')
	SITE="$(echo "$IP" | tr . -).sslip.io"
	cat > .env <<ENV
SITE=$SITE
POSTGRES_PASSWORD=$(openssl rand -hex 24)
CONSOLE_PASSWORD=$(openssl rand -hex 12)
SERVER_KEY=$(grep -o '"server_key": *"[^"]*"' config.json | sed 's/.*"\([^"]*\)"$/\1/')
ENV
	chmod 600 .env
fi
docker compose up -d < /dev/null
echo "설치 끝: https://$(grep ^SITE= .env | cut -d= -f2)/healthcheck"
