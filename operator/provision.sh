#!/bin/sh
# Nakama가 표를 다 만든 뒤 운영 표와 제한된 콘솔 계정을 준비한다.
set -eu
umask 077
file=/operator-secrets/db-password
[ -s "$file" ] || { od -An -N24 -tx1 /dev/urandom | tr -d ' \n' > "$file.new"; mv "$file.new" "$file"; }
q() { psql -X -h postgres -U nakama -d nakama -v ON_ERROR_STOP=1 "$@"; }
n=0
until [ "$(q -Atqc "SELECT to_regclass('public.leaderboard_record') IS NOT NULL AND to_regclass('public.purchase') IS NOT NULL AND to_regclass('public.storage') IS NOT NULL" 2>/dev/null)" = t ]; do
	n=$((n + 1)); [ "$n" -lt 90 ] || { echo "Nakama 표를 기다리다 멈춤" >&2; exit 1; }
	sleep 2
done
q -q -v "operator_password=$(cat "$file")" -f /provision/schema.sql
chown 65534:65534 "$file"
echo "운영 표 준비 끝"
