# 무한의 발판 서버

Nakama 3.22 + PostgreSQL 16 + Caddy(https). 주사위 영웅전 서버와 같은 방식이고 서버는 따로 쓴다.

- 이 폴더는 게임 저장소(비공개 donto333/infinite-tiles)의 `server/`이고, 서버가 받아 가도록 공개 저장소 donto333/infinite-tiles-server에 그대로 올린다. 비밀값(비밀번호)은 넣지 않는다.
- 처음 설치: Vultr 서울에 Ubuntu 24.04 서버를 만들 때 '시작 스크립트'에 아래 한 줄을 넣는다.
  `curl -fsSL https://raw.githubusercontent.com/donto333/infinite-tiles-server/main/setup.sh | bash`
  setup.sh가 Docker 설치 → 저장소 받기 → .env(비밀번호·주소) 만들기 → 서버 켜기 → 5분마다 저장소를 받아 바뀌면 다시 켜기를 한다.
- 주소는 IP로 만든 무료 주소 `https://<IP를 -로 이은 것>.sslip.io`, `/healthcheck`가 `{}`면 정상. 서버를 만든 뒤 `config.json`의 host·ip를 채운다.
- 모듈(`nakama/modules/index.js`)을 바꾸면 docker-compose.yml의 MODULES_VERSION을 올린다.
