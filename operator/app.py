"""무한의 발판 운영 콘솔(2026-12-23, 주사위 영웅전 콘솔에서 필요한 부분만 옮김).
플레이어 찾기·이상 계정·신고·제재·랭킹 지우기·이름 가리기·서버 상태, 그리고 텔레그램 알림.
비밀번호는 봉인 파일 operator-password(20자 이상), 알림은 telegram.json({"token","chat"})에서 읽는다."""
import base64, hmac, json, os, threading, time
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit
from urllib.request import Request, urlopen
from uuid import UUID

GAME = "무한의 발판"
OPENED = Path("/opened")
PAGE = 25
METRIC_SECONDS = 300
ALERTS = {"cpu": (85, 3, "CPU 사용량", "%"), "memory": (90, 2, "메모리 사용량", "%"),
          "disk": (85, 1, "디스크 사용량", "%"), "sessions": (300, 2, "동시 접속", "명")}
URGENT = ("save_rejected", "run_mismatch")


def opened(name):
    try:
        return (OPENED / name).read_text(encoding="utf-8").strip()
    except OSError:
        return ""


def database(write=False):
    import psycopg
    from psycopg.rows import dict_row
    return psycopg.connect(host="postgres", dbname="nakama", user="tile_operator",
                           password=Path("/operator-secrets/db-password").read_text().strip(), connect_timeout=4,
                           options=f"-c default_transaction_read_only={'off' if write else 'on'} -c statement_timeout=5000",
                           row_factory=dict_row)


# ───── 읽기 ─────
def players(q, page):
    where = " WHERE %(q)s = '' OR strpos(lower(id || ' ' || COALESCE(nickname, '')), lower(%(q)s)) > 0"
    args = {"q": q, "off": (page - 1) * PAGE, "n": PAGE}
    with database() as db:
        total = db.execute("SELECT count(*) AS n FROM tile_players" + where, args).fetchone()["n"]
        rows = db.execute("SELECT * FROM tile_players" + where + " ORDER BY saved_at DESC NULLS LAST, id LIMIT %(n)s OFFSET %(off)s", args).fetchall()
    return {"rows": rows, "total": total}


def player(user):
    with database() as db:
        one = db.execute("SELECT * FROM tile_players WHERE id = %s", (user,)).fetchone()
        if not one:
            return None
        return {"player": one,
                "flags": db.execute("SELECT id, kind, detail, created_at, reviewed FROM tile_flags WHERE user_id = %s ORDER BY id DESC LIMIT 20", (user,)).fetchall(),
                "reports": db.execute("SELECT kind, name, count(*) AS n, max(created_at) AS at FROM tile_reports WHERE target = %s GROUP BY 1, 2 ORDER BY at DESC LIMIT 20", (user,)).fetchall(),
                "sanctions": db.execute("SELECT * FROM tile_sanctions WHERE user_id = %s ORDER BY id DESC LIMIT 20", (user,)).fetchall(),
                "grants": db.execute("SELECT product, value, created_at FROM tile_grants WHERE user_id = %s ORDER BY created_at DESC LIMIT 30", (user,)).fetchall()}


def inbox():
    with database() as db:
        return {"flags": db.execute("SELECT f.id, f.user_id::text AS user_id, f.kind, f.detail, f.created_at, p.nickname FROM tile_flags f LEFT JOIN tile_players p ON p.id = f.user_id::text WHERE NOT f.reviewed ORDER BY f.created_at DESC LIMIT 50").fetchall(),
                "reports": db.execute("SELECT r.target::text AS user_id, r.kind, max(r.name) AS name, count(*) AS n, max(r.created_at) AS created_at, max(p.nickname) AS nickname FROM tile_reports r LEFT JOIN tile_players p ON p.id = r.target::text WHERE NOT r.reviewed GROUP BY 1, 2 ORDER BY n DESC, created_at DESC LIMIT 50").fetchall(),
                "active": db.execute("SELECT s.id, s.user_id::text AS user_id, s.kind, s.reason, s.until, s.created_at, p.nickname FROM tile_sanctions s LEFT JOIN tile_players p ON p.id = s.user_id::text WHERE s.lifted_at IS NULL AND s.kind <> 'warn' AND (s.until IS NULL OR s.until > now()) ORDER BY s.id DESC LIMIT 50").fetchall()}


def status():
    with database() as db:
        recent = db.execute("SELECT * FROM tile_metrics ORDER BY at DESC LIMIT 5").fetchall()
        points = db.execute("SELECT * FROM tile_metrics WHERE at > now() - interval '1 day' ORDER BY at").fetchall()
        logins = db.execute("SELECT ip, first_at, last_at FROM tile_logins ORDER BY first_at DESC LIMIT 10").fetchall()
        count = db.execute("SELECT count(*) AS n, count(*) FILTER (WHERE saved_at > now() - interval '1 day') AS today FROM tile_players").fetchone()
    return {"latest": recent[0] if recent else None, "points": points, "logins": logins, "players": count,
            "problems": list(problems(recent).values()), "telegram": bool(opened("telegram.json")), "iap": bool(opened("iap.yml"))}


# ───── 고치기 ─────
def act(p):
    what, user = p.get("do"), str(UUID(p["user_id"])) if p.get("user_id") else ""
    with database(write=True) as db:
        if what == "sanction":
            kind, reason, days = p.get("kind"), str(p.get("reason", "")).strip(), p.get("days")
            if kind not in ("warn", "suspend", "ban") or not 1 <= len(reason) <= 300 or not user or (kind == "suspend" and (type(days) is not int or not 1 <= days <= 365)):
                raise ValueError
            db.execute("INSERT INTO tile_sanctions (user_id, kind, reason, until) SELECT %s, %s, %s, CASE WHEN %s::int IS NULL THEN NULL ELSE now() + make_interval(days => %s::int) END",
                       (user, kind, reason, *([days] * 2 if kind == "suspend" else [None] * 2)))
        elif what == "lift":
            db.execute("UPDATE tile_sanctions SET lifted_at = now() WHERE id = %s AND lifted_at IS NULL", (int(p["id"]),))
        elif what == "reviewed" and user:
            db.execute("UPDATE tile_flags SET reviewed = true WHERE user_id = %s AND NOT reviewed", (user,))
            db.execute("UPDATE tile_reports SET reviewed = true WHERE target = %s AND NOT reviewed", (user,))
        elif what in ("hide", "exempt") and user:
            table = {"hide": "tile_hidden_names", "exempt": "tile_flag_exempt"}[what]
            db.execute(f"INSERT INTO {table} (user_id) VALUES (%s) ON CONFLICT DO NOTHING" if p.get("on") is True else f"DELETE FROM {table} WHERE user_id = %s", (user,))
        elif what == "drop_rank" and user:
            db.execute("SELECT public.tile_drop_rank(%s)", (user,))
        else:
            raise ValueError
    print("콘솔 작업:", what, user, flush=True)


# ───── 서버 상태·알림 ─────
def cpu_times():
    v = [int(x) for x in open("/proc/stat").readline().split()[1:]]
    return sum(v), v[3] + v[4]


def memory_percent():
    m = {l.split(":")[0]: int(l.split()[1]) for l in open("/proc/meminfo")}
    return round(100 * (m["MemTotal"] - m["MemAvailable"]) / m["MemTotal"], 1)


def disk_percent():
    s = os.statvfs("/")
    return round(100 * (s.f_blocks - s.f_bavail) / s.f_blocks, 1)


def sessions():
    """동시 접속(웹소켓). Nakama 관리 화면은 비밀번호가 서버에만 있어 환경값으로 받는다."""
    try:
        body = json.dumps({"username": "admin", "password": os.environ["NAKAMA_CONSOLE_PASSWORD"]}).encode()
        with urlopen(Request("http://nakama:7351/v2/console/authenticate", body, {"Content-Type": "application/json"}), timeout=5) as r:
            token = json.load(r)["token"]
        with urlopen(Request("http://nakama:7351/v2/console/status", headers={"Authorization": "Bearer " + token}), timeout=5) as r:
            return sum(int(n.get("session_count", n.get("sessionCount", 0))) for n in json.load(r).get("nodes", []))
    except Exception:
        return None


def game_ok(tries=3):
    for k in range(tries):
        if k:
            time.sleep(15)
        try:
            with urlopen("http://nakama:7350/healthcheck", timeout=5) as r:
                if r.status == 200:
                    return True
        except Exception:
            pass
    return False


STARTED = time.time()


def backup_problem():
    try:
        made, size = (int(x) for x in Path("/backup-status/last").read_text().split())
    except (OSError, ValueError):
        return None if time.time() - STARTED < 1800 else "백업 기록을 찾을 수 없어요."
    # 새 서버는 첫 새벽 4시까지 백업이 없는 것이 정상이다.
    if made <= 0:
        return None if time.time() - STARTED < 90000 else "백업 파일이 하나도 없어요."
    if time.time() - made > 26 * 3600:
        return f"마지막 백업이 {int((time.time() - made) / 3600)}시간 전이에요."
    return "마지막 백업 파일이 비어 있어요." if size < 1024 else None


def problems(recent):
    out = {}
    for key, (limit, n, label, unit) in ALERTS.items():
        v = [r[key] for r in recent[:n]]
        if len(v) == n and all(x is not None and x >= limit for x in v):
            out[key] = f"{label} {v[0]:g}{unit} (기준 {limit}{unit})"
    b = backup_problem()
    if b:
        out["backup"] = b
    return out


def telegram(text):
    try:
        cfg = json.loads(opened("telegram.json") or "{}")
        if not cfg.get("token"):
            return False
        body = json.dumps({"chat_id": cfg["chat"], "text": text}).encode()
        with urlopen(Request(f"https://api.telegram.org/bot{cfg['token']}/sendMessage", body, {"Content-Type": "application/json"}), timeout=10) as r:
            return bool(json.load(r).get("ok"))
    except Exception as e:  # 주소에 토큰이 있어 종류만 남긴다
        print("알림 실패:", type(e).__name__, flush=True)
        return False


def cleanup():
    try:
        with database(write=True) as db:
            n = db.execute("SELECT public.tile_cleanup() AS n").fetchone()["n"]
        print("보관 기간 지난 것 정리, 지운 계정", n, flush=True)
    except Exception as e:
        print("정리 실패:", type(e).__name__, flush=True)


def watch():
    prev, known, last_flag, last_report, cleaned = cpu_times(), {}, None, None, ""
    while True:
        time.sleep(METRIC_SECONDS)
        found = {}
        if cleaned != time.strftime("%F"):
            cleaned = time.strftime("%F")
            cleanup()
        try:
            cur = cpu_times()
            total, idle = cur[0] - prev[0], cur[1] - prev[1]
            prev = cur
            with database(write=True) as db:
                db.execute("INSERT INTO tile_metrics (at, cpu, memory, disk, sessions, db_mb) VALUES (date_trunc('minute', now()), %s, %s, %s, %s, public.tile_db_mb()) ON CONFLICT DO NOTHING",
                           (round(100 * (total - idle) / max(total, 1), 1), memory_percent(), disk_percent(), sessions()))
                db.execute("DELETE FROM tile_metrics WHERE at < now() - interval '35 days'")
            with database() as db:
                found = problems(db.execute("SELECT * FROM tile_metrics ORDER BY at DESC LIMIT 5").fetchall())
                f = db.execute("SELECT COALESCE(max(id), 0) AS id FROM tile_flags").fetchone()["id"]
                r = db.execute("SELECT COALESCE(max(id), 0) AS id FROM tile_reports").fetchone()["id"]
                if last_flag is not None and (f > last_flag or r > last_report):
                    kinds = db.execute("SELECT kind, count(*) AS n FROM tile_flags WHERE id > %s GROUP BY 1", (last_flag,)).fetchall()
                    news = [f"• 이상 계정({k['kind']}) {k['n']}건" + (" ← 바로 확인" if k["kind"] in URGENT else "") for k in kinds]
                    if r > last_report:
                        news.append(f"• 새 신고 {r - last_report}건 안팎")
                    telegram(f"[확인할 것] {GAME}\n" + "\n".join(news))
                last_flag, last_report = f, r
        except Exception as e:
            print("상태 기록 실패:", type(e).__name__, flush=True)
            found["database"] = "데이터베이스에 연결하지 못했어요."
        if not game_ok():
            found["game"] = "게임 서버가 응답하지 않아요."
        now = time.time()
        due = [k for k in found if now - known.get(k, (0, 0))[1] >= 3600]
        if due and telegram(f"[긴급] {GAME} 서버\n" + "\n".join("• " + found[k] for k in due)):
            known.update({k: (found[k], now) for k in due})
        solved = [k for k in known if k not in found]
        if solved and telegram(f"[정상으로 돌아옴] {GAME} 서버\n" + "\n".join("• " + known[k][0] for k in solved)):
            for k in solved:
                known.pop(k)


# ───── 접속 지키기 ─────
lock, fails, blocks, seen = threading.Lock(), {}, {}, {}


class Handler(BaseHTTPRequestHandler):
    server_version, sys_version = "console", ""

    def ip(self):
        # Caddy가 붙인 마지막 주소만 믿는다(앞쪽은 바깥에서 꾸밀 수 있음).
        parts = [x.strip() for x in self.headers.get("X-Forwarded-For", "").split(",") if x.strip()]
        return (parts[-1] if parts else self.client_address[0])[:64]

    def allowed(self):
        secret, ip, now = opened("operator-password"), self.ip(), time.time()
        if len(secret) < 20:
            self.reply(503, {"error": "콘솔 비밀번호가 아직 서버에 없어요."})
            return False
        with lock:
            if blocks.get(ip, 0) > now:
                self.reply(429, {"error": "여러 번 틀려서 잠시 막혔어요."})
                return False
        head = self.headers.get("Authorization", "")
        try:
            given = base64.b64decode(head[6:], validate=True) if head[:6].lower() == "basic " else b""
        except ValueError:
            given = b""
        if not hmac.compare_digest(given, f"admin:{secret}".encode()):
            if head:
                with lock:
                    fails[ip] = [t for t in fails.get(ip, []) if now - t < 600] + [now]
                    if len(fails[ip]) >= 5:
                        blocks[ip] = now + 1800
                        fails.pop(ip)
                        threading.Thread(target=telegram, args=(f"[보안] {GAME} 콘솔\n• 비밀번호를 5번 틀린 접속을 30분 막았어요: {ip}",), daemon=True).start()
                    if len(fails) > 5000:
                        fails.clear()
            self.reply(401, {"error": "로그인이 필요해요."}, {"WWW-Authenticate": 'Basic realm="Infinite Tiles", charset="UTF-8"'})
            return False
        if now - seen.get(ip, 0) > 1800:
            seen[ip] = now
            try:
                with database(write=True) as db:
                    new = db.execute("INSERT INTO tile_logins (ip) VALUES (%s) ON CONFLICT (ip) DO UPDATE SET last_at = now() RETURNING first_at = last_at AS new", (ip,)).fetchone()["new"]
                if new:
                    threading.Thread(target=telegram, args=(f"[보안] {GAME} 콘솔\n• 처음 보는 곳에서 접속했어요: {ip}",), daemon=True).start()
            except Exception as e:
                print("접속 기록 실패:", type(e).__name__, flush=True)
        return True

    def do_GET(self):
        if not self.allowed():
            return
        url = urlsplit(self.path)
        q = {k: v[0] for k, v in parse_qs(url.query).items()}
        try:
            if url.path == "/":
                self.reply(200, Path(__file__).with_name("index.html").read_bytes(), {"Content-Type": "text/html; charset=utf-8"})
            elif url.path == "/api/players":
                self.reply(200, players(q.get("q", "")[:60].replace("\0", ""), max(1, min(9999, int(q.get("page", 1))))))
            elif url.path == "/api/player":
                one = player(str(UUID(q.get("id", ""))))
                self.reply(200 if one else 404, one or {"error": "없는 계정이에요."})
            elif url.path == "/api/inbox":
                self.reply(200, inbox())
            elif url.path == "/api/status":
                self.reply(200, status())
            else:
                self.reply(404, {"error": "없는 주소예요."})
        except ValueError:
            self.reply(400, {"error": "값을 확인해 주세요."})
        except Exception as e:
            print("읽기 실패:", type(e).__name__, e, flush=True)
            self.reply(503, {"error": "서버에서 읽지 못했어요."})

    def do_POST(self):
        if not self.allowed():
            return
        # 다른 사이트가 몰래 누르지 못하게: 콘솔 화면만 붙이는 머리글이 있어야 한다.
        if self.path != "/api/act" or self.headers.get("X-Operator-Action") != "1" or self.headers.get("Sec-Fetch-Site") not in (None, "same-origin"):
            self.reply(403, {"error": "콘솔 화면에서 다시 해 주세요."})
            return
        try:
            size = int(self.headers.get("Content-Length", 0))
            if not 1 <= size <= 8192:
                raise ValueError
            act(json.loads(self.rfile.read(size)))
            self.reply(200, {"ok": True})
        except (ValueError, KeyError, TypeError):
            self.reply(400, {"error": "값을 확인해 주세요."})
        except Exception as e:
            print("고치기 실패:", type(e).__name__, e, flush=True)
            self.reply(503, {"error": "서버에 저장하지 못했어요."})

    def reply(self, code, body, headers=None):
        if not isinstance(body, bytes):
            body = json.dumps(body, ensure_ascii=False, default=lambda v: v.isoformat() if isinstance(v, datetime) else float(v) if hasattr(v, "as_integer_ratio") else str(v)).encode()
        self.send_response(code)
        for k, v in {"Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Frame-Options": "DENY", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer",
                     "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'",
                     "Content-Length": str(len(body)), **(headers or {})}.items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *a):
        pass


if __name__ == "__main__":
    threading.Thread(target=watch, daemon=True).start()
    ThreadingHTTPServer(("", 8080), Handler).serve_forever()
