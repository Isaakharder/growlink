-- 0181: customer access to the published Product Libraries (A3c-1).
--
-- Customers whose organization has IPM browse GrowLink's published chemicals
-- and biologicals and keep their own, private settings for the products they
-- use. GrowLink's records (0179) are never changed here: customers can't
-- reach a draft, a version, a registration, a label or a directory record.
--
--   organization_input_products            one row per organization and product it
--                                          enabled: enabled/disabled, a private
--                                          display name and notes, the version in
--                                          force when it was enabled and the version
--                                          the organization last acknowledged.
--   organization_input_product_options     supplier/package combinations the
--                                          organization buys the product as, each
--                                          with a private supplier product code and
--                                          notes; at most one is preferred. Never
--                                          deleted: an unlisted combination becomes
--                                          inactive, so later prices (A4), inventory
--                                          and history can keep referring to it.
--   organization_input_supplier_accounts   the organization's private account
--                                          reference and notes for a supplier.
--   organization_input_product_events      append-only history of the above.
--
-- Rules the writers enforce (and triggers repeat):
--   - every row belongs to one organization, and every reference between them
--     stays inside it (composite foreign keys);
--   - the person acting is a member of that organization;
--   - only a published product can be enabled or given a new supplier/package;
--     an archived product's existing settings and combinations are kept, and
--     stay readable, but nothing new can be added to it;
--   - a package must be one of the product's published packages, and a new
--     supplier must be active in the directory;
--   - enabling a product creates nothing else: no inventory, no price;
--   - a new published version never changes these rows; the organization
--     acknowledges each version itself (never automatically), and reads show
--     whether the change since its last acknowledgement touched the verified
--     label, other verified documents, or only product information.
--
-- Reads return only published or superseded versions, only verified labels,
-- product sheets and safety data sheets attached to them, and no platform
-- details (who edited or published, internal notes, verification notes,
-- duplicate reviews, drafts, history). A document link is issued only for such
-- a document of a product the organization may see.
--
-- No price, cost or inventory column is added (A4 and later phases add them,
-- keyed to organization_input_product_options). Pest Control's own tables
-- (pest_chemicals and its records) are not touched; A3d will map them to
-- organization_input_products, one row per organization and product.
--
-- Like 0179/0180: RLS on, no policies; customers hold nothing; service_role
-- may only SELECT; every change goes through the SECURITY DEFINER writers.
--
-- Rollback (only before any organization has used it): drop the functions,
-- then the four tables.

begin;

-- ── tables ───────────────────────────────────────────────────────────────────
create table if not exists public.organization_input_products (
  id                       uuid primary key default gen_random_uuid(),
  organization_id          uuid not null references public.organizations(id) on delete restrict,
  product_id               uuid not null references public.input_products(id) on delete restrict,
  status                   text not null default 'enabled' check (status in ('enabled', 'disabled')),
  display_name             text check (char_length(display_name) between 1 and 200),
  notes                    text check (char_length(notes) <= 4000),
  enabled_version_id       uuid not null,
  acknowledged_version_id  uuid,
  acknowledged_by          uuid,
  acknowledged_at          timestamptz,
  version                  integer not null default 1 check (version >= 1),
  created_by               uuid not null,
  created_at               timestamptz not null default now(),
  updated_by               uuid not null,
  updated_at               timestamptz not null default now(),
  constraint organization_input_products_once unique (organization_id, product_id),
  constraint organization_input_products_scope_key unique (id, organization_id, product_id),
  constraint organization_input_products_enabled_version_fkey foreign key (enabled_version_id, product_id)
    references public.input_product_versions (id, product_id) on delete restrict,
  constraint organization_input_products_acknowledged_version_fkey foreign key (acknowledged_version_id, product_id)
    references public.input_product_versions (id, product_id) on delete restrict,
  constraint organization_input_products_acknowledged_together check (
    (acknowledged_version_id is null) = (acknowledged_by is null) and (acknowledged_version_id is null) = (acknowledged_at is null))
);
create index if not exists organization_input_products_product_idx on public.organization_input_products (product_id);

create table if not exists public.organization_input_supplier_accounts (
  id                 uuid primary key default gen_random_uuid(),
  organization_id    uuid not null references public.organizations(id) on delete restrict,
  supplier_id        uuid not null references public.input_suppliers(id) on delete restrict,
  account_reference  text check (char_length(account_reference) between 1 and 80),
  notes              text check (char_length(notes) <= 2000),
  version            integer not null default 1 check (version >= 1),
  created_by         uuid not null,
  created_at         timestamptz not null default now(),
  updated_by         uuid not null,
  updated_at         timestamptz not null default now(),
  constraint organization_input_supplier_accounts_once unique (organization_id, supplier_id)
);

create table if not exists public.organization_input_product_options (
  id                     uuid primary key default gen_random_uuid(),
  organization_id        uuid not null,
  organization_product_id uuid not null,
  product_id             uuid not null,
  supplier_id            uuid references public.input_suppliers(id) on delete restrict,
  package_key            uuid,
  supplier_product_code  text check (char_length(supplier_product_code) between 1 and 80),
  notes                  text check (char_length(notes) <= 1000),
  preferred              boolean not null default false,
  status                 text not null default 'active' check (status in ('active', 'inactive')),
  created_by             uuid not null,
  created_at             timestamptz not null default now(),
  updated_by             uuid not null,
  updated_at             timestamptz not null default now(),
  constraint organization_input_product_options_scope_fkey foreign key (organization_product_id, organization_id, product_id)
    references public.organization_input_products (id, organization_id, product_id) on delete restrict,
  constraint organization_input_product_options_something check (supplier_id is not null or package_key is not null),
  constraint organization_input_product_options_preferred_active check (not preferred or status = 'active'),
  constraint organization_input_product_options_once unique nulls not distinct (organization_product_id, supplier_id, package_key)
);
create unique index if not exists organization_input_product_options_one_preferred
  on public.organization_input_product_options (organization_product_id) where preferred;
create index if not exists organization_input_product_options_supplier_idx on public.organization_input_product_options (supplier_id);

create table if not exists public.organization_input_product_events (
  id                       uuid primary key default gen_random_uuid(),
  organization_id          uuid not null references public.organizations(id) on delete restrict,
  organization_product_id  uuid references public.organization_input_products(id) on delete restrict,
  product_id               uuid references public.input_products(id) on delete restrict,
  supplier_id              uuid references public.input_suppliers(id) on delete restrict,
  action                   text not null check (action in ('enabled', 're_enabled', 'disabled', 'settings_changed',
                             'options_changed', 'acknowledged', 'supplier_account_changed')),
  actor_user_id            uuid not null,
  details                  jsonb not null default '{}',
  created_at               timestamptz not null default now()
);
create index if not exists organization_input_product_events_org_idx
  on public.organization_input_product_events (organization_id, created_at desc);
create index if not exists organization_input_product_events_product_idx
  on public.organization_input_product_events (organization_product_id, created_at desc);

-- ── protections ──────────────────────────────────────────────────────────────

-- An organization's product row never moves to another organization or
-- product, and is never deleted (history refers to it).
create or replace function public.organization_input_products_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'An organization''s product settings can''t be deleted; disable the product instead.' using errcode = '42501';
  end if;
  if tg_op = 'UPDATE' and (new.organization_id, new.product_id, new.enabled_version_id, new.created_by, new.created_at)
       is distinct from (old.organization_id, old.product_id, old.enabled_version_id, old.created_by, old.created_at) then
    raise exception 'These product settings can''t be moved or re-dated.' using errcode = '42501';
  end if;
  if tg_op = 'INSERT' and not exists (select 1 from public.input_products p
                                       where p.id = new.product_id and p.status = 'published'
                                         and p.published_version_id = new.enabled_version_id) then
    raise exception 'Only a published product can be enabled.' using errcode = 'P0001';
  end if;
  if new.acknowledged_version_id is not null and not exists (
       select 1 from public.input_product_versions v
        where v.id = new.acknowledged_version_id and v.state in ('published', 'superseded')) then
    raise exception 'Only a published version can be acknowledged.' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
drop trigger if exists organization_input_products_guard on public.organization_input_products;
create trigger organization_input_products_guard before insert or update or delete on public.organization_input_products
  for each row execute function public.organization_input_products_guard();

-- A combination's supplier and package are fixed once made, its package is
-- one the product has published, and it is never deleted.
create or replace function public.organization_input_product_options_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'A supplier and package combination can''t be deleted; remove it from the list instead.' using errcode = '42501';
  end if;
  if tg_op = 'UPDATE' and (new.organization_id, new.organization_product_id, new.product_id, new.supplier_id,
                           new.package_key, new.created_by, new.created_at)
       is distinct from (old.organization_id, old.organization_product_id, old.product_id, old.supplier_id,
                         old.package_key, old.created_by, old.created_at) then
    raise exception 'A supplier and package combination can''t be changed into another one.' using errcode = '42501';
  end if;
  if tg_op = 'INSERT' and new.package_key is not null and not exists (
       select 1 from public.input_version_packages k join public.input_product_versions v on v.id = k.version_id
        where v.product_id = new.product_id and v.state in ('published', 'superseded') and k.package_key = new.package_key) then
    raise exception 'That package isn''t one of this product''s packages.' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
drop trigger if exists organization_input_product_options_guard on public.organization_input_product_options;
create trigger organization_input_product_options_guard before insert or update or delete on public.organization_input_product_options
  for each row execute function public.organization_input_product_options_guard();

create or replace function public.organization_input_supplier_accounts_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Supplier account details can''t be deleted; clear them instead.' using errcode = '42501';
  end if;
  if (new.organization_id, new.supplier_id, new.created_by, new.created_at)
       is distinct from (old.organization_id, old.supplier_id, old.created_by, old.created_at) then
    raise exception 'Supplier account details can''t be moved.' using errcode = '42501';
  end if;
  return new;
end;
$$;
drop trigger if exists organization_input_supplier_accounts_guard on public.organization_input_supplier_accounts;
create trigger organization_input_supplier_accounts_guard before update or delete on public.organization_input_supplier_accounts
  for each row execute function public.organization_input_supplier_accounts_guard();

drop trigger if exists organization_input_product_events_no_update on public.organization_input_product_events;
create trigger organization_input_product_events_no_update before update or delete on public.organization_input_product_events
  for each row execute function public.input_append_only();

do $$
declare
  t text;
begin
  foreach t in array array['organization_input_products', 'organization_input_product_options',
                           'organization_input_supplier_accounts', 'organization_input_product_events'] loop
    execute format('drop trigger if exists %I on public.%I', t || '_no_truncate', t);
    execute format('create trigger %I before truncate on public.%I for each statement execute function public.prevent_history_truncate()', t || '_no_truncate', t);
  end loop;
end $$;

-- ── what customers may see ───────────────────────────────────────────────────

-- Verified documents of the given kinds attached to a version, sorted.
create or replace function public.input_catalog_document_set(p_version_id uuid, p_roles text[])
returns uuid[]
language sql
stable
set search_path = public
as $$
  select coalesce(array_agg(distinct vd.document_id order by vd.document_id), '{}')
    from public.input_version_documents vd join public.input_documents d on d.id = vd.document_id
   where vd.version_id = p_version_id and vd.role = any (p_roles) and d.verified_at is not null
     and d.kind in ('label', 'product_sheet', 'safety_data_sheet');
$$;

-- What changed from one published version to another, for a customer:
-- 'label' when the verified labels differ, 'documents' when another verified
-- document differs, otherwise 'information'. Null when they are the same.
create or replace function public.input_catalog_change_kind(p_from uuid, p_to uuid)
returns text
language sql
stable
set search_path = public
as $$
  select case
    when p_from is null or p_from is not distinct from p_to then null
    when public.input_catalog_document_set(p_from, array['label']) is distinct from public.input_catalog_document_set(p_to, array['label'])
      then 'label'
    when public.input_catalog_document_set(p_from, array['product_sheet', 'safety_data_sheet'])
         is distinct from public.input_catalog_document_set(p_to, array['product_sheet', 'safety_data_sheet'])
      then 'documents'
    else 'information'
  end;
$$;

-- One published or superseded version, without platform details.
create or replace function public.input_catalog_version_json(p_version_id uuid)
returns jsonb
language sql
stable
set search_path = public
as $$
  select jsonb_build_object(
    'id', v.id, 'productId', v.product_id, 'versionNumber', v.version_number, 'publishedAt', v.published_at,
    'current', v.state = 'published',
    'tradeName', v.trade_name, 'manufacturerId', v.manufacturer_id, 'manufacturerName', m.name,
    'category', v.category, 'classification', v.classification, 'formulation', v.formulation,
    'carrierMaterial', v.carrier_material, 'storageTempMinC', v.storage_temp_min_c, 'storageTempMaxC', v.storage_temp_max_c,
    'shelfLifeDays', v.shelf_life_days, 'releaseMethods', to_jsonb(v.release_methods), 'description', v.description,
    'names', (select coalesce(jsonb_agg(jsonb_build_object('name', n.name, 'nameType', n.name_type) order by n.position), '[]')
                from public.input_version_names n where n.version_id = v.id),
    'actives', (select coalesce(jsonb_agg(jsonb_build_object('ingredientName', a.ingredient_name, 'strain', a.strain,
                  'concentrationValue', a.concentration_value, 'concentrationUnit', a.concentration_unit,
                  'resistanceScheme', a.resistance_scheme, 'resistanceGroup', a.resistance_group) order by a.position), '[]')
                  from public.input_version_actives a where a.version_id = v.id),
    'registrations', (select coalesce(jsonb_agg(jsonb_build_object('countryCode', r.country_code, 'authorityCode', r.authority_code,
                  'registrationNumber', r.registration_number, 'registrant', vr.registrant,
                  'registrationStatus', vr.registration_status,
                  'labelDocumentId', case when vr.label_document_id = any (docs.ids) then vr.label_document_id end) order by vr.position), '[]')
                  from public.input_version_registrations vr join public.input_registrations r on r.id = vr.registration_id
                 where vr.version_id = v.id),
    'documents', (select coalesce(jsonb_agg(jsonb_build_object('documentId', d.id, 'role', vd.role, 'title', d.title,
                  'mimeType', d.mime_type, 'sizeBytes', d.size_bytes, 'documentDate', d.document_date,
                  'sourceUrl', d.source_url, 'verifiedAt', d.verified_at) order by vd.position, d.id), '[]')
                  from public.input_version_documents vd join public.input_documents d on d.id = vd.document_id
                 where vd.version_id = v.id and d.id = any (docs.ids)),
    'uses', (select coalesce(jsonb_agg(jsonb_build_object('labelDocumentId', u.label_document_id,
                  'registrationNumber', (select r.registration_number from public.input_registrations r where r.id = u.registration_id),
                  'crop', u.crop, 'cropGroup', u.crop_group, 'environment', u.environment, 'targets', to_jsonb(u.targets),
                  'applicationMethods', to_jsonb(u.application_methods), 'rateMin', u.rate_min, 'rateMax', u.rate_max,
                  'rateUnit', u.rate_unit, 'rateBasis', u.rate_basis, 'reiHours', u.rei_hours, 'reiNote', u.rei_note,
                  'phiDays', u.phi_days, 'phiNote', u.phi_note, 'maxApplications', u.max_applications,
                  'maxApplicationsPeriod', u.max_applications_period, 'minIntervalDays', u.min_interval_days,
                  'maxCumulativeQuantity', u.max_cumulative_quantity, 'maxCumulativeUnit', u.max_cumulative_unit,
                  'maxCumulativeBasis', u.max_cumulative_basis, 'restrictions', u.restrictions,
                  'specialInstructions', u.special_instructions, 'labelPageReference', u.label_page_reference) order by u.position), '[]')
                  from public.input_version_uses u where u.version_id = v.id and u.label_document_id = any (docs.ids)),
    'organisms', (select coalesce(jsonb_agg(jsonb_build_object('key', g.id, 'scientificName', g.scientific_name,
                  'commonName', g.common_name, 'organismType', g.organism_type, 'strain', g.strain, 'lifeStage', g.life_stage) order by g.position), '[]')
                  from public.input_version_organisms g where g.version_id = v.id),
    'targets', (select coalesce(jsonb_agg(jsonb_build_object('targetName', t.target_name) order by t.position), '[]')
                  from public.input_version_targets t where t.version_id = v.id),
    'recommendations', (select coalesce(jsonb_agg(jsonb_build_object('sourceDocumentId', r.source_document_id, 'organismKey', r.organism_id,
                  'targetName', r.target_name, 'situation', r.situation, 'rateMin', r.rate_min, 'rateMax', r.rate_max,
                  'rateQuantityUnit', r.rate_quantity_unit, 'rateBasis', r.rate_basis, 'intervalDays', r.interval_days,
                  'frequencyNote', r.frequency_note, 'notes', r.notes) order by r.position), '[]')
                  from public.input_version_release_recommendations r
                 where r.version_id = v.id and r.source_document_id = any (docs.ids)),
    'packages', (select coalesce(jsonb_agg(jsonb_build_object('packageKey', k.package_key, 'sizeValue', k.size_value, 'sizeUnit', k.size_unit,
                  'canonicalQuantity', k.canonical_quantity, 'canonicalUnit', k.canonical_unit, 'containerType', k.container_type,
                  'gtin', k.gtin, 'manufacturerSku', k.manufacturer_sku,
                  'contents', (select coalesce(jsonb_agg(jsonb_build_object('organismKey', c.organism_id, 'quantity', c.quantity, 'unit', c.unit)), '[]')
                                 from public.input_version_package_contents c where c.package_id = k.id)) order by k.position), '[]')
                  from public.input_version_packages k where k.version_id = v.id)
  )
  from public.input_product_versions v
  left join public.input_manufacturers m on m.id = v.manufacturer_id
  cross join lateral (select public.input_catalog_document_set(v.id, array['label', 'product_sheet', 'safety_data_sheet']) as ids) docs
  where v.id = p_version_id and v.state in ('published', 'superseded');
$$;

-- An organization's settings for one product, for reads.
create or replace function public.input_catalog_mine_json(p_row public.organization_input_products, p_published_version_id uuid)
returns jsonb
language sql
stable
set search_path = public
as $$
  select jsonb_build_object(
    'id', (p_row).id, 'status', (p_row).status, 'displayName', (p_row).display_name, 'notes', (p_row).notes, 'version', (p_row).version,
    'enabledAt', (p_row).created_at, 'updatedAt', (p_row).updated_at,
    'enabledVersionNumber', (select version_number from public.input_product_versions where id = (p_row).enabled_version_id),
    'acknowledgedVersionId', (p_row).acknowledged_version_id,
    'acknowledgedVersionNumber', (select version_number from public.input_product_versions where id = (p_row).acknowledged_version_id),
    'acknowledgedAt', (p_row).acknowledged_at,
    'changeSinceAcknowledged', case when (p_row).acknowledged_version_id is null then 'not_acknowledged'
                                    else public.input_catalog_change_kind((p_row).acknowledged_version_id, p_published_version_id) end,
    'options', (select coalesce(jsonb_agg(jsonb_build_object(
                   'id', o.id, 'supplierId', o.supplier_id, 'supplierName', s.name, 'supplierActive', s.status = 'active',
                   'accountReference', a.account_reference, 'packageKey', o.package_key,
                   'packageListed', o.package_key is null or exists (select 1 from public.input_version_packages k
                                      where k.version_id = p_published_version_id and k.package_key = o.package_key),
                   'supplierProductCode', o.supplier_product_code, 'notes', o.notes, 'preferred', o.preferred)
                   order by o.preferred desc, s.name nulls last, o.created_at), '[]')
                  from public.organization_input_product_options o
                  left join public.input_suppliers s on s.id = o.supplier_id
                  left join public.organization_input_supplier_accounts a on a.organization_id = o.organization_id and a.supplier_id = o.supplier_id
                 where o.organization_product_id = (p_row).id and o.status = 'active')
  );
$$;

-- Search the published libraries for an organization.
-- p: {library, scope ('catalog'|'mine'), status ('enabled'|'disabled'|'all', for 'mine'), q,
--     manufacturerId, supplierId, category, updates (bool), limit, offset}.
-- 'catalog' lists published products; 'mine' lists the organization's
-- products, archived ones included.
create or replace function public.input_catalog_search(p_org uuid, p jsonb)
returns jsonb
language sql
stable
set search_path = public
as $$
  with base as (
    select pr.id, pr.library, pr.status, pr.published_version_id as vid, v.trade_name, v.manufacturer_id, v.category,
           v.classification, v.version_number, v.published_at, m.name as manufacturer_name, o as mine
      from public.input_products pr
      join public.input_product_versions v on v.id = pr.published_version_id
      left join public.input_manufacturers m on m.id = v.manufacturer_id
      left join public.organization_input_products o on o.organization_id = p_org and o.product_id = pr.id
     where pr.published_version_id is not null
       and (pr.status = 'published' or o.id is not null)
       and (nullif(p->>'library', '') is null or pr.library = p->>'library')
  ),
  filtered as (
    select b.* from base b
     where (case coalesce(p->>'scope', 'catalog')
              when 'mine' then (b.mine).id is not null
                               and (coalesce(p->>'status', 'all') = 'all' or (b.mine).status = p->>'status')
              else b.status = 'published' end)
       and (nullif(p->>'manufacturerId', '') is null or b.manufacturer_id = (p->>'manufacturerId')::uuid)
       and (nullif(p->>'category', '') is null or b.category = p->>'category')
       and (nullif(p->>'supplierId', '') is null
            or exists (select 1 from public.input_product_suppliers l join public.input_suppliers s on s.id = l.supplier_id
                        where l.product_id = b.id and l.supplier_id = (p->>'supplierId')::uuid and l.status = 'active' and s.status = 'active')
            or exists (select 1 from public.organization_input_product_options x
                        where x.organization_product_id = (b.mine).id and x.supplier_id = (p->>'supplierId')::uuid and x.status = 'active'))
       and (coalesce((p->>'updates')::boolean, false) = false
            or ((b.mine).id is not null and (b.mine).acknowledged_version_id is distinct from b.vid))
       and (nullif(btrim(p->>'q'), '') is null
            or b.trade_name ilike '%' || btrim(p->>'q') || '%'
            or b.manufacturer_name ilike '%' || btrim(p->>'q') || '%'
            or (b.mine).display_name ilike '%' || btrim(p->>'q') || '%'
            or exists (select 1 from public.input_version_names n where n.version_id = b.vid and n.name ilike '%' || btrim(p->>'q') || '%')
            or exists (select 1 from public.input_version_actives a where a.version_id = b.vid and a.ingredient_name ilike '%' || btrim(p->>'q') || '%')
            or exists (select 1 from public.input_version_organisms g where g.version_id = b.vid
                        and (g.scientific_name ilike '%' || btrim(p->>'q') || '%' or g.common_name ilike '%' || btrim(p->>'q') || '%'))
            or exists (select 1 from public.input_version_registrations vr join public.input_registrations r on r.id = vr.registration_id
                        where vr.version_id = b.vid and r.normalized_number = public.input_normalize_registration(p->>'q')))
  )
  select jsonb_build_object(
    'total', (select count(*) from filtered),
    'items', (select coalesce(jsonb_agg(item order by sort_name, id), '[]') from (
      select f.id, lower(coalesce((f.mine).display_name, f.trade_name)) as sort_name, jsonb_build_object(
        'id', f.id, 'library', f.library, 'status', f.status, 'tradeName', f.trade_name,
        'manufacturerName', f.manufacturer_name, 'category', f.category, 'classification', f.classification,
        'versionNumber', f.version_number, 'publishedAt', f.published_at,
        'registrationNumbers', (select coalesce(jsonb_agg(r.registration_number order by vr.position), '[]')
                                  from public.input_version_registrations vr join public.input_registrations r on r.id = vr.registration_id
                                 where vr.version_id = f.vid),
        'actives', (select coalesce(jsonb_agg(a.ingredient_name order by a.position), '[]') from public.input_version_actives a where a.version_id = f.vid),
        'organisms', (select coalesce(jsonb_agg(g.scientific_name order by g.position), '[]') from public.input_version_organisms g where g.version_id = f.vid),
        'hasLabel', cardinality(public.input_catalog_document_set(f.vid, array['label'])) > 0,
        'mine', case when (f.mine).id is null then null else jsonb_build_object(
                  'status', (f.mine).status, 'displayName', (f.mine).display_name, 'version', (f.mine).version,
                  'changeSinceAcknowledged', case when (f.mine).acknowledged_version_id is null then 'not_acknowledged'
                                                  else public.input_catalog_change_kind((f.mine).acknowledged_version_id, f.vid) end,
                  'optionCount', (select count(*) from public.organization_input_product_options x
                                   where x.organization_product_id = (f.mine).id and x.status = 'active'),
                  'preferredSupplierName', (select s.name from public.organization_input_product_options x
                                             join public.input_suppliers s on s.id = x.supplier_id
                                            where x.organization_product_id = (f.mine).id and x.preferred)) end) as item
        from filtered f
       order by lower(coalesce((f.mine).display_name, f.trade_name)), f.id
       limit least(greatest(coalesce((p->>'limit')::int, 50), 1), 200) offset greatest(coalesce((p->>'offset')::int, 0), 0)
    ) page)
  );
$$;

-- One product for an organization, or null when it may not see it. A product
-- is visible while published, and afterwards to organizations that enabled
-- it. p_version_id picks one of its earlier published versions (history).
create or replace function public.input_catalog_product(p_org uuid, p_product_id uuid, p_version_id uuid)
returns jsonb
language sql
stable
set search_path = public
as $$
  select jsonb_build_object(
    'id', p.id, 'library', p.library, 'status', p.status, 'archivedAt', p.archived_at,
    'current', public.input_catalog_version_json(p.published_version_id),
    'viewing', case when p_version_id is null or p_version_id = p.published_version_id then null
                    else public.input_catalog_version_json(p_version_id) end,
    'versions', (select coalesce(jsonb_agg(jsonb_build_object('id', v.id, 'versionNumber', v.version_number,
                   'publishedAt', v.published_at, 'current', v.state = 'published',
                   'changeFromPrevious', public.input_catalog_change_kind(
                      (select x.id from public.input_product_versions x
                        where x.product_id = v.product_id and x.state in ('published', 'superseded')
                          and x.version_number < v.version_number order by x.version_number desc limit 1), v.id)
                   ) order by v.version_number desc), '[]')
                   from public.input_product_versions v where v.product_id = p.id and v.state in ('published', 'superseded')),
    'suppliers', (select coalesce(jsonb_agg(jsonb_build_object('supplierId', s.id, 'supplierName', s.name,
                   'packageKey', l.package_key, 'supplierSku', l.supplier_sku, 'website', s.website,
                   'countryCode', s.country_code, 'regions', to_jsonb(s.regions)) order by s.name, l.package_key), '[]')
                   from public.input_product_suppliers l join public.input_suppliers s on s.id = l.supplier_id
                  where l.product_id = p.id and l.status = 'active' and s.status = 'active'),
    'mine', case when o.id is null then null else public.input_catalog_mine_json(o, p.published_version_id) end,
    'history', case when o.id is null then '[]'::jsonb else (
                 select coalesce(jsonb_agg(jsonb_build_object('action', e.action, 'actorUserId', e.actor_user_id,
                          'details', e.details, 'createdAt', e.created_at) order by e.created_at desc), '[]')
                   from (select * from public.organization_input_product_events e
                          where e.organization_product_id = o.id order by e.created_at desc limit 50) e) end
  )
  from public.input_products p
  left join public.organization_input_products o on o.organization_id = p_org and o.product_id = p.id
  where p.id = p_product_id
    and p.published_version_id is not null
    and (p.status = 'published' or o.id is not null)
    and (p_version_id is null or exists (select 1 from public.input_product_versions v
                                          where v.id = p_version_id and v.product_id = p.id and v.state in ('published', 'superseded')));
$$;

-- The file behind a document, only when the organization may open it: a
-- verified label, product sheet or safety data sheet attached to a published
-- or superseded version of a product the organization can see.
create or replace function public.input_catalog_document(p_org uuid, p_document_id uuid)
returns jsonb
language sql
stable
set search_path = public
as $$
  select jsonb_build_object('storagePath', d.storage_path, 'filename', d.original_filename, 'mimeType', d.mime_type)
    from public.input_documents d
    join public.input_products p on p.id = d.product_id
   where d.id = p_document_id
     and d.verified_at is not null
     and d.kind in ('label', 'product_sheet', 'safety_data_sheet')
     and p.published_version_id is not null
     and (p.status = 'published'
          or exists (select 1 from public.organization_input_products o where o.organization_id = p_org and o.product_id = p.id))
     and exists (select 1 from public.input_version_documents vd join public.input_product_versions v on v.id = vd.version_id
                  where vd.document_id = d.id and vd.role in ('label', 'product_sheet', 'safety_data_sheet')
                    and v.state in ('published', 'superseded'))
   limit 1;
$$;

-- Filter lists: manufacturers of published products and active suppliers.
create or replace function public.input_catalog_filters(p_org uuid)
returns jsonb
language sql
stable
set search_path = public
as $$
  select jsonb_build_object(
    'manufacturers', (select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'name', m.name) order by lower(m.name)), '[]')
                        from public.input_manufacturers m
                       where exists (select 1 from public.input_products p join public.input_product_versions v on v.id = p.published_version_id
                                      where v.manufacturer_id = m.id
                                        and (p.status = 'published' or exists (select 1 from public.organization_input_products o
                                                                                where o.organization_id = p_org and o.product_id = p.id)))),
    'suppliers', (select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'countryCode', s.country_code,
                     'regions', to_jsonb(s.regions), 'website', s.website,
                     'accountReference', a.account_reference, 'accountNotes', a.notes, 'accountVersion', a.version)
                     order by lower(s.name)), '[]')
                    from public.input_suppliers s
                    left join public.organization_input_supplier_accounts a on a.organization_id = p_org and a.supplier_id = s.id
                   where s.status = 'active' or a.id is not null)
  );
$$;

-- ── writers ──────────────────────────────────────────────────────────────────

-- The person acting must be a member of the organization.
create or replace function public.input_catalog_check_member(p_org uuid, p_actor uuid)
returns void
language plpgsql
stable
set search_path = public
as $$
begin
  if p_org is null or p_actor is null
     or not exists (select 1 from public.memberships where organization_id = p_org and user_id = p_actor) then
    raise exception 'Not a member of this organization.' using errcode = 'P0001';
  end if;
end;
$$;

create or replace function public.input_catalog_log(p_org uuid, p_row uuid, p_product uuid, p_supplier uuid, p_action text,
                                                    p_actor uuid, p_details jsonb)
returns void
language sql
set search_path = public
as $$
  insert into public.organization_input_product_events (organization_id, organization_product_id, product_id, supplier_id,
                                                        action, actor_user_id, details)
  values (p_org, p_row, p_product, p_supplier, p_action, p_actor, coalesce(p_details, '{}'));
$$;

-- Locks and returns the organization's row for a product.
create or replace function public.input_catalog_lock_row(p_org uuid, p_product_id uuid, p_expected_version integer)
returns public.organization_input_products
language plpgsql
set search_path = public
as $$
declare
  v_row public.organization_input_products%rowtype;
begin
  select * into v_row from public.organization_input_products
   where organization_id = p_org and product_id = p_product_id for update;
  if not found then
    raise exception 'Not found: this product isn''t in your products.' using errcode = 'P0001';
  end if;
  if p_expected_version is not null and p_expected_version is distinct from v_row.version then
    raise exception 'These settings changed since you loaded them.' using errcode = 'P0001';
  end if;
  return v_row;
end;
$$;

-- Enable a published product. Creates only the organization's settings row
-- (no inventory, no price, no supplier or package). Enabling again returns
-- the existing row; a disabled one is enabled again.
create or replace function public.input_catalog_enable(p_org uuid, p_actor uuid, p_product_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_product public.input_products%rowtype;
  v_row public.organization_input_products%rowtype;
begin
  perform public.input_catalog_check_member(p_org, p_actor);
  perform pg_advisory_xact_lock(hashtext('organization_input_product:' || p_org::text || ':' || p_product_id::text));
  select * into v_product from public.input_products where id = p_product_id for share;
  select * into v_row from public.organization_input_products
   where organization_id = p_org and product_id = p_product_id for update;
  if not found and (v_product.id is null or v_product.status <> 'published') then
    raise exception 'Not found: this product isn''t in the catalog.' using errcode = 'P0001';
  end if;
  if v_product.status <> 'published' then
    raise exception 'This product is archived: it can''t be enabled again.' using errcode = 'P0001';
  end if;
  if v_row.id is null then
    insert into public.organization_input_products (organization_id, product_id, enabled_version_id, created_by, updated_by)
    values (p_org, p_product_id, v_product.published_version_id, p_actor, p_actor)
    returning * into v_row;
    perform public.input_catalog_log(p_org, v_row.id, p_product_id, null, 'enabled', p_actor,
      jsonb_build_object('versionNumber', (select version_number from public.input_product_versions where id = v_product.published_version_id)));
    return jsonb_build_object('productId', p_product_id, 'version', v_row.version, 'status', v_row.status, 'created', true);
  end if;
  if v_row.status = 'disabled' then
    update public.organization_input_products set status = 'enabled', version = version + 1, updated_by = p_actor, updated_at = now()
     where id = v_row.id returning * into v_row;
    perform public.input_catalog_log(p_org, v_row.id, p_product_id, null, 're_enabled', p_actor, '{}');
  end if;
  return jsonb_build_object('productId', p_product_id, 'version', v_row.version, 'status', v_row.status, 'created', false);
end;
$$;

-- Disable: kept, with its settings and combinations, for history.
create or replace function public.input_catalog_disable(p_org uuid, p_actor uuid, p_product_id uuid, p_expected_version integer)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.organization_input_products%rowtype;
begin
  perform public.input_catalog_check_member(p_org, p_actor);
  v_row := public.input_catalog_lock_row(p_org, p_product_id, p_expected_version);
  if v_row.status = 'disabled' then
    raise exception 'This product is already disabled.' using errcode = 'P0001';
  end if;
  update public.organization_input_products set status = 'disabled', version = version + 1, updated_by = p_actor, updated_at = now()
   where id = v_row.id returning * into v_row;
  perform public.input_catalog_log(p_org, v_row.id, p_product_id, null, 'disabled', p_actor, '{}');
  return jsonb_build_object('productId', p_product_id, 'version', v_row.version, 'status', v_row.status);
end;
$$;

-- Private display name and notes.
create or replace function public.input_catalog_save_settings(p_org uuid, p_actor uuid, p_product_id uuid, p_expected_version integer,
                                                              p_display_name text, p_notes text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.organization_input_products%rowtype;
  v_name text := nullif(btrim(coalesce(p_display_name, '')), '');
  v_notes text := nullif(btrim(coalesce(p_notes, '')), '');
begin
  perform public.input_catalog_check_member(p_org, p_actor);
  v_row := public.input_catalog_lock_row(p_org, p_product_id, p_expected_version);
  if (v_name, v_notes) is not distinct from (v_row.display_name, v_row.notes) then
    return jsonb_build_object('productId', p_product_id, 'version', v_row.version);
  end if;
  update public.organization_input_products
     set display_name = v_name, notes = v_notes, version = version + 1, updated_by = p_actor, updated_at = now()
   where id = v_row.id returning * into v_row;
  perform public.input_catalog_log(p_org, v_row.id, p_product_id, null, 'settings_changed', p_actor,
    jsonb_build_object('displayNameChanged', true));
  return jsonb_build_object('productId', p_product_id, 'version', v_row.version);
end;
$$;

-- Replace the organization's supplier/package combinations for a product.
-- p_options: [{supplierId, packageKey, supplierProductCode, notes, preferred}].
-- Combinations already in use are kept even if their supplier was archived
-- or their package left the current version; a new one needs a published
-- product, an active supplier and a package of the current published
-- version. Unlisted combinations become inactive.
create or replace function public.input_catalog_set_options(p_org uuid, p_actor uuid, p_product_id uuid, p_expected_version integer,
                                                            p_options jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.organization_input_products%rowtype;
  v_product public.input_products%rowtype;
  v_opts jsonb := coalesce(p_options, '[]');
  v_before jsonb;
  v_after jsonb;
  e jsonb;
  v_supplier uuid;
  v_package uuid;
begin
  perform public.input_catalog_check_member(p_org, p_actor);
  v_row := public.input_catalog_lock_row(p_org, p_product_id, p_expected_version);
  select * into v_product from public.input_products where id = p_product_id for share;
  if jsonb_typeof(v_opts) <> 'array' or jsonb_array_length(v_opts) > 50 then
    raise exception 'List at most 50 supplier and package combinations.' using errcode = 'P0001';
  end if;
  if (select count(*) from jsonb_array_elements(v_opts) x where coalesce((x->>'preferred')::boolean, false)) > 1 then
    raise exception 'Choose one preferred combination.' using errcode = 'P0001';
  end if;
  if (select count(*) from (select distinct x->>'supplierId', x->>'packageKey' from jsonb_array_elements(v_opts) x) d)
     <> jsonb_array_length(v_opts) then
    raise exception 'Each supplier and package combination can be listed once.' using errcode = 'P0001';
  end if;

  for e in select * from jsonb_array_elements(v_opts) loop
    v_supplier := nullif(e->>'supplierId', '')::uuid;
    v_package := nullif(e->>'packageKey', '')::uuid;
    if v_supplier is null and v_package is null then
      raise exception 'Choose a supplier, a package or both.' using errcode = 'P0001';
    end if;
    -- Kept as it is: an active combination may stay.
    continue when exists (select 1 from public.organization_input_product_options o
                           where o.organization_product_id = v_row.id and o.status = 'active'
                             and o.supplier_id is not distinct from v_supplier and o.package_key is not distinct from v_package);
    if v_product.status <> 'published' then
      raise exception 'This product is archived: suppliers and packages can''t be added.' using errcode = 'P0001';
    end if;
    if v_supplier is not null and not exists (select 1 from public.input_suppliers where id = v_supplier and status = 'active') then
      raise exception 'Choose a supplier from the directory.' using errcode = 'P0001';
    end if;
    if v_package is not null and not exists (select 1 from public.input_version_packages
                                              where version_id = v_product.published_version_id and package_key = v_package) then
      raise exception 'That package isn''t one of this product''s packages.' using errcode = 'P0001';
    end if;
  end loop;

  select coalesce(jsonb_agg(jsonb_build_object('supplierId', o.supplier_id, 'packageKey', o.package_key,
           'supplierProductCode', o.supplier_product_code, 'preferred', o.preferred) order by o.created_at), '[]')
    into v_before
    from public.organization_input_product_options o where o.organization_product_id = v_row.id and o.status = 'active';

  update public.organization_input_product_options o
     set preferred = false, updated_by = p_actor, updated_at = now()
   where o.organization_product_id = v_row.id and o.preferred;
  update public.organization_input_product_options o
     set status = 'inactive', updated_by = p_actor, updated_at = now()
   where o.organization_product_id = v_row.id and o.status = 'active'
     and not exists (select 1 from jsonb_array_elements(v_opts) x
                      where nullif(x->>'supplierId', '')::uuid is not distinct from o.supplier_id
                        and nullif(x->>'packageKey', '')::uuid is not distinct from o.package_key);
  insert into public.organization_input_product_options (organization_id, organization_product_id, product_id, supplier_id, package_key,
                                                         supplier_product_code, notes, preferred, created_by, updated_by)
  select p_org, v_row.id, p_product_id, nullif(x->>'supplierId', '')::uuid, nullif(x->>'packageKey', '')::uuid,
         nullif(btrim(coalesce(x->>'supplierProductCode', '')), ''), nullif(btrim(coalesce(x->>'notes', '')), ''),
         coalesce((x->>'preferred')::boolean, false), p_actor, p_actor
    from jsonb_array_elements(v_opts) x
  on conflict (organization_product_id, supplier_id, package_key) do update
     set supplier_product_code = excluded.supplier_product_code, notes = excluded.notes, preferred = excluded.preferred,
         status = 'active', updated_by = p_actor, updated_at = now();

  select coalesce(jsonb_agg(jsonb_build_object('supplierId', o.supplier_id, 'packageKey', o.package_key,
           'supplierProductCode', o.supplier_product_code, 'preferred', o.preferred) order by o.created_at), '[]')
    into v_after
    from public.organization_input_product_options o where o.organization_product_id = v_row.id and o.status = 'active';
  update public.organization_input_products set version = version + 1, updated_by = p_actor, updated_at = now()
   where id = v_row.id returning * into v_row;
  perform public.input_catalog_log(p_org, v_row.id, p_product_id, null, 'options_changed', p_actor,
    jsonb_build_object('before', v_before, 'after', v_after));
  return jsonb_build_object('productId', p_product_id, 'version', v_row.version);
end;
$$;

-- Acknowledge the version a person reviewed. It must be the current
-- published version: nobody acknowledges a version they didn't see.
create or replace function public.input_catalog_acknowledge(p_org uuid, p_actor uuid, p_product_id uuid, p_version_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.organization_input_products%rowtype;
  v_current uuid;
  v_kind text;
begin
  perform public.input_catalog_check_member(p_org, p_actor);
  v_row := public.input_catalog_lock_row(p_org, p_product_id, null);
  select published_version_id into v_current from public.input_products where id = p_product_id for share;
  if p_version_id is distinct from v_current then
    raise exception 'A newer version was published since you loaded it; review it first.' using errcode = 'P0001';
  end if;
  if v_row.acknowledged_version_id = v_current then
    return jsonb_build_object('productId', p_product_id, 'version', v_row.version);
  end if;
  v_kind := case when v_row.acknowledged_version_id is null then 'first'
                 else public.input_catalog_change_kind(v_row.acknowledged_version_id, v_current) end;
  update public.organization_input_products
     set acknowledged_version_id = v_current, acknowledged_by = p_actor, acknowledged_at = now(),
         version = version + 1, updated_by = p_actor, updated_at = now()
   where id = v_row.id returning * into v_row;
  perform public.input_catalog_log(p_org, v_row.id, p_product_id, null, 'acknowledged', p_actor,
    jsonb_build_object('versionNumber', (select version_number from public.input_product_versions where id = v_current),
                       'change', v_kind));
  return jsonb_build_object('productId', p_product_id, 'version', v_row.version);
end;
$$;

-- The organization's private account reference and notes for a supplier.
create or replace function public.input_catalog_save_supplier_account(p_org uuid, p_actor uuid, p_supplier_id uuid,
                                                                      p_expected_version integer, p_account_reference text, p_notes text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.organization_input_supplier_accounts%rowtype;
  v_ref text := nullif(btrim(coalesce(p_account_reference, '')), '');
  v_notes text := nullif(btrim(coalesce(p_notes, '')), '');
begin
  perform public.input_catalog_check_member(p_org, p_actor);
  perform pg_advisory_xact_lock(hashtext('organization_input_supplier:' || p_org::text || ':' || p_supplier_id::text));
  select * into v_row from public.organization_input_supplier_accounts
   where organization_id = p_org and supplier_id = p_supplier_id for update;
  if v_row.id is null then
    if not exists (select 1 from public.input_suppliers where id = p_supplier_id and status = 'active') then
      raise exception 'Not found: choose a supplier from the directory.' using errcode = 'P0001';
    end if;
    if p_expected_version is not null then
      raise exception 'These settings changed since you loaded them.' using errcode = 'P0001';
    end if;
    insert into public.organization_input_supplier_accounts (organization_id, supplier_id, account_reference, notes, created_by, updated_by)
    values (p_org, p_supplier_id, v_ref, v_notes, p_actor, p_actor) returning * into v_row;
  else
    if p_expected_version is distinct from v_row.version then
      raise exception 'These settings changed since you loaded them.' using errcode = 'P0001';
    end if;
    if (v_ref, v_notes) is not distinct from (v_row.account_reference, v_row.notes) then
      return jsonb_build_object('supplierId', p_supplier_id, 'version', v_row.version);
    end if;
    update public.organization_input_supplier_accounts
       set account_reference = v_ref, notes = v_notes, version = version + 1, updated_by = p_actor, updated_at = now()
     where id = v_row.id returning * into v_row;
  end if;
  perform public.input_catalog_log(p_org, null, null, p_supplier_id, 'supplier_account_changed', p_actor, '{}');
  return jsonb_build_object('supplierId', p_supplier_id, 'version', v_row.version);
end;
$$;

-- ── grants: the server reads; only the writers above change anything ─────────
do $$
declare
  t text;
  f regprocedure;
begin
  foreach t in array array['organization_input_products', 'organization_input_product_options',
                           'organization_input_supplier_accounts', 'organization_input_product_events'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from anon, authenticated, public, service_role', t);
    execute format('grant select on table public.%I to service_role', t);
  end loop;
  for f in select p.oid::regprocedure from pg_proc p
            where p.pronamespace = 'public'::regnamespace
              and (p.proname like 'input\_catalog\_%' or p.proname like 'organization\_input\_%') loop
    execute format('revoke all on function %s from anon, authenticated, public, service_role', f);
  end loop;
end $$;

grant execute on function public.input_catalog_search(uuid, jsonb) to service_role;
grant execute on function public.input_catalog_product(uuid, uuid, uuid) to service_role;
grant execute on function public.input_catalog_document(uuid, uuid) to service_role;
grant execute on function public.input_catalog_filters(uuid) to service_role;
grant execute on function public.input_catalog_enable(uuid, uuid, uuid) to service_role;
grant execute on function public.input_catalog_disable(uuid, uuid, uuid, integer) to service_role;
grant execute on function public.input_catalog_save_settings(uuid, uuid, uuid, integer, text, text) to service_role;
grant execute on function public.input_catalog_set_options(uuid, uuid, uuid, integer, jsonb) to service_role;
grant execute on function public.input_catalog_acknowledge(uuid, uuid, uuid, uuid) to service_role;
grant execute on function public.input_catalog_save_supplier_account(uuid, uuid, uuid, integer, text, text) to service_role;
-- Read helpers the reads above call (they run as the caller).
grant execute on function public.input_catalog_document_set(uuid, text[]) to service_role;
grant execute on function public.input_catalog_change_kind(uuid, uuid) to service_role;
grant execute on function public.input_catalog_version_json(uuid) to service_role;
grant execute on function public.input_catalog_mine_json(public.organization_input_products, uuid) to service_role;

-- ── end state ────────────────────────────────────────────────────────────────
do $$
declare
  t text;
begin
  foreach t in array array['organization_input_products', 'organization_input_product_options',
                           'organization_input_supplier_accounts', 'organization_input_product_events'] loop
    if not (select relrowsecurity from pg_class where oid = ('public.' || t)::regclass) then
      raise exception '0181 aborted: row level security is off on public.%', t;
    end if;
    if exists (select 1 from pg_policy where polrelid = ('public.' || t)::regclass) then
      raise exception '0181 aborted: unexpected policy on public.%', t;
    end if;
    if has_table_privilege('anon', 'public.' || t, 'select, insert, update, delete, truncate, references, trigger')
       or has_table_privilege('authenticated', 'public.' || t, 'select, insert, update, delete, truncate, references, trigger') then
      raise exception '0181 aborted: a customer role can reach public.%', t;
    end if;
    if has_table_privilege('service_role', 'public.' || t, 'insert, update, delete, truncate, references, trigger') then
      raise exception '0181 aborted: service_role can write public.% directly', t;
    end if;
    if not exists (select 1 from pg_trigger where tgrelid = ('public.' || t)::regclass and not tgisinternal and (tgtype & 32) <> 0) then
      raise exception '0181 aborted: public.% has no truncate guard', t;
    end if;
  end loop;
  if exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace
              and (p.proname like 'input\_%' or p.proname like 'organization\_input\_%')
              and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))) then
    raise exception '0181 aborted: a customer role can run a product library function';
  end if;
  -- The global libraries stay free of organization, price and cost data.
  if exists (select 1 from pg_attribute a join pg_class c on c.oid = a.attrelid
              where c.relnamespace = 'public'::regnamespace and c.relname like 'input\_%' and a.attnum > 0 and not a.attisdropped
                and a.attname ~ '(price|cost|currency|amount_paid|discount|organization)') then
    raise exception '0181 aborted: a price, cost or organization column exists in the product libraries';
  end if;
  -- No price or inventory yet in the organization tables either.
  if exists (select 1 from pg_attribute a join pg_class c on c.oid = a.attrelid
              where c.relnamespace = 'public'::regnamespace and c.relname like 'organization\_input\_%' and a.attnum > 0 and not a.attisdropped
                and a.attname ~ '(price|cost|currency|discount|inventory|quantity_on_hand)') then
    raise exception '0181 aborted: a price or inventory column exists in the organization product tables';
  end if;
end $$;

commit;
