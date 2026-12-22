// © 2026 시랑AI(SiRang AI) — 「무한의 발판」 서버 모듈. 무단 복제 금지.
// 2026-12-22: 기록 저장(저장소 save/main은 게임이 직접 씀), 판 기록 올리기(submit_run: 무한 랭킹·8인 대전 고스트),
// 랭킹(get_ranking)·오늘의 고스트(get_ghosts), 계정 삭제, 팀전 매치(match_team).
// 판 기록은 '말이 되는 값인지'만 서버가 본다(시간에 비해 웨이브·점수가 너무 많으면 거절). 입력 기록(record)을 함께 저장해 두므로
// 나중에 게임 규칙을 서버에서 다시 돌려 검증하는 단계를 더할 수 있다(규칙을 공개 저장소에 올리지 않으려고 지금은 하지 않음).

var LEADERBOARD_ENDLESS = "endless_best";
// 규칙 수치(data/rules.json과 맞춘다): 웨이브 한 번은 아무리 빨라도 예고 380 + 켜짐 450 + 쉼 200ms.
var TICK_MS = 20, FIRST_WAVE_MS = 900, MIN_WAVE_MS = 1030, MAX_SCORE_PER_WAVE = 7, MAX_SCORE_K = 1.5;
var MAX_TICKS = 90000;           // 30분
var MAX_RECORD = 800000;         // 글자(입력은 0.1 단위라 보통 한 판에 수십 KB)
var GHOST_POOL = "ghost_";       // + 날짜(YYYYMMDD): 그날 8인 대전 기록, 모두가 읽음

function bad(msg) { return { message: msg, code: 3 }; }

// 시간(틱)에 비해 웨이브·점수가 말이 되는가.
function plausible(r) {
  if (!(r.ticks > 0 && r.ticks <= MAX_TICKS)) return "시간이 이상해요";
  var maxWaves = Math.floor((r.ticks * TICK_MS - FIRST_WAVE_MS) / MIN_WAVE_MS) + 2;
  if (r.waves < 0 || r.waves > maxWaves) return "웨이브 수가 이상해요";
  if (r.score < 0 || r.score > Math.ceil((r.waves + 1) * MAX_SCORE_PER_WAVE * MAX_SCORE_K) + 10) return "점수가 이상해요";
  if (typeof r.record !== "string" || r.record.length < 10 || r.record.length > MAX_RECORD) return "기록이 이상해요";
  try {
    var rec = JSON.parse(r.record);
    if (rec.n !== r.ticks) return "기록 길이가 맞지 않아요";
  } catch (e) { return "기록을 읽을 수 없어요"; }
  return "";
}

function cleanName(n) {
  n = String(n || "").replace(/[^0-9A-Za-z_\uAC00-\uD7A3 ]/g, "").trim();
  return n.length >= 2 && n.length <= 10 ? n : "플레이어";
}

// 판 기록 올리기. 무한 모드는 랭킹, 8인 대전은 그날 고스트 모음에 넣는다(사람마다 그날 가장 높은 판 하나).
function rpcSubmitRun(ctx, logger, nk, payload) {
  if (!ctx.userId) throw bad("로그인이 필요해요");
  var r;
  try { r = JSON.parse(payload); } catch (e) { throw bad("잘못된 요청"); }
  r.ticks = r.ticks | 0; r.waves = r.waves | 0; r.score = r.score | 0; r.seed = r.seed | 0;
  var why = plausible(r);
  if (why) {
    logger.warn("판 기록 거절 %s: %s (점수 %d 웨이브 %d 틱 %d)", ctx.userId, why, r.score, r.waves, r.ticks);
    throw bad(why);
  }
  var name = cleanName(r.nickname);
  var meta = { name: name, char: String(r.char || "base"), waves: r.waves };
  var out = { ok: true };
  if (r.mode === "endless") {
    nk.leaderboardRecordWrite(LEADERBOARD_ENDLESS, ctx.userId, name, r.score, 0, meta);
    // 입력 기록은 나중 검증용으로 본인 저장소에 최고 판 하나만 둔다(본인만 읽음).
    var best = nk.storageRead([{ collection: "runs", key: "endless_best", userId: ctx.userId }]);
    if (!best.length || (best[0].value.score | 0) < r.score) {
      nk.storageWrite([{ collection: "runs", key: "endless_best", userId: ctx.userId,
        value: { score: r.score, waves: r.waves, ticks: r.ticks, seed: r.seed, char: meta.char, items: r.items || [], record: r.record, at: Date.now() },
        permissionRead: 1, permissionWrite: 0 }]);
    }
    out.rank = myRank(nk, ctx.userId);
  } else if (r.mode === "battle8") {
    var day = String(r.day || "");
    if (!/^\d{8}$/.test(day)) throw bad("날짜가 이상해요");
    var key = GHOST_POOL + day;
    var old = nk.storageRead([{ collection: key, key: "run", userId: ctx.userId }]);
    if (!old.length || (old[0].value.score | 0) < r.score) {
      nk.storageWrite([{ collection: key, key: "run", userId: ctx.userId,
        value: { name: name, char: meta.char, items: r.items || [], score: r.score, waves: r.waves, seed: r.seed, record: r.record },
        permissionRead: 2, permissionWrite: 0 }]);
    }
  }
  return JSON.stringify(out);
}

function myRank(nk, userId) {
  var res = nk.leaderboardRecordsList(LEADERBOARD_ENDLESS, [userId], 1, null, 0);
  var mine = res.ownerRecords && res.ownerRecords.length ? res.ownerRecords[0] : null;
  return mine ? { rank: mine.rank | 0, score: mine.score | 0 } : null;
}

// 무한 모드 랭킹: 위에서 50명과 내 순위.
function rpcGetRanking(ctx, logger, nk, payload) {
  var res = nk.leaderboardRecordsList(LEADERBOARD_ENDLESS, ctx.userId ? [ctx.userId] : [], 50, null, 0);
  var rows = (res.records || []).map(function (x) {
    var m = x.metadata || {};
    return { rank: x.rank | 0, name: x.username || m.name || "플레이어", score: x.score | 0, char: m.char || "base", waves: m.waves | 0, me: x.ownerId === ctx.userId };
  });
  var mine = res.ownerRecords && res.ownerRecords.length ? res.ownerRecords[0] : null;
  return JSON.stringify({ rows: rows, me: mine ? { rank: mine.rank | 0, score: mine.score | 0 } : null });
}

// 오늘의 고스트: 그날 8인 대전 기록 중 나를 빼고 무작위로 count명(최대 7).
function rpcGetGhosts(ctx, logger, nk, payload) {
  var p = {};
  try { p = JSON.parse(payload || "{}"); } catch (e) {}
  var day = String(p.day || "");
  if (!/^\d{8}$/.test(day)) throw bad("날짜가 이상해요");
  var want = Math.min(7, Math.max(0, p.count | 0 || 7));
  var all = [];
  var cursor = "";
  for (var page = 0; page < 5; page++) {
    var res = nk.storageList(null, GHOST_POOL + day, 100, cursor || null);
    (res.objects || []).forEach(function (o) { if (o.userId !== ctx.userId) all.push(o.value); });
    cursor = res.cursor;
    if (!cursor) break;
  }
  for (var i = all.length - 1; i > 0; i--) {
    var j = Math.floor(Math.random() * (i + 1));
    var t = all[i]; all[i] = all[j]; all[j] = t;
  }
  return JSON.stringify({ ghosts: all.slice(0, want) });
}

function rpcPing(ctx, logger, nk, payload) {
  return JSON.stringify({ ok: true, time: Date.now() });
}

// 계정 삭제(2026-12-22): 설정 '기록 지우기'에서 부른다. 기기 연결·저장(save/main)·랭킹 기록이 함께 지워진다.
function rpcDeleteMyAccount(ctx, logger, nk, payload) {
  if (!ctx.userId) throw { message: "로그인이 필요합니다.", code: 16 };
  nk.accountDeleteId(ctx.userId, false);
  logger.info("계정 삭제: %s", ctx.userId);
  return JSON.stringify({ deleted: true });
}

function InitModule(ctx, logger, nk, initializer) {
  // 무한 모드 최고 기록. 게임이 직접 올리지 못하고(authoritative) 서버가 검증한 뒤에만 올린다.
  try {
    nk.leaderboardCreate(LEADERBOARD_ENDLESS, true, "descending", "best", null, { name: "무한 모드 최고 기록" });
  } catch (e) {
    logger.info("리더보드가 이미 있음: %s", e);
  }
  initializer.registerRpc("ping", rpcPing);
  initializer.registerRpc("delete_my_account", rpcDeleteMyAccount);
  initializer.registerRpc("submit_run", rpcSubmitRun);
  initializer.registerRpc("get_ranking", rpcGetRanking);
  initializer.registerRpc("get_ghosts", rpcGetGhosts);
  logger.info("무한의 발판 모듈 시작");
}

