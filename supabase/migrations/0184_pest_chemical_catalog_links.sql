-- 0184: link existing Pest Control chemicals to the published catalog (A3d).
--
-- An organization's chemicals (pest_chemicals) stay exactly as they are: this
-- migration and everything it adds never write pest_chemicals, jobs, spray
-- records, mixes or stock. A person links a chemical to a published crop
-- protection product after comparing the two side by side; nothing is
-- matched, linked, merged or deleted automatically.
--
--   pest_chemical_catalog_links         one row per chemical once it has been
--                                       linked: the product, the organization's
--                                       own product row (0181), the version
--                                       compared when linking and, optionally,
--                                       one of that version's packages. Unlinking
--                                       clears the product; the row and its
--                                       version counter stay. Several chemicals
--                                       may link to one product: they share the
--                                       organization's single product row and
--                                       each keeps its own stock.
--   pest_chemical_catalog_link_events   append-only history: linked, relinked,
--                                       updated (same product, new version or
--                                       package), unlinked, requested; the
--                                       before and after, the version involved,
--                                       how the registration numbers compared,
--                                       the reason, the chemical as it was, and
--                                       who.
--   pest_chemical_catalog_requests      which catalog requests (0182) were made
--                                       for which chemical, so a second request
--                                       isn't made while one is open.
--
-- Rules the writers enforce:
--   - the person is a member of the organization, and the chemical belongs to
--     it (the server also requires pest:edit and ipm:edit);
--   - only a published crop protection product can be linked, and only to the
--     version the person compared (a newer one must be reviewed first);
--   - linking, enabling the product for the organization and acknowledging
--     its version are separate, explicit choices: a product that isn't enabled
--     is enabled only when asked (0181's input_catalog_enable, which reuses an
--     existing row and keeps its settings), and a version is acknowledged
--     only when asked (input_catalog_acknowledge); never automatically;
--   - a package, when chosen, must be one of the compared version's packages;
--     no package or supplier is needed, and the chemical's stock unit is never
--     taken as a package size;
--   - when both registration numbers are known and differ, a reason of at
--     least 10 characters is required; linking to a different product or
--     removing a link needs a reason too; nothing is inferred from a missing
--     legacy value;
--   - every change names the link version it was based on, so concurrent or
--     stale edits are refused.
--
-- A link never changes whether a chemical can be planned (pest_chemicals.active,
-- 0183): a suspended, cancelled or archived product doesn't become available
-- for new applications because a chemical is linked to it. Suggestions are
-- computed when read and never stored or applied.
--
-- Like 0179–0183: RLS on, no policies; customers hold nothing; service_role
-- may only SELECT; changes only through the SECURITY DEFINER writers.
--
-- Rollback (only before any chemical is linked): drop the functions, then the
-- three tables.

begin;

-- ── tables ───────────────────────────────────────────────────────────────────
create table if not exists public.pest_chemical_catalog_links (
  id                       uuid primary key default gen_random_uuid(),
  organization_id          uuid not null references public.organizations(id) on delete restrict,
  chemical_id              uuid not null,
  product_id               uuid references public.input_products(id) on delete restrict,
  organization_product_id  uuid,
  linked_version_id        uuid,
  package_key              uuid,
  version                  integer not null default 1 check (version >= 1),
  created_by               uuid not null,
  created_at               timestamptz not null default now(),
  updated_by               uuid not null,
  updated_at               timestamptz not null default now(),
  constraint pest_chemical_catalog_links_once unique (chemical_id),
  constraint pest_chemical_catalog_links_chemical_fkey foreign key (chemical_id, organization_id)
    references public.pest_chemicals (id, organization_id) on delete restrict,
  constraint pest_chemical_catalog_links_org_product_fkey foreign key (organization_product_id, organization_id, product_id)
    references public.organization_input_products (id, organization_id, product_id) on delete restrict,
  constraint pest_chemical_catalog_links_version_fkey foreign key (linked_version_id, product_id)
    references public.input_product_versions (id, product_id) on delete restrict,
  constraint pest_chemical_catalog_links_together check (
    (product_id is null) = (organization_product_id is null) and (product_id is null) = (linked_version_id is null)
    and (package_key is null or product_id is not null))
);
create index if not exists pest_chemical_catalog_links_org_idx on public.pest_chemical_catalog_links (organization_id);
create index if not exists pest_chemical_catalog_links_product_idx on public.pest_chemical_catalog_links (product_id) where product_id is not null;

create table if not exists public.pest_chemical_catalog_link_events (
  id                    uuid primary key default gen_random_uuid(),
  seq                   bigint generated always as identity,
  organization_id       uuid not null references public.organizations(id) on delete restrict,
  chemical_id           uuid not null,
  action                text not null check (action in ('linked', 'relinked', 'updated', 'unlinked', 'requested')),
  product_id            uuid references public.input_products(id) on delete restrict,
  version_id            uuid,
  package_key           uuid,
  previous_product_id   uuid references public.input_products(id) on delete restrict,
  previous_version_id   uuid,
  previous_package_key  uuid,
  registration_match    text check (registration_match in ('match', 'conflict', 'legacy_missing', 'catalog_missing')),
  reason                text check (char_length(reason) <= 1000),
  chemical_snapshot     jsonb not null,
  details               jsonb not null default '{}',
  actor_user_id         uuid not null,
  actor_name            text not null check (char_length(actor_name) between 1 and 200),
  created_at            timestamptz not null default clock_timestamp(),
  constraint pest_chemical_catalog_link_events_chemical_fkey foreign key (chemical_id, organization_id)
    references public.pest_chemicals (id, organization_id) on delete restrict,
  constraint pest_chemical_catalog_link_events_version_fkey foreign key (version_id, product_id)
    references public.input_product_versions (id, product_id) on delete restrict,
  constraint pest_chemical_catalog_link_events_previous_version_fkey foreign key (previous_version_id, previous_product_id)
    references public.input_product_versions (id, product_id) on delete restrict
);
create index if not exists pest_chemical_catalog_link_events_chemical_idx
  on public.pest_chemical_catalog_link_events (organization_id, chemical_id, seq);

create table if not exists public.pest_chemical_catalog_requests (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations(id) on delete restrict,
  chemical_id      uuid not null,
  request_id       uuid not null unique,
  created_by       uuid not null,
  created_at       timestamptz not null default clock_timestamp(),
  constraint pest_chemical_catalog_requests_chemical_fkey foreign key (chemical_id, organization_id)
    references public.pest_chemicals (id, organization_id) on delete restrict,
  constraint pest_chemical_catalog_requests_request_fkey foreign key (request_id, organization_id)
    references public.organization_input_requests (id, organization_id) on delete restrict
);
create index if not exists pest_chemical_catalog_requests_chemical_idx on public.pest_chemical_catalog_requests (organization_id, chemical_id);

do $$
declare
  t text;
begin
  foreach t in array array['pest_chemical_catalog_links', 'pest_chemical_catalog_link_events', 'pest_chemical_catalog_requests'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from public, anon, authenticated, service_role', t);
    execute format('grant select on table public.%I to service_role', t);
  end loop;
end $$;

-- ── protections ──────────────────────────────────────────────────────────────

-- A link row stays with its chemical and organization and is never deleted.
create or replace function public.pest_chemical_catalog_links_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Chemical links are kept: unlink instead.' using errcode = '42501';
  end if;
  if (new.id, new.organization_id, new.chemical_id, new.created_by, new.created_at)
     is distinct from (old.id, old.organization_id, old.chemical_id, old.created_by, old.created_at) then
    raise exception 'A chemical link can''t move to another chemical or organization.' using errcode = '42501';
  end if;
  return new;
end;
$$;
drop trigger if exists pest_chemical_catalog_links_guard on public.pest_chemical_catalog_links;
create trigger pest_chemical_catalog_links_guard before update or delete on public.pest_chemical_catalog_links
  for each row execute function public.pest_chemical_catalog_links_guard();

create or replace function public.pest_chemical_catalog_history_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  raise exception 'Chemical link history can''t be changed or deleted.' using errcode = '42501';
end;
$$;
drop trigger if exists pest_chemical_catalog_link_events_no_update on public.pest_chemical_catalog_link_events;
create trigger pest_chemical_catalog_link_events_no_update before update or delete on public.pest_chemical_catalog_link_events
  for each row execute function public.pest_chemical_catalog_history_guard();
drop trigger if exists pest_chemical_catalog_requests_no_update on public.pest_chemical_catalog_requests;
create trigger pest_chemical_catalog_requests_no_update before update or delete on public.pest_chemical_catalog_requests
  for each row execute function public.pest_chemical_catalog_history_guard();

do $$
declare
  t text;
begin
  foreach t in array array['pest_chemical_catalog_links', 'pest_chemical_catalog_link_events', 'pest_chemical_catalog_requests'] loop
    execute format('drop trigger if exists %I on public.%I', t || '_no_truncate', t);
    execute format('create trigger %I before truncate on public.%I for each statement execute function public.prevent_history_truncate()', t || '_no_truncate', t);
  end loop;
end $$;

-- ── read helpers ─────────────────────────────────────────────────────────────

-- The legacy chemical as recorded in Pest Control, exactly (no inference).
create or replace function public.pest_chemical_legacy_json(c public.pest_chemicals)
returns jsonb
language sql
stable
set search_path = public
as $$
  select jsonb_build_object(
    'id', c.id, 'name', c.name, 'active', c.active, 'chemicalType', c.chemical_type, 'chemicalGroup', c.chemical_group,
    'activeIngredients', c.active_ingredients, 'registrationNumber', c.registration_number,
    'inventoryQty', c.inventory_qty, 'inventoryUnit', c.inventory_unit, 'phi', c.phi, 'rei', c.rei,
    'hasLabel', c.label_pdf_path is not null);
$$;

-- How a chemical's registration number compares with a version's
-- registrations: match, conflict (both known, none equal), legacy_missing or
-- catalog_missing. Numbers compare normalized (0179).
create or replace function public.pest_chemical_registration_match(p_legacy text, p_version_id uuid)
returns text
language sql
stable
set search_path = public
as $$
  select case
    when public.input_normalize_registration(p_legacy) is null then 'legacy_missing'
    when not exists (select 1 from public.input_version_registrations vr where vr.version_id = p_version_id) then 'catalog_missing'
    when exists (select 1 from public.input_version_registrations vr join public.input_registrations r on r.id = vr.registration_id
                  where vr.version_id = p_version_id and r.normalized_number = public.input_normalize_registration(p_legacy)) then 'match'
    else 'conflict'
  end;
$$;

-- Whether a version is registered for use: false when it has registrations
-- and none is 'registered' (all suspended, cancelled, discontinued or unknown).
create or replace function public.pest_chemical_version_registered(p_version_id uuid)
returns boolean
language sql
stable
set search_path = public
as $$
  select not exists (select 1 from public.input_version_registrations vr where vr.version_id = p_version_id)
      or exists (select 1 from public.input_version_registrations vr
                  where vr.version_id = p_version_id and vr.registration_status = 'registered');
$$;

-- A product as a link candidate for one chemical: the published version for
-- comparison, how the registration numbers compare, whether it is registered,
-- and the organization's own settings for it (enabled, acknowledged version).
create or replace function public.pest_chemical_candidate_json(p_org uuid, c public.pest_chemicals, p_product_id uuid,
                                                               p_signals text[], p_score integer)
returns jsonb
language sql
stable
set search_path = public
as $$
  select jsonb_build_object(
    'productId', p.id, 'status', p.status, 'library', p.library, 'score', p_score, 'signals', to_jsonb(coalesce(p_signals, '{}')),
    'registrationMatch', public.pest_chemical_registration_match(c.registration_number, p.published_version_id),
    'registered', public.pest_chemical_version_registered(p.published_version_id),
    'version', public.input_catalog_version_json(p.published_version_id),
    'mine', case when o.id is null then null else jsonb_build_object(
              'status', o.status, 'version', o.version, 'acknowledgedVersionId', o.acknowledged_version_id,
              'acknowledgedVersionNumber', (select version_number from public.input_product_versions where id = o.acknowledged_version_id)) end,
    'linkedChemicals', (select count(*) from public.pest_chemical_catalog_links l
                         where l.organization_id = p_org and l.product_id = p.id and l.chemical_id <> c.id))
  from public.input_products p
  left join public.organization_input_products o on o.organization_id = p_org and o.product_id = p.id
  where p.id = p_product_id and p.published_version_id is not null;
$$;

-- Suggested products for one chemical, strongest first (at most 10). Signals:
--   registration  the chemical's registration number is one of the product's (strongest; never enough on its own)
--   requested     a request made for this chemical was resolved with this product
--   name          the chemical's name equals the product's trade name or an alternate name
--   name_partial  one name starts with the other
--   active        an active ingredient's name appears in the chemical's active ingredients (a hint only)
-- Only published crop protection products are suggested. The chemical has no
-- manufacturer field, so the manufacturer is shown for comparison only.
create or replace function public.pest_chemical_suggestions(p_org uuid, c public.pest_chemicals)
returns jsonb
language sql
stable
set search_path = public
as $$
  with legacy as (
    select public.input_normalize_registration(c.registration_number) as reg,
           public.input_normalize_name(c.name) as name,
           public.input_normalize_name(c.active_ingredients) as actives
  ),
  products as (
    select p.id, p.published_version_id as vid, v.trade_name
      from public.input_products p join public.input_product_versions v on v.id = p.published_version_id
     where p.status = 'published' and p.library = 'crop_protection'
  ),
  signals as (
    select pr.id, pr.trade_name, array_remove(array[
      case when l.reg is not null and exists (
             select 1 from public.input_version_registrations vr join public.input_registrations r on r.id = vr.registration_id
              where vr.version_id = pr.vid and r.normalized_number = l.reg) then 'registration' end,
      case when exists (
             select 1 from public.pest_chemical_catalog_requests q join public.organization_input_requests ir on ir.id = q.request_id
              where q.organization_id = p_org and q.chemical_id = c.id and ir.linked_product_id = pr.id
                and ir.status in ('added', 'already_available')) then 'requested' end,
      case when l.name <> '' and (l.name = public.input_normalize_name(pr.trade_name)
             or exists (select 1 from public.input_version_names n where n.version_id = pr.vid and public.input_normalize_name(n.name) = l.name))
           then 'name' end,
      case when l.name <> '' and l.name <> public.input_normalize_name(pr.trade_name)
             and least(char_length(l.name), char_length(public.input_normalize_name(pr.trade_name))) >= 4
             and (l.name like public.input_normalize_name(pr.trade_name) || '%' or public.input_normalize_name(pr.trade_name) like l.name || '%')
           then 'name_partial' end,
      case when l.actives <> '' and exists (
             select 1 from public.input_version_actives a
              where a.version_id = pr.vid and char_length(public.input_normalize_name(a.ingredient_name)) >= 5
                and position(public.input_normalize_name(a.ingredient_name) in l.actives) > 0) then 'active' end
    ], null) as found
      from products pr cross join legacy l
  ),
  scored as (
    select s.id, s.trade_name,
           case when 'name' = any (s.found) then array_remove(s.found, 'name_partial') else s.found end as found,
           (case when 'registration' = any (s.found) then 100 else 0 end
          + case when 'requested' = any (s.found) then 80 else 0 end
          + case when 'name' = any (s.found) then 50 else 0 end
          + case when 'name_partial' = any (s.found) and not 'name' = any (s.found) then 30 else 0 end
          + case when 'active' = any (s.found) then 20 else 0 end) as score
      from signals s
     where cardinality(s.found) > 0
     order by 4 desc, lower(s.trade_name), s.id
     limit 10
  )
  select coalesce(jsonb_agg(public.pest_chemical_candidate_json(p_org, c, s.id, s.found, s.score) order by s.score desc, lower(s.trade_name), s.id), '[]')
    from scored s;
$$;

-- An open request for this chemical: one made for it here, or another open
-- chemical request of the organization with the same registration number.
create or replace function public.pest_chemical_open_request(p_org uuid, c public.pest_chemicals)
returns jsonb
language sql
stable
set search_path = public
as $$
  select jsonb_build_object('id', r.id, 'status', r.status, 'subject', r.subject, 'createdAt', r.created_at,
                            'madeForChemical', exists (select 1 from public.pest_chemical_catalog_requests q where q.request_id = r.id and q.chemical_id = c.id))
    from public.organization_input_requests r
   where r.organization_id = p_org and public.input_request_is_open(r.status)
     and (exists (select 1 from public.pest_chemical_catalog_requests q where q.request_id = r.id and q.chemical_id = c.id)
          or (r.kind = 'chemical' and public.input_normalize_registration(c.registration_number) is not null
              and public.input_normalize_registration(r.registration_number) = public.input_normalize_registration(c.registration_number)))
   order by r.created_at, r.id
   limit 1;
$$;

-- A chemical's current link, for reads; null when it isn't linked.
create or replace function public.pest_chemical_link_json(l public.pest_chemical_catalog_links)
returns jsonb
language sql
stable
set search_path = public
as $$
  select case when l.product_id is null then null else jsonb_build_object(
    'productId', l.product_id, 'productStatus', p.status,
    'tradeName', lv.trade_name, 'linkedVersionId', l.linked_version_id, 'linkedVersionNumber', lv.version_number,
    'currentVersionId', p.published_version_id,
    'currentVersionNumber', (select version_number from public.input_product_versions where id = p.published_version_id),
    'newerVersion', p.published_version_id is distinct from l.linked_version_id,
    'registered', public.pest_chemical_version_registered(p.published_version_id),
    'packageKey', l.package_key,
    'package', (select jsonb_build_object('sizeValue', k.size_value, 'sizeUnit', k.size_unit, 'containerType', k.container_type)
                  from public.input_version_packages k where k.version_id = l.linked_version_id and k.package_key = l.package_key),
    'packageInCurrentVersion', l.package_key is null or exists (select 1 from public.input_version_packages k
                                 where k.version_id = p.published_version_id and k.package_key = l.package_key),
    'organizationProductStatus', o.status,
    'linkedAt', l.updated_at) end
  from public.input_products p
  join public.input_product_versions lv on lv.id = l.linked_version_id
  left join public.organization_input_products o on o.id = l.organization_product_id
  where p.id = l.product_id;
$$;

-- ── reads ────────────────────────────────────────────────────────────────────

-- Every chemical of the organization with its link status and a progress
-- summary. Status: linked, suggested (not linked, at least one suggestion),
-- requested (not linked, no suggestion, an open request), not_in_catalog.
create or replace function public.pest_chemical_links_overview(p_org uuid)
returns jsonb
language sql
stable
set search_path = public
as $$
  with items as (
    select c.id, c.name,
           public.pest_chemical_legacy_json(c) as chemical,
           l.version as link_version,
           case when l.id is null then null else public.pest_chemical_link_json(l) end as link,
           case when l.product_id is null then public.pest_chemical_suggestions(p_org, c) else '[]'::jsonb end as suggestions,
           case when l.product_id is null then public.pest_chemical_open_request(p_org, c) end as open_request
      from public.pest_chemicals c
      left join public.pest_chemical_catalog_links l on l.chemical_id = c.id and l.organization_id = p_org
     where c.organization_id = p_org
  ),
  classified as (
    select i.*, case when i.link is not null then 'linked'
                     when jsonb_array_length(i.suggestions) > 0 then 'suggested'
                     when i.open_request is not null then 'requested'
                     else 'not_in_catalog' end as status
      from items i
  )
  select jsonb_build_object(
    'progress', jsonb_build_object(
      'total', (select count(*) from classified),
      'linked', (select count(*) from classified where status = 'linked'),
      'suggested', (select count(*) from classified where status = 'suggested'),
      'requested', (select count(*) from classified where status = 'requested'),
      'notInCatalog', (select count(*) from classified where status = 'not_in_catalog')),
    'items', (select coalesce(jsonb_agg(jsonb_build_object(
                'chemical', x.chemical, 'status', x.status, 'linkVersion', x.link_version, 'link', x.link,
                'suggestionCount', jsonb_array_length(x.suggestions),
                'topSuggestion', case when jsonb_array_length(x.suggestions) = 0 then null else jsonb_build_object(
                    'productId', x.suggestions->0->>'productId', 'tradeName', x.suggestions->0->'version'->>'tradeName',
                    'signals', x.suggestions->0->'signals', 'registrationMatch', x.suggestions->0->>'registrationMatch') end,
                'openRequest', x.open_request) order by lower(x.name), x.id), '[]')
                from classified x)
  );
$$;

-- One chemical: the legacy record, its link, suggestions to compare, an
-- extra product the person picked from the catalog (p_candidate), requests
-- and the full link history. Null when the chemical isn't the organization's.
create or replace function public.pest_chemical_link_detail(p_org uuid, p_chemical uuid, p_candidate uuid)
returns jsonb
language sql
stable
set search_path = public
as $$
  select jsonb_build_object(
    'chemical', public.pest_chemical_legacy_json(c),
    'linkVersion', l.version,
    'link', case when l.id is null then null else public.pest_chemical_link_json(l) end,
    'linked', case when l.product_id is null then null
                   else public.pest_chemical_candidate_json(p_org, c, l.product_id, '{}', null) end,
    'suggestions', public.pest_chemical_suggestions(p_org, c),
    'candidate', case when p_candidate is null then null
                      else (select public.pest_chemical_candidate_json(p_org, c, p.id, '{}', null)
                              from public.input_products p
                             where p.id = p_candidate and p.status = 'published' and p.library = 'crop_protection') end,
    'openRequest', public.pest_chemical_open_request(p_org, c),
    'requests', (select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'status', r.status, 'subject', r.subject,
                   'createdAt', r.created_at, 'linkedProductId', case when r.status in ('added', 'already_available') then r.linked_product_id end)
                   order by r.created_at desc), '[]')
                   from public.pest_chemical_catalog_requests q join public.organization_input_requests r on r.id = q.request_id
                  where q.organization_id = p_org and q.chemical_id = c.id),
    'history', (select coalesce(jsonb_agg(jsonb_build_object(
                  'action', e.action, 'productId', e.product_id,
                  'tradeName', (select trade_name from public.input_product_versions where id = e.version_id),
                  'versionNumber', (select version_number from public.input_product_versions where id = e.version_id),
                  'packageKey', e.package_key,
                  'previousTradeName', (select trade_name from public.input_product_versions where id = e.previous_version_id),
                  'previousVersionNumber', (select version_number from public.input_product_versions where id = e.previous_version_id),
                  'previousPackageKey', e.previous_package_key,
                  'registrationMatch', e.registration_match, 'reason', e.reason, 'details', e.details,
                  'actorName', e.actor_name, 'createdAt', e.created_at) order by e.seq desc), '[]')
                  from public.pest_chemical_catalog_link_events e
                 where e.organization_id = p_org and e.chemical_id = c.id)
  )
  from public.pest_chemicals c
  left join public.pest_chemical_catalog_links l on l.chemical_id = c.id and l.organization_id = p_org
  where c.id = p_chemical and c.organization_id = p_org;
$$;

-- ── writers ──────────────────────────────────────────────────────────────────

-- Locks the chemical's link (creating nothing) and returns its row, after
-- checking the person, the chemical and the expected link version (null when
-- the chemical has never been linked).
create or replace function public.pest_chemical_link_lock(p_org uuid, p_actor uuid, p_chemical uuid, p_expected_version integer,
                                                          out c public.pest_chemicals, out l public.pest_chemical_catalog_links)
language plpgsql
set search_path = public
as $$
begin
  perform public.input_catalog_check_member(p_org, p_actor);
  perform pg_advisory_xact_lock(hashtext('pest_chemical_catalog:' || coalesce(p_chemical::text, '')));
  select * into c from public.pest_chemicals where id = p_chemical and organization_id = p_org for share;
  if not found then
    raise exception 'Not found: this chemical isn''t in your inventory.' using errcode = 'P0001';
  end if;
  select * into l from public.pest_chemical_catalog_links where chemical_id = p_chemical and organization_id = p_org for update;
  if p_expected_version is distinct from l.version then
    raise exception 'This chemical''s link changed since you loaded it.' using errcode = 'P0001';
  end if;
end;
$$;

-- Link a chemical (or change its link) to a published crop protection
-- product, after the person compared it with version p_version_id.
--   p_package_key   optional: one of that version's packages
--   p_enable        enable the product for the organization if it isn't yet
--                   (needed then; an enabled product's row is reused as is)
--   p_acknowledge   also acknowledge p_version_id (never done otherwise)
--   p_reason        required to link to a different product, and (10+
--                   characters) when the registration numbers differ
create or replace function public.pest_chemical_link(p_org uuid, p_actor uuid, p_actor_name text, p_chemical uuid,
                                                     p_expected_version integer, p_product_id uuid, p_version_id uuid,
                                                     p_package_key uuid, p_enable boolean, p_acknowledge boolean, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  c public.pest_chemicals;
  l public.pest_chemical_catalog_links;
  v_locked record;
  v_product public.input_products%rowtype;
  v_mine public.organization_input_products%rowtype;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_match text;
  v_action text;
  v_enabled text := 'already';
begin
  select * into v_locked from public.pest_chemical_link_lock(p_org, p_actor, p_chemical, p_expected_version);
  c := v_locked.c;
  l := v_locked.l;
  if p_product_id is null or p_version_id is null or p_enable is null or p_acknowledge is null then
    raise exception 'Choose a product and confirm each step.' using errcode = 'P0001';
  end if;
  if char_length(coalesce(v_reason, '')) > 1000 then
    raise exception 'Keep the reason under 1000 characters.' using errcode = 'P0001';
  end if;

  select * into v_product from public.input_products where id = p_product_id for share;
  if not found or v_product.published_version_id is null or v_product.library <> 'crop_protection' then
    raise exception 'Not found: this product isn''t in the catalog.' using errcode = 'P0001';
  end if;
  if v_product.status <> 'published' then
    raise exception 'This product is archived: it can''t be linked.' using errcode = 'P0001';
  end if;
  if p_version_id is distinct from v_product.published_version_id then
    raise exception 'A newer version was published since you loaded it; review it first.' using errcode = 'P0001';
  end if;
  if p_package_key is not null and not exists (select 1 from public.input_version_packages k
                                                where k.version_id = p_version_id and k.package_key = p_package_key) then
    raise exception 'Not found: choose a package from the product''s current version.' using errcode = 'P0001';
  end if;

  if l.product_id is not null and l.product_id = p_product_id and l.linked_version_id = p_version_id
     and l.package_key is not distinct from p_package_key then
    raise exception 'This chemical is already linked to this product.' using errcode = 'P0001';
  end if;
  v_action := case when l.product_id is null then 'linked' when l.product_id = p_product_id then 'updated' else 'relinked' end;
  if v_action = 'relinked' and char_length(coalesce(v_reason, '')) < 3 then
    raise exception 'Give a reason for linking it to a different product (at least 3 characters).' using errcode = 'P0001';
  end if;

  v_match := public.pest_chemical_registration_match(c.registration_number, p_version_id);
  if v_match = 'conflict' and char_length(coalesce(v_reason, '')) < 10 then
    raise exception 'The registration numbers differ: explain why this is the same product (at least 10 characters).' using errcode = 'P0001';
  end if;

  -- The organization's own product row (0181): reused when it exists; created
  -- or re-enabled only when the person asked to enable it.
  select * into v_mine from public.organization_input_products where organization_id = p_org and product_id = p_product_id;
  if v_mine.id is null or v_mine.status = 'disabled' then
    if not p_enable then
      raise exception '%', case when v_mine.id is null then 'Enable this product for your organization to link it.'
                                else 'This product is disabled for your organization: enable it to link it.' end
        using errcode = 'P0001';
    end if;
    v_enabled := case when v_mine.id is null then 'created' else 're_enabled' end;
    perform public.input_catalog_enable(p_org, p_actor, p_product_id);
    select * into v_mine from public.organization_input_products where organization_id = p_org and product_id = p_product_id;
  end if;
  if p_acknowledge then
    perform public.input_catalog_acknowledge(p_org, p_actor, p_product_id, p_version_id);
  end if;

  if l.id is null then
    insert into public.pest_chemical_catalog_links (organization_id, chemical_id, product_id, organization_product_id, linked_version_id,
                                                    package_key, created_by, updated_by)
    values (p_org, p_chemical, p_product_id, v_mine.id, p_version_id, p_package_key, p_actor, p_actor)
    returning * into l;
    insert into public.pest_chemical_catalog_link_events (organization_id, chemical_id, action, product_id, version_id, package_key,
      registration_match, reason, chemical_snapshot, details, actor_user_id, actor_name)
    values (p_org, p_chemical, v_action, p_product_id, p_version_id, p_package_key, v_match, v_reason,
      public.pest_chemical_legacy_json(c), jsonb_build_object('enabled', v_enabled, 'acknowledged', p_acknowledge),
      p_actor, left(coalesce(nullif(btrim(p_actor_name), ''), 'Unknown'), 200));
  else
    insert into public.pest_chemical_catalog_link_events (organization_id, chemical_id, action, product_id, version_id, package_key,
      previous_product_id, previous_version_id, previous_package_key, registration_match, reason, chemical_snapshot, details,
      actor_user_id, actor_name)
    values (p_org, p_chemical, v_action, p_product_id, p_version_id, p_package_key, l.product_id, l.linked_version_id, l.package_key,
      v_match, v_reason, public.pest_chemical_legacy_json(c), jsonb_build_object('enabled', v_enabled, 'acknowledged', p_acknowledge),
      p_actor, left(coalesce(nullif(btrim(p_actor_name), ''), 'Unknown'), 200));
    update public.pest_chemical_catalog_links
       set product_id = p_product_id, organization_product_id = v_mine.id, linked_version_id = p_version_id,
           package_key = p_package_key, version = version + 1, updated_by = p_actor, updated_at = now()
     where id = l.id
    returning * into l;
  end if;

  return jsonb_build_object('chemicalId', p_chemical, 'linkVersion', l.version, 'action', v_action,
                            'registrationMatch', v_match, 'enabled', v_enabled, 'acknowledged', p_acknowledge);
end;
$$;

-- Remove a chemical's link (with a reason). The row and its history stay.
create or replace function public.pest_chemical_unlink(p_org uuid, p_actor uuid, p_actor_name text, p_chemical uuid,
                                                       p_expected_version integer, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  c public.pest_chemicals;
  l public.pest_chemical_catalog_links;
  v_locked record;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  select * into v_locked from public.pest_chemical_link_lock(p_org, p_actor, p_chemical, p_expected_version);
  c := v_locked.c;
  l := v_locked.l;
  if l.product_id is null then
    raise exception 'This chemical isn''t linked.' using errcode = 'P0001';
  end if;
  if char_length(coalesce(v_reason, '')) < 3 then
    raise exception 'Give a reason for removing the link (at least 3 characters).' using errcode = 'P0001';
  end if;
  if char_length(v_reason) > 1000 then
    raise exception 'Keep the reason under 1000 characters.' using errcode = 'P0001';
  end if;
  insert into public.pest_chemical_catalog_link_events (organization_id, chemical_id, action, previous_product_id, previous_version_id,
    previous_package_key, reason, chemical_snapshot, actor_user_id, actor_name)
  values (p_org, p_chemical, 'unlinked', l.product_id, l.linked_version_id, l.package_key, v_reason,
    public.pest_chemical_legacy_json(c), p_actor, left(coalesce(nullif(btrim(p_actor_name), ''), 'Unknown'), 200));
  update public.pest_chemical_catalog_links
     set product_id = null, organization_product_id = null, linked_version_id = null, package_key = null,
         version = version + 1, updated_by = p_actor, updated_at = now()
   where id = l.id
  returning * into l;
  return jsonb_build_object('chemicalId', p_chemical, 'linkVersion', l.version, 'action', 'unlinked');
end;
$$;

-- Ask GrowLink to add a chemical that isn't in the catalog (a 0182 request),
-- remembering which chemical it was for. Refused while the chemical is linked
-- or already has an open request.
create or replace function public.pest_chemical_request_product(p_org uuid, p_actor uuid, p_actor_name text, p_chemical uuid,
                                                                p_subject text, p_registration_number text,
                                                                p_manufacturer_name text, p_details text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  c public.pest_chemicals;
  l public.pest_chemical_catalog_links;
  v_open jsonb;
  v_created jsonb;
  v_request uuid;
begin
  perform public.input_catalog_check_member(p_org, p_actor);
  perform pg_advisory_xact_lock(hashtext('pest_chemical_catalog:' || coalesce(p_chemical::text, '')));
  select * into c from public.pest_chemicals where id = p_chemical and organization_id = p_org for share;
  if not found then
    raise exception 'Not found: this chemical isn''t in your inventory.' using errcode = 'P0001';
  end if;
  select * into l from public.pest_chemical_catalog_links where chemical_id = p_chemical and organization_id = p_org;
  if l.product_id is not null then
    raise exception 'This chemical is already linked to a catalog product: request a correction to that product instead.' using errcode = 'P0001';
  end if;
  v_open := public.pest_chemical_open_request(p_org, c);
  if v_open is not null then
    raise exception 'A request for this chemical is already open.' using errcode = 'P0001';
  end if;
  v_created := public.input_request_create(p_org, p_actor, 'chemical', p_subject, p_registration_number, p_manufacturer_name,
                                           null, null, p_details, null);
  v_request := (v_created->>'requestId')::uuid;
  insert into public.pest_chemical_catalog_requests (organization_id, chemical_id, request_id, created_by)
  values (p_org, p_chemical, v_request, p_actor);
  insert into public.pest_chemical_catalog_link_events (organization_id, chemical_id, action, chemical_snapshot, details,
                                                        actor_user_id, actor_name)
  values (p_org, p_chemical, 'requested', public.pest_chemical_legacy_json(c), jsonb_build_object('requestId', v_request),
          p_actor, left(coalesce(nullif(btrim(p_actor_name), ''), 'Unknown'), 200));
  return jsonb_build_object('chemicalId', p_chemical, 'requestId', v_request);
end;
$$;

-- ── grants ───────────────────────────────────────────────────────────────────
do $$
declare
  f regprocedure;
begin
  for f in select p.oid::regprocedure from pg_proc p
            where p.pronamespace = 'public'::regnamespace
              and (p.proname like 'pest\_chemical\_catalog\_%' or p.proname in (
                'pest_chemical_legacy_json', 'pest_chemical_registration_match', 'pest_chemical_version_registered',
                'pest_chemical_candidate_json', 'pest_chemical_suggestions', 'pest_chemical_open_request', 'pest_chemical_link_json',
                'pest_chemical_links_overview', 'pest_chemical_link_detail', 'pest_chemical_link_lock', 'pest_chemical_link',
                'pest_chemical_unlink', 'pest_chemical_request_product'))
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
  end loop;
end $$;

grant execute on function public.pest_chemical_links_overview(uuid) to service_role;
grant execute on function public.pest_chemical_link_detail(uuid, uuid, uuid) to service_role;
grant execute on function public.pest_chemical_link(uuid, uuid, text, uuid, integer, uuid, uuid, uuid, boolean, boolean, text) to service_role;
grant execute on function public.pest_chemical_unlink(uuid, uuid, text, uuid, integer, text) to service_role;
grant execute on function public.pest_chemical_request_product(uuid, uuid, text, uuid, text, text, text, text) to service_role;
-- Read helpers the reads above call (they run as the caller).
grant execute on function public.pest_chemical_legacy_json(public.pest_chemicals) to service_role;
grant execute on function public.pest_chemical_registration_match(text, uuid) to service_role;
grant execute on function public.pest_chemical_version_registered(uuid) to service_role;
grant execute on function public.pest_chemical_candidate_json(uuid, public.pest_chemicals, uuid, text[], integer) to service_role;
grant execute on function public.pest_chemical_suggestions(uuid, public.pest_chemicals) to service_role;
grant execute on function public.pest_chemical_open_request(uuid, public.pest_chemicals) to service_role;
grant execute on function public.pest_chemical_link_json(public.pest_chemical_catalog_links) to service_role;

-- ── end state ────────────────────────────────────────────────────────────────
do $$
declare
  t text;
begin
  foreach t in array array['pest_chemical_catalog_links', 'pest_chemical_catalog_link_events', 'pest_chemical_catalog_requests'] loop
    if not (select relrowsecurity from pg_class where oid = ('public.' || t)::regclass) then
      raise exception '0184 aborted: row level security is off on public.%', t;
    end if;
    if exists (select 1 from pg_policy where polrelid = ('public.' || t)::regclass) then
      raise exception '0184 aborted: unexpected policy on public.%', t;
    end if;
    if has_table_privilege('anon', 'public.' || t, 'select, insert, update, delete, truncate, references, trigger')
       or has_table_privilege('authenticated', 'public.' || t, 'select, insert, update, delete, truncate, references, trigger') then
      raise exception '0184 aborted: a customer role can reach public.%', t;
    end if;
    if has_table_privilege('service_role', 'public.' || t, 'insert, update, delete, truncate, references, trigger') then
      raise exception '0184 aborted: service_role can write public.% directly', t;
    end if;
    if not exists (select 1 from pg_trigger where tgrelid = ('public.' || t)::regclass and not tgisinternal and (tgtype & 32) <> 0) then
      raise exception '0184 aborted: public.% has no truncate guard', t;
    end if;
  end loop;
  if exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'pest\_chemical\_%'
              and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))) then
    raise exception '0184 aborted: a customer role can run a chemical link function';
  end if;
  if exists (select 1 from pg_attribute a join pg_class c on c.oid = a.attrelid
              where c.relnamespace = 'public'::regnamespace and c.relname like 'pest\_chemical\_catalog\_%'
                and a.attnum > 0 and not a.attisdropped and a.attname ~ '(price|cost|currency|inventory|quantity)') then
    raise exception '0184 aborted: a price, cost or inventory column exists in the chemical link tables';
  end if;
end $$;

commit;
