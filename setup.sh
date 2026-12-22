#!/bin/bash
# 무한의 발판 서버 첫 설치(주사위 영웅전 setup.sh를 옮김). Vultr '시작 스크립트'로 서버가 처음 켜질 때 root로 한 번 돈다.
# 하는 일: Docker 설치 → 저장소 받기 → .env(비밀번호·주소) 만들기 → 서버 켜기 → 5분마다 저장소를 받아 바뀌면 다시 켜기.
set -euo pipefail

# 'curl ... | bash'로 돌면 스크립트 자체가 표준 입력이라, 중간 명령(apt·docker 설치)이 입력을 읽어 버리면
# 나머지 줄이 사라진다. 그래서 먼저 파일로 받아 그 파일로 다시 시작한다.
SELF=/root/tiles-setup.sh
if [ "${TILES_SETUP_FILE:-}" != "1" ]; then
	curl -fsSL https://raw.githubusercontent.com/donto333/infinite-tiles-server/main/setup.sh -o "$SELF"
	TILES_SETUP_FILE=1 exec bash "$SELF" < /dev/null
fi

exec > >(tee -a /var/log/tiles-setup.log) 2>&1
echo "=== 설치 시작 $(date) ==="

REPO=https://github.com/donto333/infinite-tiles-server.git
DIR=/opt/infinite-tiles

export DEBIAN_FRONTEND=noninteractive
apt-get update
apt-get install -y git curl ufw

# 방화벽: SSH·http·https만 연다.
ufw allow 22/tcp
ufw allow 80/tcp
ufw allow 443/tcp
ufw --force enable

# Docker
if ! command -v docker >/dev/null; then
	curl -fsSL https://get.docker.com | sh
fi
systemctl enable --now docker

# 서버 설정 저장소(공개, 비밀값 없음)를 받는다. 게임 저장소(infinite-tiles)는 비공개라 서버 폴더만 따로 둔다.
if [ ! -d "$DIR/.git" ]; then
	git clone --depth 1 "$REPO" "$DIR"
fi

cd "$DIR"
mkdir -p nakama/modules

# .env: 처음 한 번만 만든다. 주소는 이 서버의 IP로 만든 무료 주소(sslip.io).
if [ ! -f .env ]; then
	IP=$(curl -fsS https://api.ipify.org || hostname -I | awk '{print $1}')
	SITE="$(echo "$IP" | tr . -).sslip.io"
	cat > .env <<EOF
SITE=$SITE
POSTGRES_PASSWORD=$(openssl rand -hex 24)
CONSOLE_PASSWORD=$(openssl rand -hex 12)
SERVER_KEY=$(grep -o '"server_key": *"[^"]*"' config.json | sed 's/.*"\([^"]*\)"$/\1/')
EOF
	chmod 600 .env
fi

docker compose up -d --build

# 자동 업데이트: 5분마다 저장소를 받아 server 폴더가 바뀌었으면 다시 켠다.
cat > /usr/local/bin/tiles-update <<'EOF'
#!/bin/bash
set -e
cd /opt/infinite-tiles
STAMP=/var/lib/tiles-update-revision
if [ ! -s "$STAMP" ]; then
	git rev-parse HEAD > "$STAMP"
fi
OLD=$(cat "$STAMP")
# 깊이 1인 커밋끼리는 병합할 공통 조상이 없다. 새 main을 작업 트리에 체크아웃한다.
git fetch --quiet --depth 1 origin main
NEW=$(git rev-parse FETCH_HEAD)
if [ "$(git rev-parse HEAD)" != "$NEW" ]; then
	git checkout --quiet --detach "$NEW"
fi
if [ "$OLD" != "$NEW" ] && ! git diff --quiet "$OLD" "$NEW"; then
	(
		docker compose pull --quiet --ignore-buildable
		docker compose up -d --build --remove-orphans
		# git checkout으로 바뀐 단일 파일은 기존 바인드 마운트에 남을 수 있다.
		if ! git diff --quiet "$OLD" "$NEW" -- Caddyfile; then
			docker compose up -d --no-deps --force-recreate caddy
		fi
	)
	echo "$(date) 업데이트 $NEW" >> /var/log/tiles-update.log
fi
# 배포가 실패하면 성공한 커밋을 유지해 다음 실행에서 다시 배포한다.
printf '%s\n' "$NEW" > "$STAMP"
EOF
chmod +x /usr/local/bin/tiles-update
cat > /etc/systemd/system/tiles-update.service <<'EOF'
[Unit]
Description=무한의 발판 서버 업데이트
[Service]
Type=oneshot
ExecStart=/usr/local/bin/tiles-update
EOF
cat > /etc/systemd/system/tiles-update.timer <<'EOF'
[Unit]
Description=무한의 발판 서버 업데이트 5분마다
[Timer]
OnBootSec=2min
OnUnitActiveSec=5min
[Install]
WantedBy=timers.target
EOF
systemctl daemon-reload
systemctl enable --now tiles-update.timer

echo "설치 끝: https://$(grep ^SITE= .env | cut -d= -f2)/healthcheck"
