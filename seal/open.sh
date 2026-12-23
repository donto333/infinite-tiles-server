#!/bin/sh
# 봉인 풀기(2026-12-23): 서버만 가진 열쇠(sealkey 볼륨)로 저장소의 봉인 파일(/sealed/<이름>.enc·.key)을 풀어 /opened에 둔다.
# 열쇠는 처음 켤 때 서버 안에서 만들어지고 밖으로 나가지 않는다. 공개 열쇠만 /pub/seal.pub로 내놓는다.
# 풀지 못한 파일은 건너뛴다(서버는 그 기능만 꺼진 채 켜진다).
set -eu
umask 077
if [ ! -s /sealkey/private.pem ]; then
	openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:3072 -out /sealkey/.new 2>/dev/null
	mv /sealkey/.new /sealkey/private.pem
fi
openssl pkey -in /sealkey/private.pem -pubout -out /pub/seal.pub
chmod 644 /pub/seal.pub; chmod 755 /pub
rm -rf /opened/* /opened/.tmp 2>/dev/null || true
for box in /sealed/*.enc; do
	[ -f "$box" ] || continue
	name=$(basename "$box" .enc)
	if openssl pkeyutl -decrypt -inkey /sealkey/private.pem -in "/sealed/$name.key" -out /tmp/key -pkeyopt rsa_padding_mode:oaep -pkeyopt rsa_oaep_md:sha256 2>/dev/null &&
		openssl enc -d -aes-256-cbc -pbkdf2 -in "$box" -out /opened/.tmp -pass file:/tmp/key 2>/dev/null; then
		mv /opened/.tmp "/opened/$name"; echo "봉인 풂: $name"
	else
		rm -f /opened/.tmp; echo "봉인을 풀지 못함(다시 봉인해야 함): $name"
	fi
	rm -f /tmp/key
done
# 콘솔(65534)과 게임 서버(root)가 읽는다. 볼륨은 컨테이너 안에서만 보인다.
chown -R 65534:65534 /opened; chmod 755 /opened
