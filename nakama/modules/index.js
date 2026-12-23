// © 2026 시랑AI(SiRang AI) — 「무한의 발판」 서버 모듈. 무단 복제 금지.
// 2026-12-22: 기록 저장·온라인 랭킹·오늘의 고스트·계정 삭제. 2026-12-23 보안 보강:
//  - 게임이 쓰는 저장소는 save/main 하나뿐이고 나머지 쓰기·목록 보기·안 쓰는 기능(대화방·친구·모임 등)은 모두 막는다.
//  - 저장이 말이 안 되면 거부하고, 한 번에·하루에 너무 많이 늘면 이상 계정(tile_flags)으로 기록한다.
//  - 랭킹·고스트 기록은 판을 처음부터 다시 돌려(replayRun, 암호화해 배포하는 verify.js) 점수가 같을 때만 올린다.
//  - 닉네임 욕설 거르기, 신고, 제재(정지 중이면 로그인·저장·매칭·랭킹 막음).
//  - 구글 결제: 영수증의 주인·상태·상품을 서버가 확인하고, 랜덤 상자는 서버가 뽑는다. 열쇠가 없으면 주지 않고 기다린다.
// 표(tile_*)는 operator/schema.sql이 만든다. 표를 읽지 못하면 게임을 막지 않고 기록만 남긴다.

var LEADERBOARD_ENDLESS = "endless_best";
var TICK_MS = 20, FIRST_WAVE_MS = 900, MIN_WAVE_MS = 1030, MAX_SCORE_PER_WAVE = 7, MAX_SCORE_K = 1.5;
var MAX_TICKS = 90000;           // 30분
var MAX_RECORD = 800000;         // 글자
var GHOST_POOL = "ghost_";       // + 날짜(YYYYMMDD)
var PACKAGE_NAME = "kr.sirang.infinitetiles";
var SANCTION_PREFIX = "TILES_SANCTION:";
var DAY_MS = 86400000, KST_MS = 9 * 3600000;

// 저장 검사 기준(기본값). 실제로 쓰는 값은 봉인 파일(verify.js) 끝에서 덮어쓴다. 재산 = 코인 + 가진 캐릭터 × 3,000.
var LIMIT = { WALLET_MAX: 5000000, WALLET_MIN: -5000000, SAVE_BYTES: 200000, JUMP_ONCE: 30000, JUMP_DAY: 150000, FIRST: 300000, LEVELS: 8 };

function bad(msg) { return { message: msg, code: 3 }; }
function dayKey(ms) { return new Date(ms + KST_MS).toISOString().slice(0, 10).replace(/-/g, ""); }
function nearToday(day) {
  if (!/^\d{8}$/.test(day)) return false;
  var now = Date.now();
  return day === dayKey(now) || day === dayKey(now - DAY_MS) || day === dayKey(now + DAY_MS);
}
function tooMany(nk, name, id, limit, windowSec) {
  var key = name + ":" + id;
  var count = Number(nk.localcacheGet(key, 0)) + 1;
  nk.localcachePut(key, count, windowSec || 600);
  return count > limit;
}
function num(v) { return typeof v === "number" && isFinite(v) ? v : 0; }

// ───── 이상 계정 기록 ─────
function addFlag(nk, logger, userId, kind, detail) {
  try { nk.sqlExec("SELECT public.tile_add_flag($1::uuid, $2, $3::jsonb)", [userId, kind, JSON.stringify(detail)]); }
  catch (e) { logger.warn("이상 기록을 남기지 못함(%s): %s", kind, String(e)); }
}

// ───── 이름 ─────
// 욕설·음란·운영자 사칭. 게임의 data/badwords.json과 같은 목록(tools/build_server.py가 맞춰 넣음).
var BADWORDS = /*BADWORDS*/{"bad":["시발","씨발","씨빨","시빨","쓰발","씌발","슈발","쉬발","씹","ㅅㅂ","ㅆㅂ","ㅂㅅ","ㅄ","ㅈㄹ","ㅈㄴ","ㄲㅈ","ㄴㄱㅁ","병신","븅신","빙신","등신새","지랄","좆","좃","존나","졸라새","개새끼","개새기","개색기","개색끼","개쉐","새끼","쌔끼","썅","쌍년","쌍놈","미친년","미친놈","걸레년","느금마","느금","니애미","니애비","니엄마","니미럴","엠창","앰창","애미뒤","호로새","호로자","보지","자지","잠지","섹스","쎅스","섹파","야동","야사","포르노","강간","윤간","성폭행","몰카","딸딸이","자위","사정해","오르가","창녀","창년","매춘","조건만남","원조교제","로리콘","페도","변태","한남충","김치녀","된장녀","맘충","틀딱","급식충","일베","메갈","워마드","홍어","짱깨","쪽바리","깜둥이","흑형","똥남아","장애인새","장애새","애자새","노무현","운지","자살","죽어라","살인마","마약","필로폰","대마초","도박","토토","바카라","카지노","먹튀","fuck","fuk","fck","shit","bitch","cunt","dick","cock","pussy","penis","vagina","porn","sex","rape","nigg","faggot","retard","whore","slut","nazi","hitler","asshole","bastard","ssibal","sibal","gaesaek","byungsin","jotna"],"allow":["시발점","시발역","출시발표","다시발","역시발","보지마","보지않","보지못","안보지","해보지","가보지","못보지","자지마","자지않","자지못","안자지","잠자지","자지러","씹어","씹는","곱씹","병신춤","섹시","느금치","창녀성","class","grass","pass","bass","glass","massa","assass","assist","assem","asset","cocktail","peacock","hancock","shiitake"],"reserved":["운영자","관리자","운영진","시랑ai","시랑에이아이","공식계정","고객센터","admin","administrator","gamemaster","sirang","moderator"]};
function squash(n) { return String(n).toLowerCase().replace(/[^a-z\uAC00-\uD7A3\u3131-\u318E]/g, ""); }
function nameBlocked(n) {
  var plain = squash(n), i;
  for (i = 0; i < BADWORDS.reserved.length; i++) if (plain.indexOf(BADWORDS.reserved[i]) >= 0) return true;
  for (i = 0; i < BADWORDS.allow.length; i++) plain = plain.split(BADWORDS.allow[i]).join("|");
  for (i = 0; i < BADWORDS.bad.length; i++) if (plain.indexOf(BADWORDS.bad[i]) >= 0) return true;
  return false;
}
function cleanName(n) {
  n = String(n || "").replace(/[^0-9A-Za-z_\uAC00-\uD7A3 ]/g, "").replace(/ +/g, " ").trim();
  return n.length >= 2 && n.length <= 10 && !nameBlocked(n) ? n : "플레이어";
}
// 운영자가 이름을 가린 계정이면 "플레이어"로 보인다.
function hiddenNames(nk, ids) {
  var out = {};
  if (!ids.length) return out;
  try {
    var rows = nk.sqlQuery("SELECT user_id::text AS id FROM public.tile_hidden_names WHERE user_id = ANY(string_to_array($1, ',')::uuid[])", [ids.join(",")]);
    for (var i = 0; i < rows.length; i++) out[String(rows[i].id)] = true;
  } catch (e) { }
  return out;
}
function publicName(nk, userId, n) { return hiddenNames(nk, [userId])[userId] ? "플레이어" : cleanName(n); }

// ───── 제재 ─────
function activeSanction(nk, logger, userId) {
  if (!userId) return null;
  try {
    var rows = nk.sqlQuery(
      "SELECT id, kind, reason, COALESCE(extract(epoch FROM until)::bigint, 0) AS until, extract(epoch FROM created_at)::bigint AS at " +
      "FROM public.tile_sanctions WHERE user_id = $1::uuid AND lifted_at IS NULL AND kind <> 'warn' AND (until IS NULL OR until > now()) " +
      "ORDER BY (until IS NULL) DESC, until DESC LIMIT 1", [userId]);
    if (!rows || !rows.length) return null;
    var r = rows[0];
    return { id: Number(r.id), kind: String(r.kind), reason: String(r.reason), until: Number(r.until), at: Number(r.at) };
  } catch (e) { logger.warn("제재 기록을 읽지 못함: %s", String(e)); return null; }
}
function sanctionError(s) { return { message: SANCTION_PREFIX + JSON.stringify(s), code: 7 }; }
function requireUser(ctx, logger, nk) {
  if (!ctx.userId) throw { message: "로그인이 필요해요", code: 16 };
  var s = activeSanction(nk, logger, ctx.userId);
  if (s) throw sanctionError(s);
}

// ───── 로그인·저장 앞에서 ─────
function beforeAuthenticateDevice(ctx, logger, nk, data) {
  var id = data && data.account && data.account.id;
  if (!id || !/^[A-Za-z0-9_-]{10,128}$/.test(String(id))) throw bad("기기 번호가 이상해요");
  // 이름표(username)·덧정보는 게임이 쓰지 않는다. 남이 넣은 값은 버린다.
  data.username = ""; data.account.vars = {};
  var userId = "";
  try {
    var rows = nk.sqlQuery("SELECT user_id::text AS id FROM public.user_device WHERE id = $1", [String(id)]);
    if (rows && rows.length) userId = String(rows[0].id);
  } catch (e) { logger.warn("기기 계정을 찾지 못함: %s", String(e)); }
  // 구글 계정 열쇠(g-…)로는 새 계정을 만들지 않는다. 없으면 다른 휴대폰에서 지운 계정이다.
  if (!userId && isGoogleKey(id)) throw { message: "TILES_GONE", code: 5 };
  if (!userId && ctx.clientIp && tooMany(nk, "newacc", ctx.clientIp, 200)) throw { message: "잠시 뒤 다시 해 주세요", code: 8 };
  var s = activeSanction(nk, logger, userId);
  if (s) throw sanctionError(s);
  return data;
}

// ───── 구글 로그인(2026-12-23) ─────
// 게임은 구글이 준 로그인 표(ID 토큰)를 보내고, 서명·기한은 Nakama가 구글 공개 열쇠로 확인한다. Nakama는 '어느 앱에 준 표인지'(aud)를
// 보지 않으므로 여기서 우리 앱 것만 받는다. 안 그러면 다른 앱이 받은 표로 남의 계정에 들어올 수 있다.
var GOOGLE_CLIENT_ID = "579201900207-726ei7vskrb894n0pihqhj988cjqdvvh.apps.googleusercontent.com";
function isGoogleKey(id) { return /^g-[a-f0-9]{32}$/.test(String(id)); }
function googleClaims(nk, token) {
  var parts = String(token || "").split(".");
  if (parts.length !== 3 || String(token).length > 6000) throw bad("구글 로그인 표가 이상해요");
  var c;
  try { c = JSON.parse(nk.binaryToString(nk.base64UrlDecode(parts[1], false))); } catch (e) { throw bad("구글 로그인 표가 이상해요"); }
  if (!c || c.aud !== GOOGLE_CLIENT_ID || (c.iss !== "https://accounts.google.com" && c.iss !== "accounts.google.com") || !c.sub) throw bad("다른 앱의 구글 로그인 표예요");
  return c;
}
function beforeAuthenticateGoogle(ctx, logger, nk, data) {
  if (ctx.clientIp && tooMany(nk, "google", ctx.clientIp, 300)) throw { message: "잠시 뒤 다시 해 주세요", code: 8 };
  var c = googleClaims(nk, data && data.account && data.account.token);
  // 이미 연결된 계정만 들어온다. 새로 연결하는 것은 게스트로 들어온 뒤 link로 한다.
  data.create = false; data.username = ""; data.account.vars = {};
  var rows = nk.sqlQuery("SELECT id::text AS id FROM public.users WHERE google_id = $1", [String(c.sub)]);
  if (!rows || !rows.length) throw { message: "TILES_NOLINK", code: 5 };
  var s = activeSanction(nk, logger, String(rows[0].id));
  if (s) throw sanctionError(s);
  return data;
}
function beforeLinkGoogle(ctx, logger, nk, data) {
  requireUser(ctx, logger, nk);
  googleClaims(nk, data && data.token);
  data.vars = {};
  return data;
}
// Nakama가 구글의 이름·사진·메일을 계정에 적으므로 바로 지운다(구글 계정 번호만 남긴다).
function dropGoogleProfile(nk, logger, where, value) {
  try { nk.sqlExec("UPDATE public.users SET display_name = NULL, avatar_url = NULL, email = NULL WHERE " + where, [value]); }
  catch (e) { logger.error("구글 정보 지우기 실패: %s", String(e)); }
}
function afterAuthenticateGoogle(ctx, logger, nk, session, request) {
  dropGoogleProfile(nk, logger, "google_id = $1", String(googleClaims(nk, request.account.token).sub));
}
function afterLinkGoogle(ctx, logger, nk, out, request) { dropGoogleProfile(nk, logger, "id = $1::uuid", ctx.userId); }
// 구글로 들어온 휴대폰에 열쇠를 하나 붙여 둔다(다음부터 구글 창 없이 들어옴). 한 계정에 10개까지, 넘으면 아무거나 하나를 뺀다.
function beforeLinkDevice(ctx, logger, nk, data) {
  requireUser(ctx, logger, nk);
  if (!data || !isGoogleKey(data.id)) throw bad("붙일 수 없는 기기예요");
  data.vars = {};
  var me = nk.sqlQuery("SELECT google_id FROM public.users WHERE id = $1::uuid", [ctx.userId]);
  if (!me.length || !me[0].google_id) throw bad("구글 계정이 아니에요");
  nk.sqlExec("DELETE FROM public.user_device WHERE user_id = $1::uuid AND id LIKE 'g-%' AND id NOT IN (SELECT id FROM public.user_device WHERE user_id = $1::uuid AND id LIKE 'g-%' LIMIT 9)", [ctx.userId]);
  return data;
}
function beforeUnlinkDevice(ctx, logger, nk, data) {
  if (!ctx.userId || !data || !isGoogleKey(data.id)) throw bad("뗄 수 없는 기기예요");
  return data;
}

function worth(save) { return num(save.wallet) + (Array.isArray(save.owned) ? save.owned.length : 0) * 3000; }

// 저장이 말이 되는가. 거부할 까닭이면 글, 괜찮으면 "".
function saveProblem(save) {
  if (!save || typeof save !== "object" || Array.isArray(save)) return "모양";
  var wallet = save.wallet;
  if (typeof wallet !== "number" || wallet > LIMIT.WALLET_MAX || wallet < LIMIT.WALLET_MIN) return "코인";
  if (typeof save.level !== "undefined" && !(num(save.level) >= 1 && num(save.level) <= 50)) return "레벨";
  if (!Array.isArray(save.owned) || save.owned.length > 64) return "캐릭터";
  if (Array.isArray(save.skins) && save.skins.length > 200) return "꾸미기";
  if (num(save.tickets) < 0 || num(save.tickets) > 20) return "교환권";
  var items = save.items || {};
  for (var k in items) if (num(items[k]) < 0 || num(items[k]) > 9999) return "아이템";
  if (typeof save.nickname === "string" && save.nickname.length > 20) return "이름";
  return "";
}

function beforeWriteStorage(ctx, logger, nk, data) {
  requireUser(ctx, logger, nk);
  var objects = (data && data.objects) || [];
  if (objects.length !== 1 || objects[0].collection !== "save" || objects[0].key !== "main") throw { message: "쓸 수 없는 자리예요", code: 7 };
  if (tooMany(nk, "save", ctx.userId, 400)) throw { message: "잠시 뒤 다시 해 주세요", code: 8 };
  var o = objects[0], text = String(o.value || ""), save = null;
  if (text.length > LIMIT.SAVE_BYTES) throw bad("저장이 너무 커요");
  try { save = JSON.parse(text); } catch (e) { throw bad("저장을 읽을 수 없어요"); }
  var why = saveProblem(save);
  if (why) {
    addFlag(nk, logger, ctx.userId, "save_rejected", { why: why, wallet: num(save && save.wallet), level: num(save && save.level) });
    throw bad("저장할 수 없는 값이에요(" + why + ")");
  }
  try {
    var old = nk.storageRead([{ collection: "save", key: "main", userId: ctx.userId }]);
    var prev = old.length ? old[0].value : null, now = worth(save), kind = "", up = 0;
    var paid = paidWorth(nk, ctx.userId);
    if (!prev) { if (now > LIMIT.FIRST + paid) { kind = "worth_first"; up = now; } }
    else {
      up = now - worth(prev);
      if (up > LIMIT.JUMP_ONCE + paid) kind = "worth_jump";
      if (num(save.level) - num(prev.level) > LIMIT.LEVELS) addFlag(nk, logger, ctx.userId, "level_jump", { from: num(prev.level), to: num(save.level) });
    }
    if (kind) addFlag(nk, logger, ctx.userId, kind, { up: up, wallet: num(save.wallet), owned: save.owned.length });
    // 하루의 첫 저장을 기준으로 그날 늘어난 재산을 본다(조금씩 나눠 올리는 조작).
    var rows = nk.sqlQuery("SELECT public.tile_day_start($1::uuid, $2, $3::bigint) AS start", [ctx.userId, dayKey(Date.now()), Math.round(prev ? worth(prev) : now)]);
    var day = now - Number(rows[0].start);
    if (day > LIMIT.JUMP_DAY + paid) addFlag(nk, logger, ctx.userId, "worth_day", { up: day, wallet: num(save.wallet), owned: save.owned.length });
  } catch (e) { logger.warn("저장 감시 실패: %s", String(e)); }
  // 앞날로 적은 저장 시각은 지금으로 맞춘다(그대로 두면 다른 기기의 새 기록이 늘 진다).
  var limit = Math.floor(Date.now() / 1000) + 300;
  if (num(save.saved_at) > limit) { save.saved_at = limit; o.value = JSON.stringify(save); }
  o.permissionRead = 1; o.permissionWrite = 1;
  return data;
}

// 읽기는 내 저장 하나만. 다른 사람의 고스트 기록은 RPC(get_ghosts)로만 준다.
function beforeReadStorage(ctx, logger, nk, data) {
  var ids = (data && data.objectIds) || [];
  for (var i = 0; i < ids.length; i++) if (ids[i].collection !== "save" || ids[i].userId !== ctx.userId) throw { message: "읽을 수 없는 자리예요", code: 7 };
  return data;
}
function blocked(ctx, logger, nk, data) { throw { message: "쓰지 않는 기능이에요", code: 12 }; }
function blockedRt(ctx, logger, nk, envelope) { return null; }

// 팀전 짝 찾기: 게임이 보낸 값을 그대로 쓰지 않고 서버가 다시 채운다(이름 거르기·날짜 확인).
function beforeMatchmakerAdd(ctx, logger, nk, envelope) {
  if (activeSanction(nk, logger, ctx.userId)) return null;
  var add = envelope && envelope.matchmakerAdd, p = (add && add.stringProperties) || {}, day = String(p.day || "");
  if (!add || p.mode !== "team" || !nearToday(day) || tooMany(nk, "mm", ctx.userId, 60)) return null;
  if (!/^[a-z0-9_]{1,24}$/.test(String(p.char || "")) || !/^[a-z0-9_,]{0,80}$/.test(String(p.items || ""))) return null;
  var room = /^[a-z0-9]{1,8}$/.test(String(p.v || "")) ? String(p.v) : "1";
  add.minCount = 2; add.maxCount = 2; add.countMultiple = 2;
  add.query = "+properties.mode:team +properties.day:" + day + " +properties.v:" + room;
  add.stringProperties = { mode: "team", day: day, v: room, name: publicName(nk, ctx.userId, p.name), char: String(p.char), items: String(p.items || "") };
  add.numericProperties = {};
  return envelope;
}

// ───── 판 기록 ─────
function plausible(r) {
  if (!(r.ticks > 0 && r.ticks <= MAX_TICKS)) return "시간이 이상해요";
  var maxWaves = Math.floor((r.ticks * TICK_MS - FIRST_WAVE_MS) / MIN_WAVE_MS) + 2;
  if (r.waves < 0 || r.waves > maxWaves) return "웨이브 수가 이상해요";
  if (r.score < 0 || r.score > Math.ceil((r.waves + 1) * MAX_SCORE_PER_WAVE * MAX_SCORE_K) + 10) return "점수가 이상해요";
  if (typeof r.record !== "string" || r.record.length < 10 || r.record.length > MAX_RECORD) return "기록이 이상해요";
  return "";
}
// 처음부터 다시 돌려 점수·웨이브가 같은지. 검증기가 아직 서버에 없으면(verify.js를 못 풀었을 때) 2를 돌려준다.
function verifyRun(r) {
  if (typeof replayRun !== "function") return { ok: 2 };
  var got = replayRun(r);
  if (got.error) return { ok: 0, why: got.error };
  if (got.score !== r.score || got.waves !== r.waves) return { ok: 0, why: "score", score: got.score, waves: got.waves };
  return { ok: 1 };
}

function rpcSubmitRun(ctx, logger, nk, payload) {
  requireUser(ctx, logger, nk);
  if (tooMany(nk, "run", ctx.userId, 80)) throw { message: "잠시 뒤 다시 해 주세요", code: 8 };
  var r;
  try { r = JSON.parse(payload); } catch (e) { throw bad("잘못된 요청"); }
  if (!r || typeof r !== "object" || (r.mode !== "endless" && r.mode !== "battle8")) throw bad("잘못된 요청");
  r = { mode: r.mode, day: String(r.day || ""), ticks: r.ticks | 0, waves: r.waves | 0, score: r.score | 0, seed: r.seed | 0, char: String(r.char || "base"),
    items: Array.isArray(r.items) ? r.items.slice(0, 8).map(String) : [], record: r.record, nickname: r.nickname, rules_v: (r.rules_v | 0) || 1 };
  var why = plausible(r);
  if (!why && r.mode === "battle8" && !nearToday(r.day)) why = "날짜가 이상해요";
  // 앞 판을 올린 뒤 지난 시간보다 긴 판은 있을 수 없다(기록을 찍어 내 연달아 올리는 조작).
  var now = Date.now(), last = Number(nk.localcacheGet("lastrun:" + ctx.userId, 0));
  if (!why && last && now - last < r.ticks * TICK_MS * 0.85 - 5000) why = "시간이 맞지 않아요";
  if (why) {
    logger.warn("판 기록 거절 %s: %s (점수 %d 웨이브 %d 틱 %d)", ctx.userId, why, r.score, r.waves, r.ticks);
    addFlag(nk, logger, ctx.userId, "run_rejected", { why: why, score: r.score, waves: r.waves, ticks: r.ticks });
    throw bad(why);
  }
  var v = (r.mode === "battle8" && typeof dailySeed === "function" && r.seed !== dailySeed(r.day)) ? { ok: 0, why: "seed" } : verifyRun(r);
  if (v.ok === 0) {
    logger.warn("판 검증 실패 %s: %s (보낸 점수 %d, 다시 돌린 점수 %d)", ctx.userId, v.why, r.score, v.score | 0);
    addFlag(nk, logger, ctx.userId, "run_mismatch", { why: v.why, mode: r.mode, sent: r.score, real: v.score | 0, char: r.char, rules_v: r.rules_v });
    throw bad("기록을 확인하지 못했어요");
  }
  nk.localcachePut("lastrun:" + ctx.userId, now, 7200);
  var name = publicName(nk, ctx.userId, r.nickname);
  var meta = { name: name, char: r.char, waves: r.waves, v: v.ok };
  var out = { ok: true };
  if (r.mode === "endless") {
    nk.leaderboardRecordWrite(LEADERBOARD_ENDLESS, ctx.userId, name, r.score, 0, meta);
    var best = nk.storageRead([{ collection: "runs", key: "endless_best", userId: ctx.userId }]);
    if (!best.length || (best[0].value.score | 0) < r.score) {
      nk.storageWrite([{ collection: "runs", key: "endless_best", userId: ctx.userId,
        value: { score: r.score, waves: r.waves, ticks: r.ticks, seed: r.seed, char: r.char, items: r.items, record: r.record, rules_v: r.rules_v, v: v.ok, at: now },
        permissionRead: 0, permissionWrite: 0 }]);
    }
    out.rank = myRank(nk, ctx.userId);
  } else {
    var key = GHOST_POOL + r.day, old = nk.storageRead([{ collection: key, key: "run", userId: ctx.userId }]);
    if (!old.length || (old[0].value.score | 0) < r.score) {
      nk.storageWrite([{ collection: key, key: "run", userId: ctx.userId,
        value: { name: name, char: r.char, items: r.items, score: r.score, waves: r.waves, seed: r.seed, record: r.record, rules_v: r.rules_v, v: v.ok },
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

function rpcGetRanking(ctx, logger, nk, payload) {
  if (!ctx.userId) throw { message: "로그인이 필요해요", code: 16 };
  var res = nk.leaderboardRecordsList(LEADERBOARD_ENDLESS, [ctx.userId], 50, null, 0), list = res.records || [];
  var hidden = hiddenNames(nk, list.map(function (x) { return x.ownerId; }));
  var rows = list.map(function (x) {
    var m = x.metadata || {};
    return { rank: x.rank | 0, id: x.ownerId, name: hidden[x.ownerId] ? "플레이어" : cleanName(x.username || m.name), score: x.score | 0, char: m.char || "base", waves: m.waves | 0, me: x.ownerId === ctx.userId };
  });
  var mine = res.ownerRecords && res.ownerRecords.length ? res.ownerRecords[0] : null;
  return JSON.stringify({ rows: rows, me: mine ? { rank: mine.rank | 0, score: mine.score | 0 } : null });
}

function rpcGetGhosts(ctx, logger, nk, payload) {
  if (!ctx.userId) throw { message: "로그인이 필요해요", code: 16 };
  var p = {};
  try { p = JSON.parse(payload || "{}") || {}; } catch (e) { }
  var day = String(p.day || ""), rules = (p.rules_v | 0) || 1;
  if (!nearToday(day)) throw bad("날짜가 이상해요");
  if (tooMany(nk, "ghosts", ctx.userId, 60)) return JSON.stringify({ ghosts: [] });
  var want = Math.min(7, Math.max(0, p.count | 0 || 7)), all = [], cursor = "";
  for (var page = 0; page < 5; page++) {
    var res = nk.storageList(null, GHOST_POOL + day, 100, cursor || null);
    (res.objects || []).forEach(function (o) {
      // 판 규칙이 다른 버전의 기록은 똑같이 다시 돌아가지 않으므로 뺀다.
      if (o.userId !== ctx.userId && ((o.value.rules_v | 0) || 1) === rules) all.push({ id: o.userId, v: o.value });
    });
    cursor = res.cursor;
    if (!cursor) break;
  }
  for (var i = all.length - 1; i > 0; i--) { var j = Math.floor(Math.random() * (i + 1)), t = all[i]; all[i] = all[j]; all[j] = t; }
  all = all.slice(0, want);
  var hidden = hiddenNames(nk, all.map(function (g) { return g.id; }));
  return JSON.stringify({ ghosts: all.map(function (g) {
    g.v.name = hidden[g.id] ? "플레이어" : cleanName(g.v.name); g.v.id = g.id; return g.v;
  }) });
}

// ───── 신고 ─────
var REPORT_KINDS = { name: 1, cheat: 1 };
function rpcReportPlayer(ctx, logger, nk, payload) {
  requireUser(ctx, logger, nk);
  var p = {};
  try { p = JSON.parse(payload || "{}") || {}; } catch (e) { }
  var target = String(p.id || "");
  if (!/^[0-9a-f-]{36}$/.test(target) || target === ctx.userId || !REPORT_KINDS[p.kind]) throw bad("신고할 수 없어요");
  if (tooMany(nk, "report", ctx.userId, 10, 3600)) return JSON.stringify({ ok: false, busy: true });
  nk.sqlExec("INSERT INTO public.tile_reports (reporter, target, kind, name) SELECT $1::uuid, id, $3, $4 FROM public.users WHERE id = $2::uuid " +
    "ON CONFLICT (reporter, target, kind) DO NOTHING", [ctx.userId, target, String(p.kind), String(p.name || "").slice(0, 20)]);
  return JSON.stringify({ ok: true });
}

function rpcMySanction(ctx, logger, nk, payload) {
  var out = { active: activeSanction(nk, logger, ctx.userId), warnings: [], time: Date.now() };
  if (!ctx.userId) return JSON.stringify(out);
  try {
    var rows = nk.sqlQuery("SELECT id, reason, extract(epoch FROM created_at)::bigint AS at FROM public.tile_sanctions " +
      "WHERE user_id = $1::uuid AND kind = 'warn' AND lifted_at IS NULL ORDER BY id DESC LIMIT 5", [ctx.userId]);
    for (var i = 0; i < rows.length; i++) out.warnings.push({ id: Number(rows[i].id), reason: String(rows[i].reason), at: Number(rows[i].at) });
  } catch (e) { logger.warn("경고 기록을 읽지 못함: %s", String(e)); }
  return JSON.stringify(out);
}

// ───── 구글 결제(2026-12-23, 주사위 영웅전 결제 점검 12건을 처음부터 넣음) ─────
// kind: coins(코인 수) · box(랜덤 상자, 서버가 뽑음) · pass(유료 패스, tiers는 바로 오르는 단계) · skin(꾸미기).
// once: 계정에 한 번만 필요한 상품(환불했으면 다시 살 수 없음).
var PRODUCTS = {
  coins_3000: { kind: "coins", coins: 3000 }, random_box: { kind: "box" },
  pass_premium: { kind: "pass", tiers: 0 }, pass_plus: { kind: "pass", tiers: 10 },
  fx_rainbow_land: { kind: "skin", skin: "fx_rainbow_land" }, fx_coin_firework: { kind: "skin", skin: "fx_coin_firework" }
};
function parseReceipt(text) {
  try {
    var r = JSON.parse(String(text || ""));
    if (r && typeof r.json === "string") r = JSON.parse(r.json);
    if (!r || r.packageName !== PACKAGE_NAME || !PRODUCTS.hasOwnProperty(String(r.productId))) return null;
    return /^[A-Za-z0-9._-]{10,500}$/.test(String(r.purchaseToken || "")) ? r : null;
  } catch (e) { return null; }
}
function storedPurchase(nk, token) {
  var rows = nk.sqlQuery("SELECT COALESCE(user_id::text, '') AS user_id, product_id, CASE WHEN refund_time > '1971-01-01' THEN 1 ELSE 0 END AS refunded, " +
    "COALESCE(raw_response->>'purchaseState', '') AS state FROM purchase WHERE transaction_id = $1", [token]);
  return rows && rows.length ? rows[0] : null;
}
function googleProblem(raw, receipt, userId) {
  if (raw.purchaseState !== 0) return raw.purchaseState === 2 ? "pending" : "canceled";
  if (raw.productId && raw.productId !== receipt.productId) return "invalid";
  if (raw.obfuscatedExternalAccountId && raw.obfuscatedExternalAccountId !== userId) return "other";
  return "";
}
function paidWorth(nk, userId) {
  try {
    var rows = nk.sqlQuery("SELECT COALESCE(sum(CASE product WHEN 'coins_3000' THEN 3000 WHEN 'random_box' THEN 3000 ELSE 0 END), 0) AS n " +
      "FROM public.tile_grants WHERE user_id = $1::uuid AND created_at > now() - interval '2 days'", [userId]);
    return Number(rows[0].n);
  } catch (e) { return 0; }
}
// 산 것을 한 번만 만든다. 같은 영수증을 두 번 물어도(동시에 물어도) 처음 만든 것이 그대로 돌아온다.
function makeGrant(nk, userId, token, productId) {
  var p = PRODUCTS[productId], g = { kind: p.kind };
  if (p.kind === "coins") g.coins = p.coins;
  else if (p.kind === "skin") g.skin = p.skin;
  else if (p.kind === "pass") g.tiers = p.tiers;
  else if (p.kind === "box") {
    if (typeof RULESETS === "undefined") return null;
    var last = Object.keys(RULESETS).sort(function (a, b) { return a - b; }).pop(), have = { base: 1 };
    var saved = nk.storageRead([{ collection: "save", key: "main", userId: userId }]);
    ((saved.length && saved[0].value.owned) || []).forEach(function (c) { have[c] = 1; });
    var prev = nk.sqlQuery("SELECT value->>'char' AS c FROM public.tile_grants WHERE user_id = $1::uuid AND product = 'random_box'", [userId]);
    prev.forEach(function (x) { if (x.c) have[x.c] = 1; });
    var pool = Object.keys(RULESETS[last].characters).sort().filter(function (c) { return !have[c]; });
    if (pool.length) g.char = pool[parseInt(nk.uuidv4().replace(/-/g, "").slice(0, 8), 16) % pool.length];
    else { g.kind = "coins"; g.coins = 3000; }
  }
  nk.sqlExec("INSERT INTO public.tile_grants (token, user_id, product, value) VALUES ($1, $2::uuid, $3, $4::jsonb) ON CONFLICT (token) DO NOTHING",
    [token, userId, productId, JSON.stringify(g)]);
  return true;
}
var GRANT_SQL = "SELECT g.token, g.product, g.value::text AS value, extract(epoch FROM g.created_at)::bigint AS at, " +
  "CASE WHEN p.refund_time > '1971-01-01' THEN 1 ELSE 0 END AS refunded FROM public.tile_grants g JOIN purchase p ON p.transaction_id = g.token ";
function grantRow(r) {
  return { token: String(r.token), product_id: String(r.product), at: Number(r.at), refunded: Number(r.refunded) === 1, grant: JSON.parse(String(r.value)) };
}

function rpcClaimPurchase(ctx, logger, nk, payload) {
  requireUser(ctx, logger, nk);
  var receipt = null, text = "";
  try { text = String(JSON.parse(payload || "{}").receipt || ""); receipt = parseReceipt(text); } catch (e) { receipt = null; }
  if (!receipt) return JSON.stringify({ status: "invalid" });
  if (tooMany(nk, "claim", ctx.userId, 40)) return JSON.stringify({ status: "busy" });
  var token = String(receipt.purchaseToken), row = storedPurchase(nk, token);
  if (row && String(row.user_id) !== ctx.userId) return JSON.stringify({ status: "other" });
  if (row && Number(row.refunded) === 1) return JSON.stringify({ status: "refunded" });
  if (!row || String(row.state) !== "0") {
    var raw = null, environment = 0;
    try {
      var checked = nk.purchaseValidateGoogle(ctx.userId, text, false).validatedPurchases[0];
      raw = typeof checked.providerResponse === "string" ? JSON.parse(checked.providerResponse) : checked.providerResponse;
      environment = raw.purchaseType === 0 ? 1 : 2;
    } catch (error) {
      var message = String((error && error.message) || error);
      if (message.indexOf("not configured") !== -1) {
        logger.error("구글 결제 확인 열쇠가 서버에 없습니다.");
        return JSON.stringify({ status: "unconfigured" });
      }
      var match = /from Google service, status=(\d+)/.exec(message), code = match ? Number(match[1]) : 0;
      if (code === 400 || code === 404 || code === 410) return JSON.stringify({ status: "invalid" });
      logger.error("구글 결제 확인 실패(status=%d)", code);
      return JSON.stringify({ status: "retry" });
    }
    var problem = googleProblem(raw, receipt, ctx.userId);
    if (problem) {
      logger.warn("지급하지 않은 구매: %s, 상품 %s, 계정 %s", problem, receipt.productId, ctx.userId);
      return JSON.stringify({ status: problem });
    }
    nk.sqlExec("INSERT INTO purchase (user_id, store, transaction_id, product_id, purchase_time, raw_response, environment, refund_time) " +
      "VALUES ($1::uuid, 1, $2, $3, to_timestamp($4::double precision / 1000), $5::jsonb, $6, 'epoch') " +
      "ON CONFLICT (transaction_id) DO UPDATE SET raw_response = EXCLUDED.raw_response, update_time = now() WHERE purchase.user_id = EXCLUDED.user_id",
      [ctx.userId, token, receipt.productId, Number(raw.purchaseTimeMillis) || Date.now(), JSON.stringify(raw), environment]);
    row = storedPurchase(nk, token);
    if (!row) return JSON.stringify({ status: "retry" });
    if (String(row.user_id) !== ctx.userId) return JSON.stringify({ status: "other" });
  }
  // 상품은 앱이 보낸 이름이 아니라 처음 확인해 적어 둔 것을 준다.
  if (!PRODUCTS.hasOwnProperty(String(row.product_id)) || !makeGrant(nk, ctx.userId, token, String(row.product_id))) return JSON.stringify({ status: "retry" });
  var made = nk.sqlQuery(GRANT_SQL + "WHERE g.token = $1", [token]);
  return JSON.stringify({ status: "ok", item: grantRow(made[0]) });
}
// 산 것 모두(환불된 것 포함). 게임은 켤 때 이 목록으로 빠진 지급을 되살리고 환불을 거둔다.
function rpcMyGrants(ctx, logger, nk, payload) {
  requireUser(ctx, logger, nk);
  var rows = nk.sqlQuery(GRANT_SQL + "WHERE g.user_id = $1::uuid ORDER BY g.created_at DESC LIMIT 500", [ctx.userId]);
  return JSON.stringify({ items: rows.map(grantRow) });
}

function rpcPing(ctx, logger, nk, payload) {
  return JSON.stringify({ ok: true, time: Date.now(), verify: typeof replayRun === "function", shop: !!(ctx.env && ctx.env.IAP_READY) });
}

function rpcDeleteMyAccount(ctx, logger, nk, payload) {
  requireUser(ctx, logger, nk);
  nk.accountDeleteId(ctx.userId, false);
  try { nk.sqlExec("SELECT public.tile_forget($1::uuid)", [ctx.userId]); } catch (e) { logger.warn("덧기록 삭제 실패: %s", String(e)); }
  logger.info("계정 삭제: %s", ctx.userId);
  return JSON.stringify({ deleted: true });
}

function InitModule(ctx, logger, nk, initializer) {
  try {
    nk.leaderboardCreate(LEADERBOARD_ENDLESS, true, "descending", "best", null, { name: "무한 모드 최고 기록" });
  } catch (e) { logger.info("리더보드가 이미 있음: %s", e); }
  initializer.registerRpc("ping", rpcPing);
  initializer.registerRpc("delete_my_account", rpcDeleteMyAccount);
  initializer.registerRpc("submit_run", rpcSubmitRun);
  initializer.registerRpc("get_ranking", rpcGetRanking);
  initializer.registerRpc("get_ghosts", rpcGetGhosts);
  initializer.registerRpc("report_player", rpcReportPlayer);
  initializer.registerRpc("my_sanction", rpcMySanction);
  initializer.registerRpc("claim_purchase", rpcClaimPurchase);
  initializer.registerRpc("my_grants", rpcMyGrants);
  initializer.registerBeforeAuthenticateDevice(beforeAuthenticateDevice);
  initializer.registerBeforeAuthenticateGoogle(beforeAuthenticateGoogle);
  initializer.registerAfterAuthenticateGoogle(afterAuthenticateGoogle);
  initializer.registerBeforeLinkGoogle(beforeLinkGoogle);
  initializer.registerAfterLinkGoogle(afterLinkGoogle);
  initializer.registerBeforeUnlinkGoogle(blocked);
  initializer.registerBeforeLinkDevice(beforeLinkDevice);
  initializer.registerBeforeUnlinkDevice(beforeUnlinkDevice);
  initializer.registerBeforeWriteStorageObjects(beforeWriteStorage);
  initializer.registerBeforeReadStorageObjects(beforeReadStorage);
  initializer.registerRtBefore("MatchmakerAdd", beforeMatchmakerAdd);
  // 게임이 쓰지 않는 기능은 모두 닫는다.
  initializer.registerBeforeListStorageObjects(blocked);
  initializer.registerBeforeDeleteStorageObjects(blocked);
  initializer.registerBeforeAuthenticateCustom(blocked);
  initializer.registerBeforeAuthenticateEmail(blocked);
  initializer.registerBeforeAuthenticateFacebook(blocked);
  initializer.registerBeforeAuthenticateApple(blocked);
  initializer.registerBeforeAuthenticateSteam(blocked);
  initializer.registerBeforeLinkCustom(blocked);
  initializer.registerBeforeLinkEmail(blocked);
  initializer.registerBeforeUpdateAccount(blocked);
  initializer.registerBeforeDeleteAccount(blocked);
  initializer.registerBeforeGetUsers(blocked);
  initializer.registerBeforeAddFriends(blocked);
  initializer.registerBeforeCreateGroup(blocked);
  initializer.registerBeforeJoinGroup(blocked);
  initializer.registerBeforeWriteLeaderboardRecord(blocked);
  initializer.registerBeforeDeleteLeaderboardRecord(blocked);
  initializer.registerBeforeListLeaderboardRecords(blocked);
  initializer.registerBeforeListMatches(blocked);
  initializer.registerBeforeValidatePurchaseGoogle(blocked);
  initializer.registerRtBefore("ChannelJoin", blockedRt);
  initializer.registerRtBefore("ChannelMessageSend", blockedRt);
  initializer.registerRtBefore("MatchCreate", blockedRt);
  initializer.registerRtBefore("PartyCreate", blockedRt);
  initializer.registerRtBefore("StatusFollow", blockedRt);
  initializer.registerRtBefore("StatusUpdate", blockedRt);
  logger.info("무한의 발판 모듈 시작(판 검증 %s)", typeof replayRun === "function" ? "켜짐" : "꺼짐");
}
