"""서버 시험(2026-12-23): 정상 요청은 통과하고 이상한 값은 거절되는지 확인한다. 시험용으로 띄운 서버에만 돌린다.
  python3 server/test_server.py <주소> <서버 키> <판 기록 jsonl(tools/parity)> <psql 명령>"""
import base64, json, shlex, subprocess, sys, time
from urllib.error import HTTPError
from urllib.request import Request, urlopen
BASE, KEY, RUNS, PSQL = sys.argv[1:5]
failed = []


def call(path, body, auth, method="POST"):
    try:
        with urlopen(Request(BASE + path, json.dumps(body).encode(), {"Authorization": auth, "Content-Type": "application/json"}, method=method), timeout=60) as r:
            return r.status, json.loads(r.read() or b"{}")
    except HTTPError as e:
        return e.code, json.loads(e.read() or b"{}")


def sql(text):
    return subprocess.run(shlex.split(PSQL) + ["-X", "-q", "-At", "-c", text], capture_output=True, text=True, check=True).stdout.strip()


def login(name):
    code, d = call("/v2/account/authenticate/device?create=true", {"id": "test-device-" + name}, "Basic " + base64.b64encode((KEY + ":").encode()).decode())
    if code != 200:
        return None, d.get("message", "")
    p = d["token"].split(".")[1]
    return "Bearer " + d["token"], json.loads(base64.urlsafe_b64decode(p + "=" * (-len(p) % 4)))["uid"]


def rpc(auth, name, body):
    code, d = call("/v2/rpc/" + name, json.dumps(body), auth)
    return (code, json.loads(d["payload"])) if code == 200 else (code, d.get("message", ""))


def save(auth, value, collection="save", key="main"):
    return call("/v2/storage", {"objects": [{"collection": collection, "key": key, "value": json.dumps(value), "permission_read": 1, "permission_write": 1}]}, auth, "PUT")[0]


def check(name, ok, got=""):
    print("통과" if ok else "실패", name, "" if ok else got)
    if not ok:
        failed.append(name)


def flags(uid):
    return sql(f"SELECT string_agg(kind, ',' ORDER BY kind) FROM tile_flags WHERE user_id = '{uid}'").split(",")


a, ua = login("alpha-0001")
b, ub = login("bravo-0001")
good = {"wallet": 1200, "level": 4, "owned": ["base"], "items": {"magnet": 2}, "nickname": "새벽발판", "best": 30, "saved_at": int(time.time())}
check("정상 저장", save(a, good) == 200)
check("코인이 조금 늘어난 저장", save(a, {**good, "wallet": 4200}) == 200)
check("정상 저장은 이상 기록 없음", flags(ua) == [""], flags(ua))
code, d = call("/v2/storage", {"object_ids": [{"collection": "save", "key": "main", "user_id": ua}]}, a)
check("내 저장 읽기", code == 200 and json.loads(d["objects"][0]["value"])["wallet"] == 4200, d)
check("너무 큰 코인은 저장 거절", save(a, {**good, "wallet": 10**9}) == 400)
check("거절해도 앞 저장은 그대로", json.loads(call("/v2/storage", {"object_ids": [{"collection": "save", "key": "main", "user_id": ua}]}, a)[1]["objects"][0]["value"])["wallet"] == 4200)
check("갑자기 크게 늘면 기록만", save(a, {**good, "wallet": 90000}) == 200 and "worth_jump" in flags(ua), flags(ua))
check("정해진 자리 밖에는 못 씀", save(a, {"x": 1}, "runs", "x") >= 400)
check("남의 저장은 못 읽음", call("/v2/storage", {"object_ids": [{"collection": "save", "key": "main", "user_id": ua}]}, b)[0] >= 400)
save(a, {**good, "saved_at": int(time.time()) + 10**7})
check("앞날 저장 시각은 지금으로", json.loads(call("/v2/storage", {"object_ids": [{"collection": "save", "key": "main", "user_id": ua}]}, a)[1]["objects"][0]["value"])["saved_at"] < time.time() + 400)

runs = [json.loads(line) for line in open(RUNS)]
runs = [r for r in runs if r["want"][5] == 0 and r["want"][1] > 20][:12]
took = []
for k, r in enumerate(runs):
    who, _ = login(f"runner-{k:04d}")
    t = time.time()
    res = rpc(who, "submit_run", {"mode": "endless", "char": r["char"], "items": r["items"], "seed": r["seed"], "ticks": r["ticks"], "record": r["record"],
                                  "score": r["want"][1], "waves": r["want"][2], "nickname": f"달리기{k}"})
    took.append((time.time() - t, r["ticks"]))
    check(f"진짜 판은 랭킹에 오름({r['char']} {r['want'][1]}점)", res[0] == 200 and res[1]["rank"]["score"] == r["want"][1], res)
print("  검증 시간: 가장 긴 것 %.2f초(%d틱)" % max(took))
r = runs[0]
res = rpc(b, "submit_run", {"mode": "endless", "char": r["char"], "items": r["items"], "seed": r["seed"], "ticks": r["ticks"], "record": r["record"], "score": r["want"][1] + 1, "waves": r["want"][2], "nickname": "달리기"})
check("점수가 다르면 거절하고 기록", res[0] == 400 and "run_mismatch" in flags(ub), res)
code, rank = rpc(b, "get_ranking", {})
check("랭킹 보기", code == 200 and len(rank["rows"]) == 12 and rank["me"] is None, rank)
target = rank["rows"][0]["id"]
check("신고", rpc(a, "report_player", {"id": target, "kind": "name", "name": "달리기"}) == (200, {"ok": True}))
rpc(a, "report_player", {"id": target, "kind": "name"})
check("같은 신고는 한 번만", sql("SELECT count(*) FROM tile_reports") == "1")
sql(f"INSERT INTO tile_hidden_names VALUES ('{target}')")
check("가린 이름", rpc(b, "get_ranking", {})[1]["rows"][0]["name"] == "플레이어")
sql(f"INSERT INTO tile_sanctions (user_id, kind, reason, until) VALUES ('{ub}', 'suspend', '시험', now() + interval '1 day')")
check("정지 중 저장 막음", save(b, good) >= 400)
check("정지 중 로그인 막고 까닭 알림", login("bravo-0001")[0] is None and "TILES_SANCTION" in login("bravo-0001")[1])
sql("UPDATE tile_sanctions SET lifted_at = now()")
check("풀면 다시 로그인", login("bravo-0001")[0] is not None)
check("결제 열쇠가 없으면 주지 않음", rpc(a, "claim_purchase", {"receipt": json.dumps({"packageName": "kr.sirang.infinitetiles", "productId": "coins_3000", "purchaseToken": "test-token-0001"})}) == (200, {"status": "unconfigured"}))
check("다른 앱 영수증은 받지 않음", rpc(a, "claim_purchase", {"receipt": json.dumps({"packageName": "com.other", "productId": "coins_3000", "purchaseToken": "test-token-0001"})})[1] == {"status": "invalid"})
check("산 것 목록 비어 있음", rpc(a, "my_grants", {}) == (200, {"items": []}))
check("계정 삭제", rpc(a, "delete_my_account", {})[0] == 200 and sql(f"SELECT count(*) FROM tile_flags WHERE user_id = '{ua}'") == "0")
print("\n모두 통과" if not failed else f"\n실패 {len(failed)}개: {failed}")
sys.exit(bool(failed))
