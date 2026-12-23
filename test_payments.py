"""결제 서버 시험(2026-12-23). 구글의 답만 흉내 내고 나머지는 진짜 서버로 확인한다. 시험용 서버에만 돌린다.
  python3 server/test_payments.py stub <index.js> <새 파일>
  python3 server/test_payments.py run <주소> <서버 키> <psql 명령>"""
import sys
from pathlib import Path
if sys.argv[1] == "stub":
    s = Path(sys.argv[2]).read_text(encoding="utf-8")
    assert s.count("nk.purchaseValidateGoogle(") == 1
    s = s.replace("nk.purchaseValidateGoogle(", "fakeGoogle(") + '''
function fakeGoogle(userId, text) {
  var r = JSON.parse(text), t = r.purchaseToken, raw = { purchaseState: 0, purchaseTimeMillis: "1797900000000", orderId: "GPA." + t };
  if (t.indexOf("unknown") === 0) throw new Error("non-200 response from Google service, status=400, payload=x");
  if (t.indexOf("quota") === 0) throw new Error("non-200 response from Google service, status=429, payload=x");
  if (t.indexOf("cancel") === 0) raw.purchaseState = 1;
  if (t.indexOf("pending") === 0) raw.purchaseState = 2;
  return { validatedPurchases: [{ providerResponse: JSON.stringify(raw) }] };
}
'''
    Path(sys.argv[3]).write_text(s, encoding="utf-8"); sys.exit()
import base64, json, shlex, subprocess
from urllib.error import HTTPError
from urllib.request import Request, urlopen
BASE, KEY, PSQL = sys.argv[2:5]
failed = []
def call(path, body, auth):
    try:
        with urlopen(Request(BASE + path, json.dumps(body).encode(), {"Authorization": auth, "Content-Type": "application/json"}), timeout=30) as r:
            return json.load(r)
    except HTTPError as e:
        return {"payload": json.dumps({"status": f"http {e.code}"})}
def sql(t): return subprocess.run(shlex.split(PSQL) + ["-X", "-q", "-At", "-c", t], capture_output=True, text=True, check=True).stdout.strip()
def login(n): return "Bearer " + call("/v2/account/authenticate/device?create=true", {"id": "test-device-" + n}, "Basic " + base64.b64encode((KEY + ":").encode()).decode())["token"]
def rpc(a, n, b): return json.loads(call("/v2/rpc/" + n, json.dumps(b), a)["payload"])
def claim(a, token, product="coins_3000"): return rpc(a, "claim_purchase", {"receipt": json.dumps({"packageName": "kr.sirang.infinitetiles", "productId": product, "purchaseToken": token})})
def check(n, got, want):
    print("통과" if got == want else "실패", n, "" if got == want else (got, want))
    if got != want: failed.append(n)
a, b = login("payer-0001"), login("payer-0002")
r = claim(a, "good-coins-0001")
check("코인 묶음 구매", (r["status"], r["item"]["grant"]), ("ok", {"kind": "coins", "coins": 3000}))
check("같은 구매를 다시 물어도 하나", [claim(a, "good-coins-0001")["status"], len(rpc(a, "my_grants", {})["items"])], ["ok", 1])
check("다른 계정에는 주지 않음", claim(b, "good-coins-0001")["status"], "other")
check("구글이 모르는 구매", claim(a, "unknown-000001")["status"], "invalid")
check("취소된 구매", claim(a, "cancel-0000001")["status"], "canceled")
check("아직 끝나지 않은 결제", claim(a, "pending-000001")["status"], "pending")
check("구글이 바쁘면 나중에", claim(a, "quota-00000001")["status"], "retry")
check("없는 상품", claim(a, "good-other-0001", "coins_999999")["status"], "invalid")
box = [claim(a, f"good-box-{k:05d}", "random_box")["item"]["grant"] for k in range(15)]
chars = [g.get("char") for g in box]
check("랜덤 상자 15번은 모두 다른 캐릭터(서버가 뽑음)", (len(set(chars)), None in chars, "base" in chars), (15, False, False))
check("같은 상자를 다시 물어도 같은 캐릭터", claim(a, "good-box-00000", "random_box")["item"]["grant"]["char"], chars[0])
check("모두 가졌으면 코인으로", claim(a, "good-box-00099", "random_box")["item"]["grant"], {"kind": "coins", "coins": 3000})
check("유료 패스", claim(b, "good-pass-0001", "pass_plus")["item"]["grant"], {"kind": "pass", "tiers": 10})
sql("UPDATE purchase SET refund_time = now() WHERE transaction_id = 'good-coins-0001'")
check("환불된 구매는 다시 주지 않음", claim(a, "good-coins-0001")["status"], "refunded")
check("환불 표시가 목록에 나옴", [g["refunded"] for g in rpc(a, "my_grants", {})["items"] if g["token"] == "good-coins-0001"], [True])
print("모두 통과" if not failed else f"실패 {failed}"); sys.exit(bool(failed))
