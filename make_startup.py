"""Vultr '시작 스크립트'용 한 파일(startup_vultr.sh)을 만든다(2026-12-22).
공개 저장소 없이도 서버를 켤 수 있게 server 폴더를 압축해 스크립트 안에 넣는다.
쓰는 법: python3 server/make_startup.py  → server/startup_vultr.sh 내용을 Vultr에 붙여 넣는다.
"""
import base64, io, tarfile, pathlib
root = pathlib.Path(__file__).parent
buf = io.BytesIO()
with tarfile.open(fileobj=buf, mode="w:gz") as t:
    for name in ["docker-compose.yml", "Caddyfile", "config.json", "nakama/modules/index.js"]:
        t.add(root / name, arcname=name)
b64 = base64.b64encode(buf.getvalue()).decode()
lines = [b64[i:i + 100] for i in range(0, len(b64), 100)]
script = f"""#!/bin/bash
# 무한의 발판 서버 첫 설치(Vultr 시작 스크립트, server/make_startup.py가 만듦). 서버가 처음 켜질 때 root로 한 번 돈다.
set -euo pipefail
exec > >(tee -a /var/log/tiles-setup.log) 2>&1
echo "=== 설치 시작 $(date) ==="
DIR=/opt/infinite-tiles
mkdir -p "$DIR"
base64 -d > /tmp/tiles-server.tgz <<'B64'
{chr(10).join(lines)}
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
	IP=$(curl -fsS https://api.ipify.org || hostname -I | awk '{{print $1}}')
	SITE="$(echo "$IP" | tr . -).sslip.io"
	cat > .env <<ENV
SITE=$SITE
POSTGRES_PASSWORD=$(openssl rand -hex 24)
CONSOLE_PASSWORD=$(openssl rand -hex 12)
SERVER_KEY=$(grep -o '"server_key": *"[^"]*"' config.json | sed 's/.*"\\([^"]*\\)"$/\\1/')
ENV
	chmod 600 .env
fi
docker compose up -d < /dev/null
echo "설치 끝: https://$(grep ^SITE= .env | cut -d= -f2)/healthcheck"
"""
(root / "startup_vultr.sh").write_text(script, encoding="utf-8")
print(len(script), "bytes")
