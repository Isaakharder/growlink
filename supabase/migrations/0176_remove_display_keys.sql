-- Migration 0176: Remove the display-key integration added by 0174.
--
-- 0174 added organization_display_keys and quality_display_summary() for one
-- TV display application, which has been retired. The server endpoint and the
-- key management routes that used them are removed in the same change, so
-- nothing reads either object. 0174 itself stays in the migration history;
-- this migration removes what it created.
--
-- Not touched: quality_checks, quality_employees and every other Quality
-- Control table, function and row.
--
-- Rollback: re-run 0174_display_keys.sql (it is idempotent). Removed keys are
-- not restored; issue new ones.

drop function if exists public.quality_display_summary(uuid, date, date);
drop table if exists public.organization_display_keys;

do $$
begin
  if to_regclass('public.organization_display_keys') is not null then
    raise exception '0176: organization_display_keys still exists';
  end if;
  if exists (select 1 from pg_proc where proname = 'quality_display_summary' and pronamespace = 'public'::regnamespace) then
    raise exception '0176: quality_display_summary still exists';
  end if;
  if to_regclass('public.quality_checks') is null or to_regclass('public.quality_employees') is null then
    raise exception '0176: quality tables missing';
  end if;
end $$;
