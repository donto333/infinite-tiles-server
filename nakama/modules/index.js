// © 2026 시랑AI(SiRang AI) — 「무한의 발판」 서버 모듈. 무단 복제 금지.
// 1단계(2026-12-22): 기록 저장(저장소 save/main은 게임이 직접 씀)과 서버 상태 확인만.
// 다음 단계에서 판 기록 검증(RunRules 자바스크립트판)·랭킹·오늘의 바닥 고스트·팀전 매치를 더한다.

var LEADERBOARD_ENDLESS = "endless_best";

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
  logger.info("무한의 발판 모듈 시작");
}

