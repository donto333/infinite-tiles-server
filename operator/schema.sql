-- 무한의 발판 운영 표(2026-12-23). operator-init이 켜질 때마다 돌린다. 여러 번 돌려도 같다.
BEGIN;
CREATE TABLE IF NOT EXISTS public.tile_flags (
    id bigserial PRIMARY KEY, user_id uuid NOT NULL, kind text NOT NULL, detail jsonb NOT NULL DEFAULT '{}',
    created_at timestamptz NOT NULL DEFAULT now(), reviewed boolean NOT NULL DEFAULT false);
CREATE INDEX IF NOT EXISTS tile_flags_user ON public.tile_flags (user_id, id DESC);
CREATE UNIQUE INDEX IF NOT EXISTS tile_flags_open ON public.tile_flags (user_id, kind) WHERE NOT reviewed;
CREATE TABLE IF NOT EXISTS public.tile_flag_exempt (user_id uuid PRIMARY KEY, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS public.tile_days (user_id uuid NOT NULL, day text NOT NULL, start bigint NOT NULL, PRIMARY KEY (user_id, day));
CREATE TABLE IF NOT EXISTS public.tile_hidden_names (user_id uuid PRIMARY KEY, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS public.tile_reports (
    id bigserial PRIMARY KEY, reporter uuid NOT NULL, target uuid NOT NULL, kind text NOT NULL, name text NOT NULL DEFAULT '',
    created_at timestamptz NOT NULL DEFAULT now(), reviewed boolean NOT NULL DEFAULT false, UNIQUE (reporter, target, kind));
CREATE TABLE IF NOT EXISTS public.tile_sanctions (
    id bigserial PRIMARY KEY, user_id uuid NOT NULL, kind text NOT NULL CHECK (kind IN ('warn', 'suspend', 'ban')),
    reason text NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 300), until timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(), lifted_at timestamptz, CHECK ((kind = 'suspend') = (until IS NOT NULL)));
CREATE INDEX IF NOT EXISTS tile_sanctions_user ON public.tile_sanctions (user_id, id DESC);
-- 산 것(결제). 구매 표(purchase)에 처음 적힌 계정에게 한 번만 만들어진다. 계정을 지워도 환불 확인을 위해 남긴다.
CREATE TABLE IF NOT EXISTS public.tile_grants (
    token text PRIMARY KEY, user_id uuid NOT NULL, product text NOT NULL, value jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS tile_grants_user ON public.tile_grants (user_id, created_at DESC);
CREATE TABLE IF NOT EXISTS public.tile_metrics (
    at timestamptz PRIMARY KEY, cpu real, memory real, disk real, sessions integer, db_mb real);
CREATE TABLE IF NOT EXISTS public.tile_logins (ip text PRIMARY KEY, first_at timestamptz NOT NULL DEFAULT now(), last_at timestamptz NOT NULL DEFAULT now());

-- 같은 계정·같은 종류의 확인 안 한 기록은 한 줄로 모으고 횟수만 올린다.
CREATE OR REPLACE FUNCTION public.tile_add_flag(target uuid, flag_kind text, flag_detail jsonb)
RETURNS void LANGUAGE sql SET search_path = pg_catalog, pg_temp AS $$
    INSERT INTO public.tile_flags AS f (user_id, kind, detail)
    SELECT target, flag_kind, flag_detail WHERE NOT EXISTS (SELECT 1 FROM public.tile_flag_exempt e WHERE e.user_id = target)
    ON CONFLICT (user_id, kind) WHERE NOT reviewed DO UPDATE
        SET detail = EXCLUDED.detail || jsonb_build_object('repeat', COALESCE((f.detail->>'repeat')::int, 1) + 1), created_at = now()
$$;
CREATE OR REPLACE FUNCTION public.tile_day_start(target uuid, today text, worth bigint)
RETURNS bigint LANGUAGE sql SET search_path = pg_catalog, pg_temp AS $$
    INSERT INTO public.tile_days AS d (user_id, day, start) VALUES (target, today, worth)
    ON CONFLICT (user_id, day) DO UPDATE SET start = d.start RETURNING start
$$;
-- 계정 삭제: 제재·결제 기록만 남기고 나머지 덧기록을 지운다.
CREATE OR REPLACE FUNCTION public.tile_forget(target uuid)
RETURNS void LANGUAGE sql SET search_path = pg_catalog, pg_temp AS $$
    DELETE FROM public.tile_flags WHERE user_id = target;
    DELETE FROM public.tile_flag_exempt WHERE user_id = target;
    DELETE FROM public.tile_days WHERE user_id = target;
    DELETE FROM public.tile_hidden_names WHERE user_id = target;
    DELETE FROM public.tile_reports WHERE target = tile_forget.target OR reporter = tile_forget.target;
$$;

-- 콘솔은 필요한 것만 보고, 정해진 칸만 고칠 수 있는 제한된 계정을 쓴다.
CREATE OR REPLACE VIEW public.tile_players WITH (security_barrier = true) AS
SELECT u.id::text AS id, left(s.value->>'nickname', 20) AS nickname, u.create_time AS created_at, s.update_time AS saved_at,
       (s.value->>'wallet')::numeric AS wallet, (s.value->>'level')::numeric AS level, (s.value->>'best')::numeric AS best,
       CASE WHEN jsonb_typeof(s.value->'owned') = 'array' THEN jsonb_array_length(s.value->'owned') END AS owned,
       (SELECT r.score FROM public.leaderboard_record r WHERE r.leaderboard_id = 'endless_best' AND r.owner_id = u.id LIMIT 1) AS ranked,
       EXISTS (SELECT 1 FROM public.tile_hidden_names h WHERE h.user_id = u.id) AS hidden,
       EXISTS (SELECT 1 FROM public.tile_flag_exempt e WHERE e.user_id = u.id) AS exempt,
       (SELECT count(*) FROM public.tile_grants g WHERE g.user_id = u.id) AS purchases,
       (SELECT x.kind FROM public.tile_sanctions x WHERE x.user_id = u.id AND x.lifted_at IS NULL AND x.kind <> 'warn'
          AND (x.until IS NULL OR x.until > now()) ORDER BY x.id DESC LIMIT 1) AS sanction
FROM public.users u LEFT JOIN public.storage s ON s.user_id = u.id AND s.collection = 'save' AND s.key = 'main'
WHERE u.id <> '00000000-0000-0000-0000-000000000000';
CREATE OR REPLACE FUNCTION public.tile_drop_rank(target uuid)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE n integer;
BEGIN
    DELETE FROM public.storage WHERE user_id = target AND ((collection = 'runs' AND key = 'endless_best') OR collection LIKE 'ghost\_%');
    DELETE FROM public.leaderboard_record WHERE leaderboard_id = 'endless_best' AND owner_id = target;
    GET DIAGNOSTICS n = ROW_COUNT;
    RETURN n;
END $$;
CREATE OR REPLACE FUNCTION public.tile_db_mb() RETURNS real LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS
$$ SELECT (pg_database_size(current_database()) / 1048576.0)::real $$;

-- 보관 기간이 지난 것 지우기(하루 한 번, 콘솔이 부른다). 기간은 개인정보처리방침(web/privacy.html)과 같아야 한다.
-- 2년 동안 저장이 없는 계정(산 것이 있으면 5년), 확인한 이상 기록·신고 1년, 끝난 제재 3년, 결제 기록 5년, 지난 고스트 3일.
CREATE OR REPLACE FUNCTION public.tile_cleanup()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE old uuid[];
BEGIN
    DELETE FROM public.storage WHERE collection LIKE 'ghost\_%' AND update_time < now() - interval '3 days';
    DELETE FROM public.tile_days WHERE day < to_char(now() - interval '40 days', 'YYYY-MM-DD');
    DELETE FROM public.tile_flags WHERE reviewed AND created_at < now() - interval '1 year';
    DELETE FROM public.tile_reports WHERE reviewed AND created_at < now() - interval '1 year';
    DELETE FROM public.tile_logins WHERE last_at < now() - interval '1 year';
    DELETE FROM public.tile_sanctions WHERE kind <> 'ban' AND COALESCE(until, created_at) < now() - interval '3 years';
    SELECT array_agg(u.id) INTO old FROM public.users u
     WHERE u.id <> '00000000-0000-0000-0000-000000000000' AND u.create_time < now() - interval '2 years'
       AND NOT EXISTS (SELECT 1 FROM public.storage s WHERE s.user_id = u.id AND s.update_time >= now() - interval '2 years')
       AND NOT EXISTS (SELECT 1 FROM public.tile_grants g WHERE g.user_id = u.id AND g.created_at >= now() - interval '5 years');
    IF old IS NOT NULL THEN
        PERFORM public.tile_forget(x) FROM unnest(old) AS x;
        DELETE FROM public.leaderboard_record WHERE owner_id = ANY (old);
        DELETE FROM public.users WHERE id = ANY (old);
    END IF;
    DELETE FROM public.tile_grants WHERE created_at < now() - interval '5 years';
    RETURN COALESCE(array_length(old, 1), 0);
END $$;

DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tile_operator') THEN CREATE ROLE tile_operator LOGIN; END IF; END $$;
ALTER ROLE tile_operator WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE CONNECTION LIMIT 10 PASSWORD :'operator_password';
REVOKE ALL ON FUNCTION public.tile_drop_rank(uuid), public.tile_add_flag(uuid, text, jsonb), public.tile_day_start(uuid, text, bigint), public.tile_forget(uuid), public.tile_cleanup() FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO tile_operator;
GRANT SELECT ON public.tile_players, public.tile_flags, public.tile_reports, public.tile_sanctions, public.tile_grants, public.tile_metrics, public.tile_hidden_names, public.tile_logins TO tile_operator;
GRANT UPDATE (reviewed) ON public.tile_flags, public.tile_reports TO tile_operator;
GRANT INSERT (user_id, kind, reason, until), UPDATE (lifted_at) ON public.tile_sanctions TO tile_operator;
GRANT INSERT, DELETE ON public.tile_hidden_names, public.tile_flag_exempt, public.tile_metrics TO tile_operator;
GRANT SELECT ON public.tile_flag_exempt TO tile_operator;
GRANT INSERT, UPDATE ON public.tile_logins TO tile_operator;
GRANT USAGE ON SEQUENCE public.tile_sanctions_id_seq TO tile_operator;
GRANT EXECUTE ON FUNCTION public.tile_drop_rank(uuid), public.tile_db_mb(), public.tile_cleanup() TO tile_operator;
COMMIT;
