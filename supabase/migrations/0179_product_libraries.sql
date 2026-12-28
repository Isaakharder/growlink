-- Migration 0179: Product Libraries (A3b-1): GrowLink's central crop protection
-- and biological product libraries, managed only by GrowLink Owner and the
-- platform staff Owner delegates to (0178). Nothing here is visible to customers.
--
-- Naming: the existing catalog_products / organization_products (0148) are CROP
-- products (bell peppers, cucumbers…). These libraries use the input_ prefix.
--
--   input_regulatory_authorities   country + authority + number format (Canada/PMRA now;
--                                  more by a later migration, no restructuring)
--   input_manufacturers, input_suppliers
--                                  the directory: never deleted while referenced
--   input_products                 stable product identity: library, status,
--                                  published-version and draft pointers
--   input_product_versions         every version of a product: draft, published,
--                                  superseded or discarded
--   input_version_*                what a version says: alternate names, active
--                                  ingredients, registrations, documents, approved
--                                  label uses, organisms, targets, manufacturer
--                                  release recommendations, packages and contents
--   input_registrations            registration identity (country, authority,
--                                  number): one product identity per registration
--   input_documents                labels, product sheets, safety data sheets and
--                                  photos (files in the private input-library bucket)
--   input_product_suppliers        who sells a product (no prices)
--   input_duplicate_reviews        documented manual duplicate decisions (append-only)
--   input_library_events           history of every change (append-only)
--
-- Rules the database enforces, for every caller:
--   * a version that is published (or superseded, or discarded) can't be changed,
--     and neither can anything it contains; publishing never deletes a version
--   * a document's file can't be replaced and a referenced document can't be
--     deleted, in the table or in Storage; a verification can be recorded once
--     and never edited
--   * one product identity per (country, authority, registration number)
--   * an approved use and a release recommendation reference the document they
--     came from, of the same product
--   * unknown values stay null: no numeric column has a default
--   * no price or cost column exists in any input_ table (checked at the end)
--   * service_role can only read; the input_* SECURITY DEFINER functions are the
--     only writers and record every change in input_library_events
--
-- Trust boundary (as 0178): the server decides who may act (platform
-- permissions, MFA) and passes the actor and their MFA level; the database
-- records them and refuses inconsistent calls (no actor, no reason, publishing,
-- archiving or restoring without aal2) but cannot verify them.
--
-- Rollback (removes the libraries and their files' records; the bucket's files
-- must be removed separately):
-- begin;
-- drop table if exists public.input_library_events, public.input_duplicate_reviews,
--   public.input_product_suppliers, public.input_version_package_contents, public.input_version_packages,
--   public.input_version_release_recommendations, public.input_version_targets, public.input_version_organisms,
--   public.input_version_uses, public.input_version_registrations, public.input_version_documents,
--   public.input_version_actives, public.input_version_names cascade;
-- alter table if exists public.input_products drop constraint if exists input_products_published_fkey,
--   drop constraint if exists input_products_draft_fkey;
-- drop table if exists public.input_documents, public.input_registrations, public.input_product_versions,
--   public.input_products, public.input_suppliers, public.input_manufacturers,
--   public.input_regulatory_authorities cascade;
-- drop trigger if exists input_library_files_guard on storage.objects;
-- drop function if exists ... (every public.input_* function);
-- delete from storage.buckets where id = 'input-library';  -- only when empty
-- commit;

begin;

-- ── helpers ──────────────────────────────────────────────────────────────────

-- Name used to find duplicates: lower case, "&" as "and", legal suffixes and
-- punctuation removed. "BioWorks, Inc." and "Bioworks Inc" match.
create or replace function public.input_normalize_name(p text)
returns text
language sql
immutable
set search_path = public
as $$
  select btrim(regexp_replace(
           regexp_replace(
             regexp_replace(lower(coalesce(p, '')), '&', ' and ', 'g'),
             '\m(inc|incorporated|ltd|limited|llc|llp|corp|corporation|co|company|gmbh|ag|sa|bv|nv|plc|ulc)\M', ' ', 'g'),
           '[^a-z0-9]+', '', 'g'));
$$;

-- Registration numbers compare without spaces, dashes or leading zeros.
create or replace function public.input_normalize_registration(p text)
returns text
language sql
immutable
set search_path = public
as $$
  select nullif(regexp_replace(regexp_replace(upper(coalesce(p, '')), '[^0-9A-Z]', '', 'g'), '^0+', ''), '');
$$;

-- ── regulatory authorities ───────────────────────────────────────────────────
create table if not exists public.input_regulatory_authorities (
  country_code    text not null check (country_code ~ '^[A-Z]{2}$'),
  authority_code  text not null check (authority_code ~ '^[A-Z][A-Z0-9_]*$'),
  name            text not null,
  number_label    text not null,
  number_pattern  text not null,
  primary key (country_code, authority_code)
);
insert into public.input_regulatory_authorities (country_code, authority_code, name, number_label, number_pattern)
values ('CA', 'PMRA', 'Pest Management Regulatory Agency (Health Canada)', 'PCP registration number', '^[0-9]{1,6}$')
on conflict (country_code, authority_code) do nothing;

-- ── directory ────────────────────────────────────────────────────────────────
create table if not exists public.input_manufacturers (
  id               uuid primary key default gen_random_uuid(),
  name             text not null check (char_length(btrim(name)) between 1 and 200),
  normalized_name  text not null,
  country_code     text check (country_code ~ '^[A-Z]{2}$'),
  website          text check (char_length(website) <= 300),
  notes            text check (char_length(notes) <= 2000),
  status           text not null default 'active' check (status in ('active', 'archived')),
  version          integer not null default 1 check (version >= 1),
  created_by       uuid not null,
  created_at       timestamptz not null default now(),
  updated_by       uuid not null,
  updated_at       timestamptz not null default now()
);
create index if not exists input_manufacturers_normalized_idx on public.input_manufacturers (normalized_name);

create table if not exists public.input_suppliers (
  id               uuid primary key default gen_random_uuid(),
  name             text not null check (char_length(btrim(name)) between 1 and 200),
  normalized_name  text not null,
  country_code     text check (country_code ~ '^[A-Z]{2}$'),
  regions          text[] not null default '{}',
  website          text check (char_length(website) <= 300),
  contact_email    text check (char_length(contact_email) <= 320),
  contact_phone    text check (char_length(contact_phone) <= 40),
  notes            text check (char_length(notes) <= 2000),
  status           text not null default 'active' check (status in ('active', 'archived')),
  version          integer not null default 1 check (version >= 1),
  created_by       uuid not null,
  created_at       timestamptz not null default now(),
  updated_by       uuid not null,
  updated_at       timestamptz not null default now()
);
create index if not exists input_suppliers_normalized_idx on public.input_suppliers (normalized_name);

create or replace function public.input_directory_normalize()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.name := btrim(new.name);
  new.normalized_name := public.input_normalize_name(new.name);
  return new;
end;
$$;
drop trigger if exists input_manufacturers_normalize on public.input_manufacturers;
create trigger input_manufacturers_normalize before insert or update on public.input_manufacturers
  for each row execute function public.input_directory_normalize();
drop trigger if exists input_suppliers_normalize on public.input_suppliers;
create trigger input_suppliers_normalize before insert or update on public.input_suppliers
  for each row execute function public.input_directory_normalize();

-- ── products and versions ────────────────────────────────────────────────────
create table if not exists public.input_products (
  id                    uuid primary key default gen_random_uuid(),
  library               text not null check (library in ('crop_protection', 'biological')),
  status                text not null default 'draft' check (status in ('draft', 'published', 'archived')),
  published_version_id  uuid,
  draft_version_id      uuid,
  version               integer not null default 1 check (version >= 1),
  created_by            uuid not null,
  created_at            timestamptz not null default now(),
  updated_by            uuid not null,
  updated_at            timestamptz not null default now(),
  archived_by           uuid,
  archived_at           timestamptz,
  constraint input_products_published_needs_version check (status <> 'published' or published_version_id is not null)
);

create table if not exists public.input_product_versions (
  id                   uuid primary key default gen_random_uuid(),
  product_id           uuid not null references public.input_products(id) on delete restrict,
  state                text not null default 'draft' check (state in ('draft', 'published', 'superseded', 'discarded')),
  version_number       integer check (version_number >= 1),
  based_on_version_id  uuid references public.input_product_versions(id) on delete restrict,
  trade_name           text not null default '' check (char_length(trade_name) <= 200),
  manufacturer_id      uuid references public.input_manufacturers(id) on delete restrict,
  -- crop protection
  category             text check (category in ('insecticide', 'acaricide', 'fungicide', 'bactericide', 'nematicide',
                         'herbicide', 'plant_growth_regulator', 'adjuvant', 'disinfectant', 'molluscicide', 'other')),
  classification       text check (classification in ('conventional', 'microbial', 'biochemical', 'other')),
  formulation          text check (char_length(formulation) <= 80),
  -- biological
  carrier_material     text check (char_length(carrier_material) <= 200),
  storage_temp_min_c   numeric check (storage_temp_min_c between -80 and 60),
  storage_temp_max_c   numeric check (storage_temp_max_c between -80 and 60),
  shelf_life_days      integer check (shelf_life_days >= 0),
  release_methods      text[] not null default '{}',
  description          text check (char_length(description) <= 4000),
  notes                text check (char_length(notes) <= 4000),
  created_by           uuid not null,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  published_by         uuid,
  published_at         timestamptz,
  publish_reason       text,
  constraint input_product_versions_id_product_key unique (id, product_id),
  constraint input_product_versions_number_key unique (product_id, version_number),
  constraint input_product_versions_temp_range check (storage_temp_min_c is null or storage_temp_max_c is null or storage_temp_min_c <= storage_temp_max_c),
  constraint input_product_versions_published_numbered check (state in ('draft', 'discarded') or (version_number is not null and published_at is not null))
);
create unique index if not exists input_product_versions_one_draft on public.input_product_versions (product_id) where state = 'draft';
create unique index if not exists input_product_versions_one_published on public.input_product_versions (product_id) where state = 'published';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'input_products_published_fkey') then
    alter table public.input_products add constraint input_products_published_fkey
      foreign key (published_version_id, id) references public.input_product_versions (id, product_id);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'input_products_draft_fkey') then
    alter table public.input_products add constraint input_products_draft_fkey
      foreign key (draft_version_id, id) references public.input_product_versions (id, product_id);
  end if;
end $$;

-- ── registrations and documents (product level) ──────────────────────────────
create table if not exists public.input_registrations (
  id                   uuid primary key default gen_random_uuid(),
  product_id           uuid not null references public.input_products(id) on delete restrict,
  country_code         text not null,
  authority_code       text not null,
  registration_number  text not null check (char_length(btrim(registration_number)) between 1 and 40),
  normalized_number    text not null,
  created_by           uuid not null,
  created_at           timestamptz not null default now(),
  constraint input_registrations_authority_fkey foreign key (country_code, authority_code)
    references public.input_regulatory_authorities (country_code, authority_code),
  constraint input_registrations_identity_key unique (country_code, authority_code, normalized_number),
  constraint input_registrations_id_product_key unique (id, product_id)
);

create table if not exists public.input_documents (
  id                 uuid primary key default gen_random_uuid(),
  product_id         uuid not null references public.input_products(id) on delete restrict,
  kind               text not null check (kind in ('label', 'product_sheet', 'safety_data_sheet', 'product_photo', 'package_photo', 'other')),
  storage_path       text not null unique,
  sha256             text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  size_bytes         bigint not null check (size_bytes > 0),
  mime_type          text not null check (mime_type in ('application/pdf', 'image/jpeg', 'image/png', 'image/webp')),
  original_filename  text not null check (char_length(original_filename) <= 200),
  title              text check (char_length(title) <= 200),
  source_url         text check (char_length(source_url) <= 1000),
  document_date      date,
  verified_by        uuid,
  verified_at        timestamptz,
  verification_note  text check (char_length(verification_note) <= 1000),
  created_by         uuid not null,
  created_at         timestamptz not null default now(),
  constraint input_documents_id_product_key unique (id, product_id),
  constraint input_documents_one_file_per_product unique (product_id, sha256),
  constraint input_documents_verified_together check ((verified_at is null) = (verified_by is null) and (verified_at is null) = (verification_note is null)),
  constraint input_documents_verifiable_kind check (verified_at is null or kind in ('label', 'product_sheet', 'safety_data_sheet'))
);

-- ── what a version says ──────────────────────────────────────────────────────
create table if not exists public.input_version_names (
  id          uuid primary key default gen_random_uuid(),
  version_id  uuid not null references public.input_product_versions(id) on delete cascade,
  position    integer not null,
  name        text not null check (char_length(btrim(name)) between 1 and 200),
  name_type   text not null check (name_type in ('alternate_trade_name', 'former_name')),
  note        text check (char_length(note) <= 500)
);

create table if not exists public.input_version_actives (
  id                  uuid primary key default gen_random_uuid(),
  version_id          uuid not null references public.input_product_versions(id) on delete cascade,
  position            integer not null,
  ingredient_name     text not null check (char_length(btrim(ingredient_name)) between 1 and 200),
  strain              text check (char_length(strain) <= 120),
  concentration_value numeric check (concentration_value >= 0),
  concentration_unit  text check (concentration_unit in ('g/L', 'g/kg', '%w/w', '%w/v', '%v/v', 'CFU/g', 'CFU/mL', 'spores/g', 'IU/mg', 'other')),
  resistance_scheme   text check (resistance_scheme in ('IRAC', 'FRAC', 'HRAC')),
  resistance_group    text check (char_length(resistance_group) <= 20),
  constraint input_version_actives_group check ((resistance_scheme is null) = (resistance_group is null))
);

create table if not exists public.input_version_registrations (
  id                   uuid primary key default gen_random_uuid(),
  version_id           uuid not null,
  product_id           uuid not null,
  registration_id      uuid not null,
  position             integer not null,
  registrant           text check (char_length(registrant) <= 200),
  registration_status  text check (registration_status in ('registered', 'discontinued', 'suspended', 'cancelled', 'unknown')),
  label_document_id    uuid,
  constraint input_version_registrations_version_fkey foreign key (version_id, product_id)
    references public.input_product_versions (id, product_id) on delete cascade,
  constraint input_version_registrations_registration_fkey foreign key (registration_id, product_id)
    references public.input_registrations (id, product_id) on delete restrict,
  constraint input_version_registrations_label_fkey foreign key (label_document_id, product_id)
    references public.input_documents (id, product_id) on delete restrict,
  constraint input_version_registrations_once unique (version_id, registration_id)
);

create table if not exists public.input_version_documents (
  version_id   uuid not null,
  product_id   uuid not null,
  document_id  uuid not null,
  role         text not null check (role in ('label', 'product_sheet', 'safety_data_sheet', 'product_photo', 'package_photo', 'other')),
  position     integer not null default 0,
  primary key (version_id, document_id),
  constraint input_version_documents_version_fkey foreign key (version_id, product_id)
    references public.input_product_versions (id, product_id) on delete cascade,
  constraint input_version_documents_document_fkey foreign key (document_id, product_id)
    references public.input_documents (id, product_id) on delete restrict
);

-- Approved uses, exactly as the verified label states them. Every value is
-- nullable: unknown stays unknown, never zero.
create table if not exists public.input_version_uses (
  id                        uuid primary key default gen_random_uuid(),
  version_id                uuid not null,
  product_id                uuid not null,
  position                  integer not null,
  label_document_id         uuid not null,
  registration_id           uuid,
  crop                      text not null check (char_length(btrim(crop)) between 1 and 120),
  crop_group                text check (char_length(crop_group) <= 120),
  environment               text check (environment in ('greenhouse', 'outdoor', 'greenhouse_and_outdoor', 'other')),
  targets                   text[] not null default '{}',
  application_methods       text[] not null default '{}',
  rate_min                  numeric check (rate_min >= 0),
  rate_max                  numeric check (rate_max >= 0),
  rate_unit                 text check (rate_unit in ('mL', 'L', 'g', 'kg', '%', 'other')),
  rate_basis                text check (rate_basis in ('per_hectare', 'per_acre', 'per_100m2', 'per_m2', 'per_1000L_water',
                              'per_100L_water', 'per_L_water', 'per_plant', 'of_spray_solution', 'other')),
  rei_hours                 numeric check (rei_hours >= 0),
  rei_note                  text check (char_length(rei_note) <= 300),
  phi_days                  numeric check (phi_days >= 0),
  phi_note                  text check (char_length(phi_note) <= 300),
  max_applications          integer check (max_applications >= 0),
  max_applications_period   text check (max_applications_period in ('crop_cycle', 'season', 'year', 'other')),
  min_interval_days         numeric check (min_interval_days >= 0),
  max_cumulative_quantity   numeric check (max_cumulative_quantity >= 0),
  max_cumulative_unit       text check (max_cumulative_unit in ('mL', 'L', 'g', 'kg', 'other')),
  max_cumulative_basis      text check (max_cumulative_basis in ('per_hectare', 'per_acre', 'per_100m2', 'per_m2', 'per_crop_cycle', 'per_season', 'per_year', 'other')),
  restrictions              text check (char_length(restrictions) <= 4000),
  special_instructions      text check (char_length(special_instructions) <= 4000),
  label_page_reference      text check (char_length(label_page_reference) <= 120),
  constraint input_version_uses_version_fkey foreign key (version_id, product_id)
    references public.input_product_versions (id, product_id) on delete cascade,
  constraint input_version_uses_label_fkey foreign key (label_document_id, product_id)
    references public.input_documents (id, product_id) on delete restrict,
  constraint input_version_uses_registration_fkey foreign key (registration_id, product_id)
    references public.input_registrations (id, product_id) on delete restrict,
  constraint input_version_uses_rate_order check (rate_min is null or rate_max is null or rate_min <= rate_max),
  constraint input_version_uses_rate_unit check ((rate_min is null and rate_max is null) or rate_unit is not null)
);

create table if not exists public.input_version_organisms (
  id               uuid primary key default gen_random_uuid(),
  version_id       uuid not null references public.input_product_versions(id) on delete cascade,
  position         integer not null,
  scientific_name  text not null check (char_length(btrim(scientific_name)) between 1 and 200),
  common_name      text check (char_length(common_name) <= 200),
  organism_type    text check (organism_type in ('insect', 'mite', 'nematode', 'other')),
  strain           text check (char_length(strain) <= 120),
  life_stage       text check (char_length(life_stage) <= 120),
  constraint input_version_organisms_id_version_key unique (id, version_id)
);

create table if not exists public.input_version_targets (
  id           uuid primary key default gen_random_uuid(),
  version_id   uuid not null references public.input_product_versions(id) on delete cascade,
  position     integer not null,
  target_name  text not null check (char_length(btrim(target_name)) between 1 and 200),
  notes        text check (char_length(notes) <= 500)
);

-- Manufacturer recommendations (not legally approved label instructions).
create table if not exists public.input_version_release_recommendations (
  id                  uuid primary key default gen_random_uuid(),
  version_id          uuid not null,
  product_id          uuid not null,
  position            integer not null,
  source_document_id  uuid not null,
  organism_id         uuid,
  target_name         text check (char_length(target_name) <= 200),
  situation           text check (situation in ('preventative', 'curative', 'both')),
  rate_min            numeric check (rate_min >= 0),
  rate_max            numeric check (rate_max >= 0),
  rate_quantity_unit  text check (rate_quantity_unit in ('organisms', 'sachets', 'cards', 'bottles', 'g', 'mL', 'other')),
  rate_basis          text check (rate_basis in ('per_m2', 'per_100m2', 'per_hectare', 'per_plant', 'per_row_m', 'per_hotspot', 'other')),
  interval_days       numeric check (interval_days >= 0),
  frequency_note      text check (char_length(frequency_note) <= 300),
  notes               text check (char_length(notes) <= 2000),
  constraint input_version_release_recommendations_version_fkey foreign key (version_id, product_id)
    references public.input_product_versions (id, product_id) on delete cascade,
  constraint input_version_release_recommendations_source_fkey foreign key (source_document_id, product_id)
    references public.input_documents (id, product_id) on delete restrict,
  constraint input_version_release_recommendations_organism_fkey foreign key (organism_id, version_id)
    references public.input_version_organisms (id, version_id) on delete cascade,
  constraint input_version_release_recommendations_rate_order check (rate_min is null or rate_max is null or rate_min <= rate_max),
  constraint input_version_release_recommendations_rate_unit check ((rate_min is null and rate_max is null) or rate_quantity_unit is not null)
);

-- Packages. package_key stays the same across a product's versions, so later
-- per-organization prices (A4) can refer to "this package" over time.
create table if not exists public.input_version_packages (
  id                  uuid primary key default gen_random_uuid(),
  version_id          uuid not null references public.input_product_versions(id) on delete cascade,
  package_key         uuid not null,
  position            integer not null,
  size_value          numeric check (size_value > 0),
  size_unit           text check (size_unit in ('mL', 'L', 'US_gal', 'g', 'kg', 'lb', 'count')),
  canonical_quantity  numeric generated always as (
    size_value * case size_unit when 'mL' then 1 when 'L' then 1000 when 'US_gal' then 3785.411784
                                when 'g' then 1 when 'kg' then 1000 when 'lb' then 453.59237 when 'count' then 1 end) stored,
  canonical_unit      text generated always as (
    case when size_unit in ('mL', 'L', 'US_gal') then 'mL' when size_unit in ('g', 'kg', 'lb') then 'g'
         when size_unit = 'count' then 'count' end) stored,
  container_type      text check (char_length(container_type) <= 80),
  gtin                text check (gtin ~ '^[0-9]{8}$|^[0-9]{12,14}$'),
  manufacturer_sku    text check (char_length(manufacturer_sku) <= 80),
  notes               text check (char_length(notes) <= 1000),
  constraint input_version_packages_key unique (version_id, package_key),
  constraint input_version_packages_id_version_key unique (id, version_id),
  constraint input_version_packages_size check ((size_value is null) = (size_unit is null))
);

create table if not exists public.input_version_package_contents (
  id           uuid primary key default gen_random_uuid(),
  version_id   uuid not null,
  package_id   uuid not null,
  organism_id  uuid not null,
  quantity     numeric check (quantity > 0),
  unit         text check (unit in ('organisms', 'g', 'mL', 'other')),
  constraint input_version_package_contents_package_fkey foreign key (package_id, version_id)
    references public.input_version_packages (id, version_id) on delete cascade,
  constraint input_version_package_contents_organism_fkey foreign key (organism_id, version_id)
    references public.input_version_organisms (id, version_id) on delete cascade,
  constraint input_version_package_contents_once unique (package_id, organism_id),
  constraint input_version_package_contents_unit check (quantity is null or unit is not null)
);

-- ── suppliers of a product (no prices) ───────────────────────────────────────
create table if not exists public.input_product_suppliers (
  id            uuid primary key default gen_random_uuid(),
  product_id    uuid not null references public.input_products(id) on delete restrict,
  supplier_id   uuid not null references public.input_suppliers(id) on delete restrict,
  package_key   uuid,
  supplier_sku  text check (char_length(supplier_sku) <= 80),
  status        text not null default 'active' check (status in ('active', 'inactive')),
  notes         text check (char_length(notes) <= 1000),
  created_by    uuid not null,
  created_at    timestamptz not null default now(),
  updated_by    uuid not null,
  updated_at    timestamptz not null default now(),
  constraint input_product_suppliers_once unique nulls not distinct (product_id, supplier_id, package_key)
);

-- ── duplicate reviews and history (append-only) ──────────────────────────────
create table if not exists public.input_duplicate_reviews (
  id              uuid primary key default gen_random_uuid(),
  entity_type     text not null check (entity_type in ('product', 'manufacturer', 'supplier')),
  entity_low      uuid not null,
  entity_high     uuid not null,
  decision        text not null check (decision in ('not_duplicate', 'duplicate')),
  note            text not null check (char_length(note) between 3 and 1000),
  actor_user_id   uuid not null,
  actor_aal       text not null check (actor_aal in ('aal1', 'aal2')),
  created_at      timestamptz not null default now(),
  constraint input_duplicate_reviews_ordered check (entity_low < entity_high)
);
create index if not exists input_duplicate_reviews_pair_idx on public.input_duplicate_reviews (entity_type, entity_low, entity_high, created_at desc);

create table if not exists public.input_library_events (
  id              uuid primary key default gen_random_uuid(),
  entity_type     text not null check (entity_type in ('product', 'manufacturer', 'supplier', 'document', 'duplicate_review')),
  entity_id       uuid not null,
  product_id      uuid,
  action          text not null,
  actor_user_id   uuid not null,
  actor_aal       text not null check (actor_aal in ('aal1', 'aal2')),
  reason          text not null check (char_length(reason) between 3 and 500),
  details         jsonb not null default '{}',
  created_at      timestamptz not null default now()
);
create index if not exists input_library_events_created_idx on public.input_library_events (created_at desc);
create index if not exists input_library_events_entity_idx on public.input_library_events (entity_id, created_at desc);
create index if not exists input_library_events_product_idx on public.input_library_events (product_id, created_at desc);

-- Indexes for search and references.
create index if not exists input_product_versions_product_idx on public.input_product_versions (product_id);
create index if not exists input_product_versions_manufacturer_idx on public.input_product_versions (manufacturer_id);
create index if not exists input_version_names_version_idx on public.input_version_names (version_id);
create index if not exists input_version_actives_version_idx on public.input_version_actives (version_id);
create index if not exists input_version_registrations_version_idx on public.input_version_registrations (version_id);
create index if not exists input_version_documents_document_idx on public.input_version_documents (document_id);
create index if not exists input_version_uses_version_idx on public.input_version_uses (version_id);
create index if not exists input_version_organisms_version_idx on public.input_version_organisms (version_id);
create index if not exists input_version_targets_version_idx on public.input_version_targets (version_id);
create index if not exists input_version_release_recommendations_version_idx on public.input_version_release_recommendations (version_id);
create index if not exists input_version_packages_version_idx on public.input_version_packages (version_id);
create index if not exists input_version_packages_gtin_idx on public.input_version_packages (gtin) where gtin is not null;
create index if not exists input_documents_product_idx on public.input_documents (product_id);
create index if not exists input_product_suppliers_supplier_idx on public.input_product_suppliers (supplier_id);

-- ── protections ──────────────────────────────────────────────────────────────

-- A version that left the draft state can't change, except published →
-- superseded (when its successor is published); nothing else, and no deletes.
create or replace function public.input_versions_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Product versions can''t be deleted.' using errcode = '42501';
  end if;
  if new.product_id <> old.product_id or new.id <> old.id then
    raise exception 'A version can''t move to another product.' using errcode = '42501';
  end if;
  if old.state = 'draft' then
    return new;
  end if;
  if old.state = 'published' and new.state = 'superseded'
     and (to_jsonb(new) - 'state') = (to_jsonb(old) - 'state') then
    return new;
  end if;
  raise exception 'Published product versions can''t be changed.' using errcode = '42501';
end;
$$;
drop trigger if exists input_product_versions_guard on public.input_product_versions;
create trigger input_product_versions_guard before update or delete on public.input_product_versions
  for each row execute function public.input_versions_guard();

-- Anything a version contains can change only while the version is a draft.
create or replace function public.input_version_child_guard()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_state text;
begin
  if tg_op in ('UPDATE', 'DELETE') then
    select state into v_state from public.input_product_versions where id = old.version_id;
    -- A cascade from deleting the version itself is refused by input_versions_guard.
    if v_state is distinct from 'draft' and v_state is not null then
      raise exception 'Published product versions can''t be changed.' using errcode = '42501';
    end if;
  end if;
  if tg_op in ('INSERT', 'UPDATE') then
    select state into v_state from public.input_product_versions where id = new.version_id;
    if v_state is distinct from 'draft' then
      raise exception 'Published product versions can''t be changed.' using errcode = '42501';
    end if;
  end if;
  return coalesce(new, old);
end;
$$;
do $$
declare
  t text;
begin
  foreach t in array array['input_version_names', 'input_version_actives', 'input_version_registrations', 'input_version_documents',
                           'input_version_uses', 'input_version_organisms', 'input_version_targets',
                           'input_version_release_recommendations', 'input_version_packages', 'input_version_package_contents'] loop
    execute format('drop trigger if exists %I on public.%I', t || '_guard', t);
    execute format('create trigger %I before insert or update or delete on public.%I for each row execute function public.input_version_child_guard()', t || '_guard', t);
  end loop;
end $$;

-- A document's file and identity never change; a verification is recorded
-- once; metadata is fixed once verified; a document is never deleted.
create or replace function public.input_documents_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Product documents can''t be deleted.' using errcode = '42501';
  end if;
  if (new.id, new.product_id, new.kind, new.storage_path, new.sha256, new.size_bytes, new.mime_type, new.original_filename, new.created_by, new.created_at)
     is distinct from (old.id, old.product_id, old.kind, old.storage_path, old.sha256, old.size_bytes, old.mime_type, old.original_filename, old.created_by, old.created_at) then
    raise exception 'A document''s file can''t be replaced. Add a new document instead.' using errcode = '42501';
  end if;
  if old.verified_at is not null and (new.verified_at, new.verified_by, new.verification_note, new.title, new.source_url, new.document_date)
     is distinct from (old.verified_at, old.verified_by, old.verification_note, old.title, old.source_url, old.document_date) then
    raise exception 'A verified document can''t be changed.' using errcode = '42501';
  end if;
  return new;
end;
$$;
drop trigger if exists input_documents_guard on public.input_documents;
create trigger input_documents_guard before update or delete on public.input_documents
  for each row execute function public.input_documents_guard();

-- A registration identity never changes or moves; it is removed only by the
-- writer when no version refers to it (foreign keys refuse otherwise).
create or replace function public.input_registrations_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'INSERT' or new.registration_number is distinct from old.registration_number then
    if not exists (select 1 from public.input_regulatory_authorities a
                    where a.country_code = new.country_code and a.authority_code = new.authority_code
                      and btrim(new.registration_number) ~ a.number_pattern) then
      raise exception 'Registration number format isn''t valid for this authority.' using errcode = 'check_violation';
    end if;
    new.registration_number := btrim(new.registration_number);
    new.normalized_number := public.input_normalize_registration(new.registration_number);
  end if;
  if tg_op = 'UPDATE' and (new.id, new.product_id, new.country_code, new.authority_code, new.normalized_number)
     is distinct from (old.id, old.product_id, old.country_code, old.authority_code, old.normalized_number) then
    raise exception 'A registration can''t be changed or moved to another product.' using errcode = '42501';
  end if;
  return new;
end;
$$;
drop trigger if exists input_registrations_guard on public.input_registrations;
create trigger input_registrations_guard before insert or update on public.input_registrations
  for each row execute function public.input_registrations_guard();

-- Append-only history and duplicate decisions.
create or replace function public.input_append_only()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  raise exception 'Library history can''t be changed or deleted.' using errcode = '42501';
end;
$$;
drop trigger if exists input_library_events_no_update on public.input_library_events;
create trigger input_library_events_no_update before update or delete on public.input_library_events
  for each row execute function public.input_append_only();
drop trigger if exists input_duplicate_reviews_no_update on public.input_duplicate_reviews;
create trigger input_duplicate_reviews_no_update before update or delete on public.input_duplicate_reviews
  for each row execute function public.input_append_only();
drop trigger if exists input_library_events_no_truncate on public.input_library_events;
create trigger input_library_events_no_truncate before truncate on public.input_library_events
  for each statement execute function public.prevent_history_truncate();
drop trigger if exists input_duplicate_reviews_no_truncate on public.input_duplicate_reviews;
create trigger input_duplicate_reviews_no_truncate before truncate on public.input_duplicate_reviews
  for each statement execute function public.prevent_history_truncate();
-- Versions, documents and registrations are history too: never truncated.
do $$
declare
  t text;
begin
  foreach t in array array['input_products', 'input_product_versions', 'input_documents', 'input_registrations',
                           'input_manufacturers', 'input_suppliers', 'input_product_suppliers',
                           'input_version_names', 'input_version_actives', 'input_version_registrations', 'input_version_documents',
                           'input_version_uses', 'input_version_organisms', 'input_version_targets',
                           'input_version_release_recommendations', 'input_version_packages', 'input_version_package_contents'] loop
    execute format('drop trigger if exists %I on public.%I', t || '_no_truncate', t);
    execute format('create trigger %I before truncate on public.%I for each statement execute function public.prevent_history_truncate()', t || '_no_truncate', t);
  end loop;
end $$;

-- ── writer helpers ───────────────────────────────────────────────────────────

-- Every write names its actor and a reason; some need MFA. Returns the reason, trimmed.
create or replace function public.input_check_actor(p_actor uuid, p_aal text, p_reason text, p_need_mfa boolean)
returns text
language plpgsql
set search_path = public
as $$
declare
  v_reason text := btrim(coalesce(p_reason, ''));
begin
  if p_actor is null then
    raise exception 'The person making the change is required.' using errcode = 'P0001';
  end if;
  if p_aal is null or p_aal not in ('aal1', 'aal2') then
    raise exception 'Multi-factor authentication is required.' using errcode = 'P0001';
  end if;
  if p_need_mfa and p_aal <> 'aal2' then
    raise exception 'Multi-factor authentication is required.' using errcode = 'P0001';
  end if;
  if char_length(v_reason) < 3 then
    raise exception 'A reason is required.' using errcode = 'P0001';
  end if;
  if char_length(v_reason) > 500 then
    raise exception 'Keep the reason under 500 characters.' using errcode = 'P0001';
  end if;
  return v_reason;
end;
$$;

create or replace function public.input_log(p_entity_type text, p_entity_id uuid, p_product_id uuid, p_action text,
                                            p_actor uuid, p_aal text, p_reason text, p_details jsonb)
returns uuid
language sql
set search_path = public
as $$
  insert into public.input_library_events (entity_type, entity_id, product_id, action, actor_user_id, actor_aal, reason, details)
  values (p_entity_type, p_entity_id, p_product_id, p_action, p_actor, p_aal, p_reason, coalesce(p_details, '{}'))
  returning id;
$$;

-- The latest manual decision about a pair, or null.
create or replace function public.input_pair_decision(p_entity_type text, p_a uuid, p_b uuid)
returns text
language sql
stable
set search_path = public
as $$
  select r.decision from public.input_duplicate_reviews r
   where r.entity_type = p_entity_type and r.entity_low = least(p_a, p_b) and r.entity_high = greatest(p_a, p_b)
   order by r.created_at desc, r.id desc limit 1;
$$;

-- Records manual decisions [{otherId, decision, note}] for an entity.
create or replace function public.input_record_reviews(p_entity_type text, p_entity_id uuid, p_reviews jsonb, p_actor uuid, p_aal text)
returns void
language plpgsql
set search_path = public
as $$
declare
  e jsonb;
  v_other uuid;
  v_id uuid;
begin
  for e in select value from jsonb_array_elements(coalesce(p_reviews, '[]'::jsonb)) loop
    v_other := (e->>'otherId')::uuid;
    if v_other is null or v_other = p_entity_id then
      raise exception 'A duplicate review needs the other record.' using errcode = 'P0001';
    end if;
    if char_length(btrim(coalesce(e->>'note', ''))) < 3 then
      raise exception 'Explain each duplicate decision.' using errcode = 'P0001';
    end if;
    insert into public.input_duplicate_reviews (entity_type, entity_low, entity_high, decision, note, actor_user_id, actor_aal)
    values (p_entity_type, least(p_entity_id, v_other), greatest(p_entity_id, v_other),
            coalesce(e->>'decision', 'not_duplicate'), btrim(e->>'note'), p_actor, p_aal)
    returning id into v_id;
    perform public.input_log('duplicate_review', v_id, case when p_entity_type = 'product' then p_entity_id end,
                             'duplicate_reviewed', p_actor, p_aal, btrim(e->>'note'),
                             jsonb_build_object('entityType', p_entity_type, 'entityId', p_entity_id, 'otherId', v_other,
                                                'decision', coalesce(e->>'decision', 'not_duplicate')));
  end loop;
end;
$$;

-- ── directory writers ────────────────────────────────────────────────────────

-- Same-name directory records ("BioWorks Inc" / "Bioworks, Inc.") that have no
-- "not a duplicate" decision.
create or replace function public.input_directory_duplicates(p_kind text, p_id uuid, p_name text)
returns jsonb
language plpgsql
stable
set search_path = public
as $$
declare
  v_norm text := public.input_normalize_name(p_name);
  v_out jsonb;
begin
  if p_kind = 'manufacturer' then
    select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'name', m.name, 'status', m.status,
             'decision', public.input_pair_decision('manufacturer', coalesce(p_id, m.id), m.id)) order by m.name), '[]')
      into v_out
      from public.input_manufacturers m
     where m.normalized_name = v_norm and v_norm <> '' and m.id is distinct from p_id;
  else
    select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'name', m.name, 'status', m.status,
             'decision', public.input_pair_decision('supplier', coalesce(p_id, m.id), m.id)) order by m.name), '[]')
      into v_out
      from public.input_suppliers m
     where m.normalized_name = v_norm and v_norm <> '' and m.id is distinct from p_id;
  end if;
  return v_out;
end;
$$;

-- Create (p_id null) or update a manufacturer or supplier. A same-name record
-- must be reviewed: p_reviews [{otherId, decision: 'not_duplicate', note}].
create or replace function public.input_directory_save(
  p_actor uuid, p_aal text, p_kind text, p_id uuid, p_expected_version integer,
  p_data jsonb, p_reason text, p_reviews jsonb
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_reason text := public.input_check_actor(p_actor, p_aal, p_reason, false);
  v_id uuid := p_id;
  v_version integer;
  v_before jsonb;
  v_after jsonb;
  v_name text := btrim(coalesce(p_data->>'name', ''));
  v_regions text[];
  c jsonb;
begin
  if p_kind not in ('manufacturer', 'supplier') then
    raise exception 'Unknown directory type.' using errcode = 'P0001';
  end if;
  if v_name = '' then
    raise exception 'Enter a name.' using errcode = 'P0001';
  end if;
  perform pg_advisory_xact_lock(hashtext('input_directory:' || p_kind));

  if v_id is not null then
    if p_kind = 'manufacturer' then
      select to_jsonb(m), m.version into v_before, v_version from public.input_manufacturers m where m.id = v_id for update;
    else
      select to_jsonb(m), m.version into v_before, v_version from public.input_suppliers m where m.id = v_id for update;
    end if;
    if v_before is null then
      raise exception 'Not found.' using errcode = 'P0001';
    end if;
    if p_expected_version is distinct from v_version then
      raise exception 'This record changed since you loaded it.' using errcode = 'P0001';
    end if;
    if v_before->>'status' = 'archived' then
      raise exception 'Restore this record before editing it.' using errcode = 'P0001';
    end if;
  elsif p_expected_version is not null then
    raise exception 'This record changed since you loaded it.' using errcode = 'P0001';
  end if;

  -- The decisions first, so the check below sees them.
  if v_id is not null then
    perform public.input_record_reviews(p_kind, v_id, p_reviews, p_actor, p_aal);
  end if;

  select coalesce(array_agg(btrim(r) order by btrim(r)) filter (where btrim(r) <> ''), '{}')
    into v_regions from jsonb_array_elements_text(coalesce(p_data->'regions', '[]'::jsonb)) r;

  if p_kind = 'manufacturer' then
    if v_id is null then
      insert into public.input_manufacturers (name, normalized_name, country_code, website, notes, created_by, updated_by)
      values (v_name, '', nullif(btrim(p_data->>'countryCode'), ''), nullif(btrim(p_data->>'website'), ''),
              nullif(btrim(p_data->>'notes'), ''), p_actor, p_actor)
      returning id into v_id;
    else
      update public.input_manufacturers
         set name = v_name, country_code = nullif(btrim(p_data->>'countryCode'), ''),
             website = nullif(btrim(p_data->>'website'), ''), notes = nullif(btrim(p_data->>'notes'), ''),
             version = version + 1, updated_by = p_actor, updated_at = now()
       where id = v_id;
    end if;
    select to_jsonb(m) into v_after from public.input_manufacturers m where m.id = v_id;
  else
    if v_id is null then
      insert into public.input_suppliers (name, normalized_name, country_code, regions, website, contact_email, contact_phone, notes, created_by, updated_by)
      values (v_name, '', nullif(btrim(p_data->>'countryCode'), ''), v_regions, nullif(btrim(p_data->>'website'), ''),
              nullif(btrim(p_data->>'contactEmail'), ''), nullif(btrim(p_data->>'contactPhone'), ''),
              nullif(btrim(p_data->>'notes'), ''), p_actor, p_actor)
      returning id into v_id;
    else
      update public.input_suppliers
         set name = v_name, country_code = nullif(btrim(p_data->>'countryCode'), ''), regions = v_regions,
             website = nullif(btrim(p_data->>'website'), ''), contact_email = nullif(btrim(p_data->>'contactEmail'), ''),
             contact_phone = nullif(btrim(p_data->>'contactPhone'), ''), notes = nullif(btrim(p_data->>'notes'), ''),
             version = version + 1, updated_by = p_actor, updated_at = now()
       where id = v_id;
    end if;
    select to_jsonb(m) into v_after from public.input_suppliers m where m.id = v_id;
  end if;

  if p_id is null then
    perform public.input_record_reviews(p_kind, v_id, p_reviews, p_actor, p_aal);
  end if;
  -- Never merged automatically: a same-name record needs a documented decision.
  for c in select value from jsonb_array_elements(public.input_directory_duplicates(p_kind, v_id, v_name)) loop
    if c->>'decision' is distinct from 'not_duplicate' then
      raise exception 'Possible duplicate needs review.' using errcode = 'P0001', detail = c->>'id';
    end if;
  end loop;

  perform public.input_log(p_kind, v_id, null, case when p_id is null then 'created' else 'updated' end,
                           p_actor, p_aal, v_reason,
                           jsonb_build_object('before', v_before - 'normalized_name', 'after', v_after - 'normalized_name'));
  return jsonb_build_object('id', v_id, 'version', (v_after->>'version')::int);
end;
$$;

-- Archive or restore a manufacturer or supplier (MFA). A manufacturer named by
-- a published product, or a supplier with active links to published products,
-- stays active.
create or replace function public.input_directory_set_status(
  p_actor uuid, p_aal text, p_kind text, p_id uuid, p_status text, p_expected_version integer, p_reason text
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_reason text := public.input_check_actor(p_actor, p_aal, p_reason, true);
  v_status text;
  v_version integer;
  v_name text;
begin
  if p_kind not in ('manufacturer', 'supplier') or p_status not in ('active', 'archived') then
    raise exception 'Unknown directory change.' using errcode = 'P0001';
  end if;
  if p_kind = 'manufacturer' then
    select status, version, name into v_status, v_version, v_name from public.input_manufacturers where id = p_id for update;
  else
    select status, version, name into v_status, v_version, v_name from public.input_suppliers where id = p_id for update;
  end if;
  if v_status is null then
    raise exception 'Not found.' using errcode = 'P0001';
  end if;
  if p_expected_version is distinct from v_version then
    raise exception 'This record changed since you loaded it.' using errcode = 'P0001';
  end if;
  if v_status = p_status then
    return jsonb_build_object('id', p_id, 'version', v_version, 'changed', false);
  end if;
  if p_status = 'archived' then
    if p_kind = 'manufacturer' and exists (
         select 1 from public.input_products p join public.input_product_versions v on v.id = p.published_version_id
          where p.status = 'published' and v.manufacturer_id = p_id) then
      raise exception 'A published product names this manufacturer.' using errcode = 'P0001';
    end if;
    if p_kind = 'supplier' and exists (
         select 1 from public.input_product_suppliers l join public.input_products p on p.id = l.product_id
          where l.supplier_id = p_id and l.status = 'active' and p.status = 'published') then
      raise exception 'This supplier is linked to published products.' using errcode = 'P0001';
    end if;
  end if;
  if p_kind = 'manufacturer' then
    update public.input_manufacturers set status = p_status, version = version + 1, updated_by = p_actor, updated_at = now() where id = p_id;
  else
    update public.input_suppliers set status = p_status, version = version + 1, updated_by = p_actor, updated_at = now() where id = p_id;
  end if;
  perform public.input_log(p_kind, p_id, null, case when p_status = 'archived' then 'archived' else 'restored' end,
                           p_actor, p_aal, v_reason, jsonb_build_object('name', v_name));
  return jsonb_build_object('id', p_id, 'version', v_version + 1, 'changed', true);
end;
$$;

-- ── product writers ──────────────────────────────────────────────────────────

create or replace function public.input_text_array(p jsonb)
returns text[]
language sql
immutable
set search_path = public
as $$
  select coalesce(array_agg(btrim(x) order by o) filter (where btrim(x) <> ''), '{}')
    from jsonb_array_elements_text(coalesce(p, '[]'::jsonb)) with ordinality t(x, o);
$$;

-- Create a product (p_product_id null) or save its draft. The draft's contents
-- are replaced by p_data as a whole. Editing a published product starts a new
-- draft revision; the published version is never touched. An archived product
-- that was never published can be reopened this way; a published one that was
-- archived must be restored first.
create or replace function public.input_product_save_draft(
  p_actor uuid, p_aal text, p_product_id uuid, p_library text, p_expected_version integer, p_data jsonb, p_reason text
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_reason text := public.input_check_actor(p_actor, p_aal, p_reason, false);
  v_product public.input_products%rowtype;
  v_draft uuid;
  v_created boolean := false;
  v_started_revision boolean := false;
  v_library text;
  v_org_map jsonb := '{}';
  e jsonb;
  c jsonb;
  o integer;
  v_id uuid;
  v_pkg uuid;
  v_reg uuid;
  v_auth record;
  v_existing uuid;
begin
  if p_data is null or jsonb_typeof(p_data) <> 'object' then
    raise exception 'Invalid product data.' using errcode = 'P0001';
  end if;

  if p_product_id is null then
    if p_library is null or p_library not in ('crop_protection', 'biological') then
      raise exception 'Unknown library.' using errcode = 'P0001';
    end if;
    if p_expected_version is not null then
      raise exception 'This product changed since you loaded it.' using errcode = 'P0001';
    end if;
    insert into public.input_products (library, status, created_by, updated_by)
    values (p_library, 'draft', p_actor, p_actor) returning * into v_product;
    v_created := true;
  else
    perform pg_advisory_xact_lock(hashtext('input_product:' || p_product_id::text));
    select * into v_product from public.input_products where id = p_product_id for update;
    if not found then
      raise exception 'Product not found.' using errcode = 'P0001';
    end if;
    if p_expected_version is distinct from v_product.version then
      raise exception 'This product changed since you loaded it.' using errcode = 'P0001';
    end if;
    if v_product.status = 'archived' and v_product.published_version_id is not null then
      raise exception 'Restore this product before editing it.' using errcode = 'P0001';
    end if;
  end if;
  v_library := v_product.library;

  if v_library = 'crop_protection' and (
       jsonb_array_length(coalesce(p_data->'organisms', '[]')) > 0 or jsonb_array_length(coalesce(p_data->'targets', '[]')) > 0
       or jsonb_array_length(coalesce(p_data->'recommendations', '[]')) > 0) then
    raise exception 'Organisms and release recommendations belong to the biological library.' using errcode = 'P0001';
  end if;
  if v_library = 'biological' and (
       jsonb_array_length(coalesce(p_data->'actives', '[]')) > 0 or jsonb_array_length(coalesce(p_data->'uses', '[]')) > 0
       or jsonb_array_length(coalesce(p_data->'registrations', '[]')) > 0) then
    raise exception 'Registrations, active ingredients and approved label uses belong to the crop protection library.' using errcode = 'P0001';
  end if;

  v_draft := v_product.draft_version_id;
  if v_draft is null then
    insert into public.input_product_versions (product_id, state, based_on_version_id, created_by)
    values (v_product.id, 'draft', v_product.published_version_id, p_actor)
    returning id into v_draft;
    v_started_revision := not v_created;
  end if;

  update public.input_product_versions set
    trade_name          = btrim(coalesce(p_data->>'tradeName', '')),
    manufacturer_id     = (p_data->>'manufacturerId')::uuid,
    category            = case when v_library = 'crop_protection' then nullif(p_data->>'category', '') end,
    classification      = case when v_library = 'crop_protection' then nullif(p_data->>'classification', '') end,
    formulation         = case when v_library = 'crop_protection' then nullif(btrim(p_data->>'formulation'), '') end,
    carrier_material    = case when v_library = 'biological' then nullif(btrim(p_data->>'carrierMaterial'), '') end,
    storage_temp_min_c  = case when v_library = 'biological' then (p_data->>'storageTempMinC')::numeric end,
    storage_temp_max_c  = case when v_library = 'biological' then (p_data->>'storageTempMaxC')::numeric end,
    shelf_life_days     = case when v_library = 'biological' then (p_data->>'shelfLifeDays')::integer end,
    release_methods     = case when v_library = 'biological' then public.input_text_array(p_data->'releaseMethods') else '{}' end,
    description         = nullif(btrim(p_data->>'description'), ''),
    notes               = nullif(btrim(p_data->>'notes'), ''),
    updated_at          = now()
  where id = v_draft;

  if (p_data->>'manufacturerId') is not null
     and not exists (select 1 from public.input_manufacturers where id = (p_data->>'manufacturerId')::uuid) then
    raise exception 'Manufacturer not found.' using errcode = 'P0001';
  end if;

  -- Replace the draft's contents.
  delete from public.input_version_release_recommendations where version_id = v_draft;
  delete from public.input_version_package_contents where version_id = v_draft;
  delete from public.input_version_packages where version_id = v_draft;
  delete from public.input_version_targets where version_id = v_draft;
  delete from public.input_version_organisms where version_id = v_draft;
  delete from public.input_version_uses where version_id = v_draft;
  delete from public.input_version_registrations where version_id = v_draft;
  delete from public.input_version_documents where version_id = v_draft;
  delete from public.input_version_actives where version_id = v_draft;
  delete from public.input_version_names where version_id = v_draft;

  insert into public.input_version_names (version_id, position, name, name_type, note)
  select v_draft, t.o, btrim(t.e->>'name'), coalesce(nullif(t.e->>'nameType', ''), 'alternate_trade_name'), nullif(btrim(t.e->>'note'), '')
    from jsonb_array_elements(coalesce(p_data->'names', '[]')) with ordinality t(e, o);

  insert into public.input_version_actives (version_id, position, ingredient_name, strain, concentration_value, concentration_unit, resistance_scheme, resistance_group)
  select v_draft, t.o, btrim(t.e->>'ingredientName'), nullif(btrim(t.e->>'strain'), ''), (t.e->>'concentrationValue')::numeric,
         nullif(t.e->>'concentrationUnit', ''), nullif(t.e->>'resistanceScheme', ''), nullif(btrim(t.e->>'resistanceGroup'), '')
    from jsonb_array_elements(coalesce(p_data->'actives', '[]')) with ordinality t(e, o);

  insert into public.input_version_documents (version_id, product_id, document_id, role, position)
  select v_draft, v_product.id, (t.e->>'documentId')::uuid, t.e->>'role', t.o
    from jsonb_array_elements(coalesce(p_data->'documents', '[]')) with ordinality t(e, o);

  -- Registrations: an identity belongs to one product. Reusing a number that
  -- another product holds is refused (alternate trade names and renamings are
  -- names on the same product, not a second product).
  for e, o in select t.e, t.o from jsonb_array_elements(coalesce(p_data->'registrations', '[]')) with ordinality t(e, o) loop
    select * into v_auth from public.input_regulatory_authorities
     where country_code = coalesce(nullif(e->>'countryCode', ''), 'CA') and authority_code = coalesce(nullif(e->>'authorityCode', ''), 'PMRA');
    if not found then
      raise exception 'Unknown regulatory authority.' using errcode = 'P0001';
    end if;
    select r.id, r.product_id into v_reg, v_existing from public.input_registrations r
     where r.country_code = v_auth.country_code and r.authority_code = v_auth.authority_code
       and r.normalized_number = public.input_normalize_registration(e->>'registrationNumber');
    if v_reg is not null and v_existing <> v_product.id then
      raise exception 'This registration is already recorded for another product.' using errcode = 'P0001', detail = v_existing::text;
    end if;
    if v_reg is null then
      insert into public.input_registrations (product_id, country_code, authority_code, registration_number, normalized_number, created_by)
      values (v_product.id, v_auth.country_code, v_auth.authority_code, coalesce(e->>'registrationNumber', ''), '', p_actor)
      returning id into v_reg;
    end if;
    insert into public.input_version_registrations (version_id, product_id, registration_id, position, registrant, registration_status, label_document_id)
    values (v_draft, v_product.id, v_reg, o, nullif(btrim(e->>'registrant'), ''), nullif(e->>'registrationStatus', ''),
            (e->>'labelDocumentId')::uuid);
    v_reg := null;
  end loop;

  insert into public.input_version_uses (
    version_id, product_id, position, label_document_id, registration_id, crop, crop_group, environment, targets, application_methods,
    rate_min, rate_max, rate_unit, rate_basis, rei_hours, rei_note, phi_days, phi_note, max_applications, max_applications_period,
    min_interval_days, max_cumulative_quantity, max_cumulative_unit, max_cumulative_basis, restrictions, special_instructions, label_page_reference)
  select v_draft, v_product.id, t.o, (t.e->>'labelDocumentId')::uuid,
         (select vr.registration_id from public.input_version_registrations vr join public.input_registrations r on r.id = vr.registration_id
           where vr.version_id = v_draft and r.normalized_number = public.input_normalize_registration(t.e->>'registrationNumber')),
         btrim(coalesce(t.e->>'crop', '')), nullif(btrim(t.e->>'cropGroup'), ''), nullif(t.e->>'environment', ''),
         public.input_text_array(t.e->'targets'), public.input_text_array(t.e->'applicationMethods'),
         (t.e->>'rateMin')::numeric, (t.e->>'rateMax')::numeric, nullif(t.e->>'rateUnit', ''), nullif(t.e->>'rateBasis', ''),
         (t.e->>'reiHours')::numeric, nullif(btrim(t.e->>'reiNote'), ''), (t.e->>'phiDays')::numeric, nullif(btrim(t.e->>'phiNote'), ''),
         (t.e->>'maxApplications')::integer, nullif(t.e->>'maxApplicationsPeriod', ''), (t.e->>'minIntervalDays')::numeric,
         (t.e->>'maxCumulativeQuantity')::numeric, nullif(t.e->>'maxCumulativeUnit', ''), nullif(t.e->>'maxCumulativeBasis', ''),
         nullif(btrim(t.e->>'restrictions'), ''), nullif(btrim(t.e->>'specialInstructions'), ''), nullif(btrim(t.e->>'labelPageReference'), '')
    from jsonb_array_elements(coalesce(p_data->'uses', '[]')) with ordinality t(e, o);
  if exists (select 1 from jsonb_array_elements(coalesce(p_data->'uses', '[]')) u
              where nullif(u->>'registrationNumber', '') is not null
                and not exists (select 1 from public.input_version_registrations vr join public.input_registrations r on r.id = vr.registration_id
                                 where vr.version_id = v_draft and r.normalized_number = public.input_normalize_registration(u->>'registrationNumber'))) then
    raise exception 'An approved use names a registration this product doesn''t have.' using errcode = 'P0001';
  end if;

  for e, o in select t.e, t.o from jsonb_array_elements(coalesce(p_data->'organisms', '[]')) with ordinality t(e, o) loop
    insert into public.input_version_organisms (version_id, position, scientific_name, common_name, organism_type, strain, life_stage)
    values (v_draft, o, btrim(coalesce(e->>'scientificName', '')), nullif(btrim(e->>'commonName'), ''), nullif(e->>'organismType', ''),
            nullif(btrim(e->>'strain'), ''), nullif(btrim(e->>'lifeStage'), ''))
    returning id into v_id;
    v_org_map := v_org_map || jsonb_build_object(coalesce(nullif(e->>'key', ''), o::text), v_id);
  end loop;

  insert into public.input_version_targets (version_id, position, target_name, notes)
  select v_draft, t.o, btrim(coalesce(t.e->>'targetName', '')), nullif(btrim(t.e->>'notes'), '')
    from jsonb_array_elements(coalesce(p_data->'targets', '[]')) with ordinality t(e, o);

  for e, o in select t.e, t.o from jsonb_array_elements(coalesce(p_data->'recommendations', '[]')) with ordinality t(e, o) loop
    if nullif(e->>'organismKey', '') is not null and not (v_org_map ? (e->>'organismKey')) then
      raise exception 'A release recommendation names an organism this product doesn''t have.' using errcode = 'P0001';
    end if;
    insert into public.input_version_release_recommendations (
      version_id, product_id, position, source_document_id, organism_id, target_name, situation, rate_min, rate_max,
      rate_quantity_unit, rate_basis, interval_days, frequency_note, notes)
    values (v_draft, v_product.id, o, (e->>'sourceDocumentId')::uuid, (v_org_map->>(e->>'organismKey'))::uuid,
            nullif(btrim(e->>'targetName'), ''), nullif(e->>'situation', ''), (e->>'rateMin')::numeric, (e->>'rateMax')::numeric,
            nullif(e->>'rateQuantityUnit', ''), nullif(e->>'rateBasis', ''), (e->>'intervalDays')::numeric,
            nullif(btrim(e->>'frequencyNote'), ''), nullif(btrim(e->>'notes'), ''));
  end loop;

  for e, o in select t.e, t.o from jsonb_array_elements(coalesce(p_data->'packages', '[]')) with ordinality t(e, o) loop
    insert into public.input_version_packages (version_id, package_key, position, size_value, size_unit, container_type, gtin, manufacturer_sku, notes)
    values (v_draft, coalesce((e->>'packageKey')::uuid, gen_random_uuid()), o, (e->>'sizeValue')::numeric, nullif(e->>'sizeUnit', ''),
            nullif(btrim(e->>'containerType'), ''), nullif(regexp_replace(coalesce(e->>'gtin', ''), '\s', '', 'g'), ''),
            nullif(btrim(e->>'manufacturerSku'), ''), nullif(btrim(e->>'notes'), ''))
    returning id into v_pkg;
    for c in select value from jsonb_array_elements(coalesce(e->'contents', '[]')) loop
      if v_library <> 'biological' then
        raise exception 'Organism contents belong to biological packages.' using errcode = 'P0001';
      end if;
      if not (v_org_map ? coalesce(c->>'organismKey', '')) then
        raise exception 'A package names an organism this product doesn''t have.' using errcode = 'P0001';
      end if;
      insert into public.input_version_package_contents (version_id, package_id, organism_id, quantity, unit)
      values (v_draft, v_pkg, (v_org_map->>(c->>'organismKey'))::uuid, (c->>'quantity')::numeric, nullif(c->>'unit', ''));
    end loop;
  end loop;

  -- Registrations no version refers to any more are released.
  delete from public.input_registrations r
   where r.product_id = v_product.id
     and not exists (select 1 from public.input_version_registrations vr where vr.registration_id = r.id)
     and not exists (select 1 from public.input_version_uses u where u.registration_id = r.id);

  update public.input_products
     set draft_version_id = v_draft, version = version + 1, updated_by = p_actor, updated_at = now(),
         status = case when status = 'archived' then 'draft' else status end,
         archived_at = case when status = 'archived' then null else archived_at end,
         archived_by = case when status = 'archived' then null else archived_by end
   where id = v_product.id
   returning * into v_product;

  perform public.input_log('product', v_product.id, v_product.id,
                           case when v_created then 'created' when v_started_revision then 'revision_started' else 'draft_saved' end,
                           p_actor, p_aal, v_reason,
                           jsonb_build_object('draftVersionId', v_draft, 'library', v_library,
                                              'tradeName', btrim(coalesce(p_data->>'tradeName', ''))));
  return jsonb_build_object('productId', v_product.id, 'version', v_product.version, 'draftVersionId', v_draft);
end;
$$;

-- Discard the draft. A published product keeps its published version; a
-- product that was never published is archived (its drafts stay in history).
create or replace function public.input_product_discard_draft(
  p_actor uuid, p_aal text, p_product_id uuid, p_expected_version integer, p_reason text
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_reason text := public.input_check_actor(p_actor, p_aal, p_reason, false);
  v_product public.input_products%rowtype;
  v_draft uuid;
begin
  perform pg_advisory_xact_lock(hashtext('input_product:' || p_product_id::text));
  select * into v_product from public.input_products where id = p_product_id for update;
  if not found then
    raise exception 'Product not found.' using errcode = 'P0001';
  end if;
  if p_expected_version is distinct from v_product.version then
    raise exception 'This product changed since you loaded it.' using errcode = 'P0001';
  end if;
  v_draft := v_product.draft_version_id;
  if v_draft is null then
    raise exception 'There is no draft to discard.' using errcode = 'P0001';
  end if;
  update public.input_products set draft_version_id = null where id = p_product_id;
  update public.input_product_versions set state = 'discarded', updated_at = now() where id = v_draft;
  update public.input_products
     set version = version + 1, updated_by = p_actor, updated_at = now(),
         status = case when published_version_id is null then 'archived' else status end,
         archived_at = case when published_version_id is null then now() else archived_at end,
         archived_by = case when published_version_id is null then p_actor else archived_by end
   where id = p_product_id
   returning * into v_product;
  perform public.input_log('product', p_product_id, p_product_id, 'draft_discarded', p_actor, p_aal, v_reason,
                           jsonb_build_object('versionId', v_draft));
  return jsonb_build_object('productId', p_product_id, 'version', v_product.version, 'status', v_product.status);
end;
$$;

-- ── duplicates, readiness, publishing ────────────────────────────────────────

-- The version a product is judged by: its draft, else its published version.
create or replace function public.input_current_version(p_product_id uuid)
returns uuid
language sql
stable
set search_path = public
as $$
  select coalesce(draft_version_id, published_version_id) from public.input_products where id = p_product_id;
$$;

-- Possible duplicates of a product, by rules that need no judgement: the same
-- name (trade or alternate), the same GTIN, or the same manufacturer with the
-- same active ingredients (crop protection) or organisms (biological). Each
-- with the latest manual decision for the pair. (The server adds similar-name
-- suggestions; neither ever merges anything.)
create or replace function public.input_product_duplicates(p_product_id uuid)
returns jsonb
language sql
stable
set search_path = public
as $$
  with mine as (
    select v.*, p.library from public.input_product_versions v join public.input_products p on p.id = v.product_id
     where v.id = public.input_current_version(p_product_id)
  ),
  my_names as (
    select public.input_normalize_name(trade_name) n from mine
    union select public.input_normalize_name(name) from public.input_version_names where version_id = (select id from mine)
  ),
  my_actives as (
    select array_agg(distinct public.input_normalize_name(ingredient_name) order by public.input_normalize_name(ingredient_name)) a
      from public.input_version_actives where version_id = (select id from mine)
  ),
  my_organisms as (
    select array_agg(distinct public.input_normalize_name(scientific_name) order by public.input_normalize_name(scientific_name)) a
      from public.input_version_organisms where version_id = (select id from mine)
  ),
  others as (
    select v.*, p.id as pid, p.status as pstatus, p.library as plibrary
      from public.input_products p join public.input_product_versions v on v.id = coalesce(p.draft_version_id, p.published_version_id)
     where p.id <> p_product_id
  ),
  reasons as (
    select o.pid, 'same_name' as reason from others o
     where public.input_normalize_name(o.trade_name) in (select n from my_names where n <> '')
        or exists (select 1 from public.input_version_names x where x.version_id = o.id
                    and public.input_normalize_name(x.name) in (select n from my_names where n <> ''))
    union
    select o.pid, 'same_gtin' from others o
     where exists (select 1 from public.input_version_packages k join public.input_version_packages m on m.gtin = k.gtin
                    where k.version_id = o.id and m.version_id = (select id from mine) and k.gtin is not null)
    union
    select o.pid, 'same_manufacturer_and_actives' from others o, mine, my_actives
     where mine.library = 'crop_protection' and o.plibrary = 'crop_protection' and o.manufacturer_id = mine.manufacturer_id
       and my_actives.a is not null
       and my_actives.a = (select array_agg(distinct public.input_normalize_name(ingredient_name) order by public.input_normalize_name(ingredient_name))
                             from public.input_version_actives where version_id = o.id)
    union
    select o.pid, 'same_manufacturer_and_organisms' from others o, mine, my_organisms
     where mine.library = 'biological' and o.plibrary = 'biological' and o.manufacturer_id = mine.manufacturer_id
       and my_organisms.a is not null
       and my_organisms.a = (select array_agg(distinct public.input_normalize_name(scientific_name) order by public.input_normalize_name(scientific_name))
                               from public.input_version_organisms where version_id = o.id)
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'productId', o.pid, 'name', o.trade_name, 'status', o.pstatus, 'library', o.plibrary,
           'reasons', (select jsonb_agg(r.reason order by r.reason) from reasons r where r.pid = o.pid),
           'decision', public.input_pair_decision('product', p_product_id, o.pid)) order by o.trade_name), '[]')
    from others o where o.pid in (select pid from reasons);
$$;

-- Why a product's draft can't be published yet: [{code, message}], empty when ready.
create or replace function public.input_product_readiness(p_product_id uuid)
returns jsonb
language plpgsql
stable
set search_path = public
as $$
declare
  p public.input_products%rowtype;
  v public.input_product_versions%rowtype;
  v_out jsonb := '[]';
begin
  select * into p from public.input_products where id = p_product_id;
  if not found then
    return jsonb_build_array(jsonb_build_object('code', 'not_found', 'message', 'Product not found.'));
  end if;
  if p.draft_version_id is null then
    return jsonb_build_array(jsonb_build_object('code', 'no_draft', 'message', 'There is no draft to publish.'));
  end if;
  select * into v from public.input_product_versions where id = p.draft_version_id;

  if btrim(v.trade_name) = '' then
    v_out := v_out || jsonb_build_object('code', 'trade_name', 'message', 'Enter the trade name.');
  end if;
  if v.manufacturer_id is null then
    v_out := v_out || jsonb_build_object('code', 'manufacturer', 'message', 'Choose the manufacturer.');
  elsif not exists (select 1 from public.input_manufacturers where id = v.manufacturer_id and status = 'active') then
    v_out := v_out || jsonb_build_object('code', 'manufacturer_archived', 'message', 'The manufacturer is archived.');
  end if;
  if not exists (select 1 from public.input_version_packages where version_id = v.id and size_value is not null) then
    v_out := v_out || jsonb_build_object('code', 'packages', 'message', 'Add at least one package with its size.');
  end if;

  if p.library = 'crop_protection' then
    if v.category is null then
      v_out := v_out || jsonb_build_object('code', 'category', 'message', 'Choose the product category.');
    end if;
    if v.classification is null then
      v_out := v_out || jsonb_build_object('code', 'classification', 'message', 'Choose the classification (conventional, microbial…).');
    end if;
    if not exists (select 1 from public.input_version_registrations where version_id = v.id) then
      v_out := v_out || jsonb_build_object('code', 'registration', 'message', 'Add the PMRA registration.');
    elsif exists (select 1 from public.input_version_registrations where version_id = v.id and registration_status is null) then
      v_out := v_out || jsonb_build_object('code', 'registration_status', 'message', 'Record each registration''s status.');
    end if;
    if not exists (select 1 from public.input_version_documents vd join public.input_documents d on d.id = vd.document_id
                    where vd.version_id = v.id and vd.role = 'label' and d.verified_at is not null) then
      v_out := v_out || jsonb_build_object('code', 'label', 'message', 'Attach the label and verify it against the official source.');
    end if;
    if exists (select 1 from public.input_version_documents vd join public.input_documents d on d.id = vd.document_id
                where vd.version_id = v.id and vd.role = 'label' and d.verified_at is null) then
      v_out := v_out || jsonb_build_object('code', 'label_unverified', 'message', 'Verify every attached label, or remove the ones that aren''t used.');
    end if;
    if not exists (select 1 from public.input_version_actives where version_id = v.id) then
      v_out := v_out || jsonb_build_object('code', 'actives', 'message', 'Add the active ingredients.');
    elsif exists (select 1 from public.input_version_actives where version_id = v.id and (concentration_value is null or concentration_unit is null)) then
      v_out := v_out || jsonb_build_object('code', 'active_concentration', 'message', 'Record each active ingredient''s concentration from the label.');
    end if;
    if not exists (select 1 from public.input_version_uses where version_id = v.id) then
      v_out := v_out || jsonb_build_object('code', 'uses', 'message', 'Add at least one approved use from the label.');
    end if;
    if exists (select 1 from public.input_version_uses u where u.version_id = v.id and not exists (
                 select 1 from public.input_version_documents vd join public.input_documents d on d.id = vd.document_id
                  where vd.version_id = v.id and vd.document_id = u.label_document_id and vd.role = 'label' and d.verified_at is not null)) then
      v_out := v_out || jsonb_build_object('code', 'use_label', 'message', 'Every approved use must come from a verified label attached to this version.');
    end if;
  else
    if not exists (select 1 from public.input_version_organisms where version_id = v.id) then
      v_out := v_out || jsonb_build_object('code', 'organisms', 'message', 'Add the organisms in the product.');
    end if;
    if not exists (select 1 from public.input_version_targets where version_id = v.id) then
      v_out := v_out || jsonb_build_object('code', 'targets', 'message', 'Add the target pests.');
    end if;
    if not exists (select 1 from public.input_version_documents vd join public.input_documents d on d.id = vd.document_id
                    where vd.version_id = v.id and vd.role in ('product_sheet', 'label') and d.verified_at is not null) then
      v_out := v_out || jsonb_build_object('code', 'product_sheet', 'message', 'Attach the manufacturer''s product sheet and verify it.');
    end if;
    if exists (select 1 from public.input_version_release_recommendations r where r.version_id = v.id and not exists (
                 select 1 from public.input_version_documents vd join public.input_documents d on d.id = vd.document_id
                  where vd.version_id = v.id and vd.document_id = r.source_document_id and d.verified_at is not null)) then
      v_out := v_out || jsonb_build_object('code', 'recommendation_source', 'message', 'Every release recommendation must come from a verified document attached to this version.');
    end if;
    if exists (select 1 from public.input_version_packages k where k.version_id = v.id and not exists (
                 select 1 from public.input_version_package_contents c where c.package_id = k.id and c.quantity is not null)) then
      v_out := v_out || jsonb_build_object('code', 'package_contents', 'message', 'Record the organism quantity in each package.');
    end if;
  end if;

  if exists (select 1 from jsonb_array_elements(public.input_product_duplicates(p_product_id)) d
              where d->>'decision' is distinct from 'not_duplicate') then
    v_out := v_out || jsonb_build_object('code', 'duplicates', 'message', 'Review the possible duplicates.');
  end if;
  return v_out;
end;
$$;

-- Record manual duplicate decisions about a product.
create or replace function public.input_product_review_duplicates(
  p_actor uuid, p_aal text, p_product_id uuid, p_reviews jsonb
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.input_check_actor(p_actor, p_aal, 'duplicate review', false);
  if not exists (select 1 from public.input_products where id = p_product_id) then
    raise exception 'Product not found.' using errcode = 'P0001';
  end if;
  if exists (select 1 from jsonb_array_elements(coalesce(p_reviews, '[]')) e
              where not exists (select 1 from public.input_products where id = (e->>'otherId')::uuid)) then
    raise exception 'Product not found.' using errcode = 'P0001';
  end if;
  perform public.input_record_reviews('product', p_product_id, p_reviews, p_actor, p_aal);
  return public.input_product_duplicates(p_product_id);
end;
$$;

-- Publish the draft (MFA): the previous published version is kept as
-- superseded and the pointer moves, in one transaction.
create or replace function public.input_product_publish(
  p_actor uuid, p_aal text, p_product_id uuid, p_expected_version integer, p_reason text
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_reason text := public.input_check_actor(p_actor, p_aal, p_reason, true);
  v_product public.input_products%rowtype;
  v_problems jsonb;
  v_number integer;
  v_draft uuid;
begin
  perform pg_advisory_xact_lock(hashtext('input_product:' || p_product_id::text));
  select * into v_product from public.input_products where id = p_product_id for update;
  if not found then
    raise exception 'Product not found.' using errcode = 'P0001';
  end if;
  if p_expected_version is distinct from v_product.version then
    raise exception 'This product changed since you loaded it.' using errcode = 'P0001';
  end if;
  if v_product.status = 'archived' then
    raise exception 'Restore this product before publishing.' using errcode = 'P0001';
  end if;
  v_problems := public.input_product_readiness(p_product_id);
  if jsonb_array_length(v_problems) > 0 then
    raise exception 'This product isn''t ready to publish.' using errcode = 'P0001', detail = v_problems::text;
  end if;
  v_draft := v_product.draft_version_id;
  select coalesce(max(version_number), 0) + 1 into v_number from public.input_product_versions where product_id = p_product_id;

  if v_product.published_version_id is not null then
    update public.input_product_versions set state = 'superseded' where id = v_product.published_version_id;
  end if;
  update public.input_product_versions
     set state = 'published', version_number = v_number, published_by = p_actor, published_at = now(), publish_reason = v_reason
   where id = v_draft;
  update public.input_products
     set published_version_id = v_draft, draft_version_id = null, status = 'published',
         version = version + 1, updated_by = p_actor, updated_at = now()
   where id = p_product_id
   returning * into v_product;
  perform public.input_log('product', p_product_id, p_product_id, 'published', p_actor, p_aal, v_reason,
                           jsonb_build_object('versionId', v_draft, 'versionNumber', v_number));
  return jsonb_build_object('productId', p_product_id, 'version', v_product.version, 'versionNumber', v_number, 'versionId', v_draft);
end;
$$;

-- Archive (MFA) a product, or restore (MFA) an archived product that has a
-- published version. Nothing is deleted; the published version stays as it was.
create or replace function public.input_product_set_status(
  p_actor uuid, p_aal text, p_product_id uuid, p_status text, p_expected_version integer, p_reason text
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_reason text := public.input_check_actor(p_actor, p_aal, p_reason, true);
  v_product public.input_products%rowtype;
begin
  if p_status not in ('archived', 'published') then
    raise exception 'Unknown product change.' using errcode = 'P0001';
  end if;
  perform pg_advisory_xact_lock(hashtext('input_product:' || p_product_id::text));
  select * into v_product from public.input_products where id = p_product_id for update;
  if not found then
    raise exception 'Product not found.' using errcode = 'P0001';
  end if;
  if p_expected_version is distinct from v_product.version then
    raise exception 'This product changed since you loaded it.' using errcode = 'P0001';
  end if;
  if p_status = 'archived' then
    if v_product.status = 'archived' then
      raise exception 'This product is already archived.' using errcode = 'P0001';
    end if;
    if v_product.published_version_id is null then
      raise exception 'A product that was never published is discarded, not archived.' using errcode = 'P0001';
    end if;
  else
    if v_product.status <> 'archived' or v_product.published_version_id is null then
      raise exception 'Only an archived product that was published can be restored.' using errcode = 'P0001';
    end if;
  end if;
  update public.input_products
     set status = p_status, version = version + 1, updated_by = p_actor, updated_at = now(),
         archived_at = case when p_status = 'archived' then now() end,
         archived_by = case when p_status = 'archived' then p_actor end
   where id = p_product_id
   returning * into v_product;
  perform public.input_log('product', p_product_id, p_product_id, case when p_status = 'archived' then 'archived' else 'restored' end,
                           p_actor, p_aal, v_reason, '{}');
  return jsonb_build_object('productId', p_product_id, 'version', v_product.version, 'status', v_product.status);
end;
$$;

-- ── documents ────────────────────────────────────────────────────────────────

-- Record a file the server stored in the input-library bucket. The same file
-- for the same product returns the existing document.
create or replace function public.input_document_add(
  p_actor uuid, p_aal text, p_product_id uuid, p_kind text, p_storage_path text, p_sha256 text,
  p_size_bytes bigint, p_mime_type text, p_original_filename text, p_title text, p_source_url text,
  p_document_date date, p_reason text
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_reason text := public.input_check_actor(p_actor, p_aal, p_reason, false);
  v_id uuid;
begin
  if not exists (select 1 from public.input_products where id = p_product_id) then
    raise exception 'Product not found.' using errcode = 'P0001';
  end if;
  select id into v_id from public.input_documents where product_id = p_product_id and sha256 = p_sha256;
  if v_id is not null then
    return jsonb_build_object('documentId', v_id, 'existing', true);
  end if;
  insert into public.input_documents (product_id, kind, storage_path, sha256, size_bytes, mime_type, original_filename,
                                      title, source_url, document_date, created_by)
  values (p_product_id, p_kind, p_storage_path, p_sha256, p_size_bytes, p_mime_type, p_original_filename,
          nullif(btrim(p_title), ''), nullif(btrim(p_source_url), ''), p_document_date, p_actor)
  returning id into v_id;
  perform public.input_log('document', v_id, p_product_id, 'document_added', p_actor, p_aal, v_reason,
                           jsonb_build_object('kind', p_kind, 'sha256', p_sha256, 'filename', p_original_filename));
  return jsonb_build_object('documentId', v_id, 'existing', false);
end;
$$;

-- Record (once) that a person checked the document against its official source.
create or replace function public.input_document_verify(
  p_actor uuid, p_aal text, p_document_id uuid, p_source_url text, p_document_date date, p_note text
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_doc public.input_documents%rowtype;
  v_note text := btrim(coalesce(p_note, ''));
begin
  perform public.input_check_actor(p_actor, p_aal, v_note, false);
  select * into v_doc from public.input_documents where id = p_document_id for update;
  if not found then
    raise exception 'Document not found.' using errcode = 'P0001';
  end if;
  if v_doc.kind not in ('label', 'product_sheet', 'safety_data_sheet') then
    raise exception 'Only labels, product sheets and safety data sheets are verified.' using errcode = 'P0001';
  end if;
  if v_doc.verified_at is not null then
    raise exception 'This document is already verified.' using errcode = 'P0001';
  end if;
  if nullif(btrim(coalesce(p_source_url, v_doc.source_url, '')), '') is null then
    raise exception 'Record where the document came from.' using errcode = 'P0001';
  end if;
  update public.input_documents
     set verified_at = now(), verified_by = p_actor, verification_note = v_note,
         source_url = coalesce(nullif(btrim(p_source_url), ''), source_url),
         document_date = coalesce(p_document_date, document_date)
   where id = p_document_id;
  perform public.input_log('document', p_document_id, v_doc.product_id, 'document_verified', p_actor, p_aal, v_note,
                           jsonb_build_object('kind', v_doc.kind, 'sha256', v_doc.sha256));
  return jsonb_build_object('documentId', p_document_id, 'verified', true);
end;
$$;

-- ── suppliers of a product (no prices) ───────────────────────────────────────
create or replace function public.input_product_set_suppliers(
  p_actor uuid, p_aal text, p_product_id uuid, p_expected_version integer, p_links jsonb, p_reason text
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_reason text := public.input_check_actor(p_actor, p_aal, p_reason, false);
  v_product public.input_products%rowtype;
  v_before jsonb;
  v_after jsonb;
begin
  perform pg_advisory_xact_lock(hashtext('input_product:' || p_product_id::text));
  select * into v_product from public.input_products where id = p_product_id for update;
  if not found then
    raise exception 'Product not found.' using errcode = 'P0001';
  end if;
  if p_expected_version is distinct from v_product.version then
    raise exception 'This product changed since you loaded it.' using errcode = 'P0001';
  end if;
  if exists (select 1 from jsonb_array_elements(coalesce(p_links, '[]')) e
              left join public.input_suppliers s on s.id = (e->>'supplierId')::uuid
              left join public.input_product_suppliers l on l.product_id = p_product_id and l.supplier_id = s.id
             where s.id is null or (s.status <> 'active' and l.id is null)) then
    raise exception 'Choose active suppliers.' using errcode = 'P0001';
  end if;
  select coalesce(jsonb_agg(to_jsonb(l) - 'created_at' - 'updated_at' order by l.supplier_id, l.package_key), '[]') into v_before
    from public.input_product_suppliers l where l.product_id = p_product_id;

  -- Links that aren't listed become inactive (never deleted: history keeps them).
  update public.input_product_suppliers l set status = 'inactive', updated_by = p_actor, updated_at = now()
   where l.product_id = p_product_id and l.status = 'active'
     and not exists (select 1 from jsonb_array_elements(coalesce(p_links, '[]')) e
                      where (e->>'supplierId')::uuid = l.supplier_id
                        and (e->>'packageKey')::uuid is not distinct from l.package_key);
  insert into public.input_product_suppliers (product_id, supplier_id, package_key, supplier_sku, status, notes, created_by, updated_by)
  select p_product_id, (e->>'supplierId')::uuid, (e->>'packageKey')::uuid, nullif(btrim(e->>'supplierSku'), ''), 'active',
         nullif(btrim(e->>'notes'), ''), p_actor, p_actor
    from jsonb_array_elements(coalesce(p_links, '[]')) e
  on conflict (product_id, supplier_id, package_key) do update
     set supplier_sku = excluded.supplier_sku, notes = excluded.notes, status = 'active', updated_by = p_actor, updated_at = now();

  select coalesce(jsonb_agg(to_jsonb(l) - 'created_at' - 'updated_at' order by l.supplier_id, l.package_key), '[]') into v_after
    from public.input_product_suppliers l where l.product_id = p_product_id;
  update public.input_products set version = version + 1, updated_by = p_actor, updated_at = now()
   where id = p_product_id returning * into v_product;
  perform public.input_log('product', p_product_id, p_product_id, 'suppliers_changed', p_actor, p_aal, v_reason,
                           jsonb_build_object('before', v_before, 'after', v_after));
  return jsonb_build_object('productId', p_product_id, 'version', v_product.version);
end;
$$;

-- ── reads (the server, as service_role) ──────────────────────────────────────

-- Everything one version says, as JSON.
create or replace function public.input_version_json(p_version_id uuid)
returns jsonb
language sql
stable
set search_path = public
as $$
  select jsonb_build_object(
    'id', v.id, 'productId', v.product_id, 'state', v.state, 'versionNumber', v.version_number,
    'basedOnVersionId', v.based_on_version_id, 'tradeName', v.trade_name,
    'manufacturerId', v.manufacturer_id, 'manufacturerName', m.name, 'manufacturerStatus', m.status,
    'category', v.category, 'classification', v.classification, 'formulation', v.formulation,
    'carrierMaterial', v.carrier_material, 'storageTempMinC', v.storage_temp_min_c, 'storageTempMaxC', v.storage_temp_max_c,
    'shelfLifeDays', v.shelf_life_days, 'releaseMethods', to_jsonb(v.release_methods),
    'description', v.description, 'notes', v.notes,
    'createdBy', v.created_by, 'createdAt', v.created_at, 'updatedAt', v.updated_at,
    'publishedBy', v.published_by, 'publishedAt', v.published_at, 'publishReason', v.publish_reason,
    'names', (select coalesce(jsonb_agg(jsonb_build_object('name', n.name, 'nameType', n.name_type, 'note', n.note) order by n.position), '[]')
                from public.input_version_names n where n.version_id = v.id),
    'actives', (select coalesce(jsonb_agg(jsonb_build_object('ingredientName', a.ingredient_name, 'strain', a.strain,
                  'concentrationValue', a.concentration_value, 'concentrationUnit', a.concentration_unit,
                  'resistanceScheme', a.resistance_scheme, 'resistanceGroup', a.resistance_group) order by a.position), '[]')
                  from public.input_version_actives a where a.version_id = v.id),
    'registrations', (select coalesce(jsonb_agg(jsonb_build_object('registrationId', r.id, 'countryCode', r.country_code,
                  'authorityCode', r.authority_code, 'registrationNumber', r.registration_number, 'registrant', vr.registrant,
                  'registrationStatus', vr.registration_status, 'labelDocumentId', vr.label_document_id) order by vr.position), '[]')
                  from public.input_version_registrations vr join public.input_registrations r on r.id = vr.registration_id
                 where vr.version_id = v.id),
    'documents', (select coalesce(jsonb_agg(jsonb_build_object('documentId', vd.document_id, 'role', vd.role) order by vd.position), '[]')
                  from public.input_version_documents vd where vd.version_id = v.id),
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
                  from public.input_version_uses u where u.version_id = v.id),
    'organisms', (select coalesce(jsonb_agg(jsonb_build_object('key', g.id, 'scientificName', g.scientific_name,
                  'commonName', g.common_name, 'organismType', g.organism_type, 'strain', g.strain, 'lifeStage', g.life_stage) order by g.position), '[]')
                  from public.input_version_organisms g where g.version_id = v.id),
    'targets', (select coalesce(jsonb_agg(jsonb_build_object('targetName', t.target_name, 'notes', t.notes) order by t.position), '[]')
                  from public.input_version_targets t where t.version_id = v.id),
    'recommendations', (select coalesce(jsonb_agg(jsonb_build_object('sourceDocumentId', r.source_document_id, 'organismKey', r.organism_id,
                  'targetName', r.target_name, 'situation', r.situation, 'rateMin', r.rate_min, 'rateMax', r.rate_max,
                  'rateQuantityUnit', r.rate_quantity_unit, 'rateBasis', r.rate_basis, 'intervalDays', r.interval_days,
                  'frequencyNote', r.frequency_note, 'notes', r.notes) order by r.position), '[]')
                  from public.input_version_release_recommendations r where r.version_id = v.id),
    'packages', (select coalesce(jsonb_agg(jsonb_build_object('packageKey', k.package_key, 'sizeValue', k.size_value, 'sizeUnit', k.size_unit,
                  'canonicalQuantity', k.canonical_quantity, 'canonicalUnit', k.canonical_unit, 'containerType', k.container_type,
                  'gtin', k.gtin, 'manufacturerSku', k.manufacturer_sku, 'notes', k.notes,
                  'contents', (select coalesce(jsonb_agg(jsonb_build_object('organismKey', c.organism_id, 'quantity', c.quantity, 'unit', c.unit)), '[]')
                                 from public.input_version_package_contents c where c.package_id = k.id)) order by k.position), '[]')
                  from public.input_version_packages k where k.version_id = v.id)
  )
  from public.input_product_versions v left join public.input_manufacturers m on m.id = v.manufacturer_id
  where v.id = p_version_id;
$$;

-- One product with its draft, published version, version list, documents,
-- suppliers, readiness and possible duplicates.
create or replace function public.input_product_detail(p_product_id uuid)
returns jsonb
language sql
stable
set search_path = public
as $$
  select jsonb_build_object(
    'id', p.id, 'library', p.library, 'status', p.status, 'version', p.version,
    'publishedVersionId', p.published_version_id, 'draftVersionId', p.draft_version_id,
    'createdAt', p.created_at, 'updatedAt', p.updated_at, 'updatedBy', p.updated_by, 'archivedAt', p.archived_at,
    'draft', case when p.draft_version_id is not null then public.input_version_json(p.draft_version_id) end,
    'published', case when p.published_version_id is not null then public.input_version_json(p.published_version_id) end,
    'versions', (select coalesce(jsonb_agg(jsonb_build_object('id', v.id, 'state', v.state, 'versionNumber', v.version_number,
                   'tradeName', v.trade_name, 'createdAt', v.created_at, 'publishedAt', v.published_at,
                   'publishedBy', v.published_by, 'publishReason', v.publish_reason) order by v.created_at desc), '[]')
                   from public.input_product_versions v where v.product_id = p.id),
    'documents', (select coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'kind', d.kind, 'title', d.title,
                   'originalFilename', d.original_filename, 'mimeType', d.mime_type, 'sizeBytes', d.size_bytes, 'sha256', d.sha256,
                   'sourceUrl', d.source_url, 'documentDate', d.document_date, 'verifiedAt', d.verified_at,
                   'verifiedBy', d.verified_by, 'verificationNote', d.verification_note, 'createdAt', d.created_at,
                   'usedByPublished', exists (select 1 from public.input_version_documents vd join public.input_product_versions v on v.id = vd.version_id
                                               where vd.document_id = d.id and v.state in ('published', 'superseded'))) order by d.created_at), '[]')
                   from public.input_documents d where d.product_id = p.id),
    'suppliers', (select coalesce(jsonb_agg(jsonb_build_object('supplierId', l.supplier_id, 'supplierName', s.name,
                   'supplierStatus', s.status, 'packageKey', l.package_key, 'supplierSku', l.supplier_sku,
                   'status', l.status, 'notes', l.notes) order by s.name), '[]')
                   from public.input_product_suppliers l join public.input_suppliers s on s.id = l.supplier_id where l.product_id = p.id),
    'readiness', public.input_product_readiness(p.id),
    'duplicates', public.input_product_duplicates(p.id)
  )
  from public.input_products p where p.id = p_product_id;
$$;

-- Search one library. p: {library, status ('draft'|'published'|'archived'|'needs_review'|'all'), q,
-- manufacturerId, supplierId, category, classification, resistanceGroup, missingDocumentation, limit, offset}.
create or replace function public.input_product_search(p jsonb)
returns jsonb
language sql
stable
set search_path = public
as $$
  with base as (
    select pr.*, v.id as vid, v.trade_name, v.manufacturer_id, v.category, v.classification, m.name as manufacturer_name,
           exists (select 1 from public.input_version_documents vd join public.input_documents d on d.id = vd.document_id
                    where vd.version_id = v.id and vd.role in ('label', 'product_sheet') and d.verified_at is not null) as has_verified_doc
      from public.input_products pr
      join public.input_product_versions v on v.id = coalesce(pr.draft_version_id, pr.published_version_id,
             (select x.id from public.input_product_versions x where x.product_id = pr.id order by x.created_at desc limit 1))
      left join public.input_manufacturers m on m.id = v.manufacturer_id
     where pr.library = p->>'library'
  ),
  filtered as (
    select b.* from base b
     where (coalesce(p->>'status', 'all') = 'all'
            or (p->>'status' = 'needs_review' and b.draft_version_id is not null and b.status <> 'archived')
            or b.status = p->>'status')
       and (nullif(p->>'manufacturerId', '') is null or b.manufacturer_id = (p->>'manufacturerId')::uuid)
       and (nullif(p->>'category', '') is null or b.category = p->>'category')
       and (nullif(p->>'classification', '') is null or b.classification = p->>'classification')
       and (nullif(p->>'supplierId', '') is null or exists (select 1 from public.input_product_suppliers l
              where l.product_id = b.id and l.supplier_id = (p->>'supplierId')::uuid and l.status = 'active'))
       and (nullif(p->>'resistanceGroup', '') is null or exists (select 1 from public.input_version_actives a
              where a.version_id = b.vid and upper(a.resistance_group) = upper(p->>'resistanceGroup')))
       and (coalesce((p->>'missingDocumentation')::boolean, false) = false or not b.has_verified_doc)
       and (nullif(btrim(p->>'q'), '') is null
            or b.trade_name ilike '%' || btrim(p->>'q') || '%'
            or b.manufacturer_name ilike '%' || btrim(p->>'q') || '%'
            or exists (select 1 from public.input_version_names n where n.version_id = b.vid and n.name ilike '%' || btrim(p->>'q') || '%')
            or exists (select 1 from public.input_version_actives a where a.version_id = b.vid and a.ingredient_name ilike '%' || btrim(p->>'q') || '%')
            or exists (select 1 from public.input_version_organisms g where g.version_id = b.vid
                        and (g.scientific_name ilike '%' || btrim(p->>'q') || '%' or g.common_name ilike '%' || btrim(p->>'q') || '%'))
            or exists (select 1 from public.input_registrations r where r.product_id = b.id
                        and r.normalized_number = public.input_normalize_registration(p->>'q')))
  )
  select jsonb_build_object(
    'total', (select count(*) from filtered),
    'items', (select coalesce(jsonb_agg(item order by sort_name, id), '[]') from (
      select f.id, lower(f.trade_name) as sort_name, jsonb_build_object(
        'id', f.id, 'library', f.library, 'status', f.status, 'version', f.version, 'tradeName', f.trade_name,
        'manufacturerName', f.manufacturer_name, 'category', f.category, 'classification', f.classification,
        'hasDraft', f.draft_version_id is not null,
        'publishedVersionNumber', (select v.version_number from public.input_product_versions v where v.id = f.published_version_id),
        'registrationNumbers', (select coalesce(jsonb_agg(r.registration_number order by r.registration_number), '[]')
                                  from public.input_registrations r where r.product_id = f.id),
        'actives', (select coalesce(jsonb_agg(a.ingredient_name order by a.position), '[]') from public.input_version_actives a where a.version_id = f.vid),
        'organisms', (select coalesce(jsonb_agg(g.scientific_name order by g.position), '[]') from public.input_version_organisms g where g.version_id = f.vid),
        'missingDocumentation', not f.has_verified_doc, 'updatedAt', f.updated_at) as item
        from filtered f
       order by lower(f.trade_name), f.id
       limit least(greatest(coalesce((p->>'limit')::int, 50), 1), 200) offset greatest(coalesce((p->>'offset')::int, 0), 0)
    ) page)
  );
$$;

-- Counts for the overview.
create or replace function public.input_library_overview()
returns jsonb
language sql
stable
set search_path = public
as $$
  select jsonb_build_object(
    'counts', (select coalesce(jsonb_agg(jsonb_build_object('library', library, 'status', status, 'count', n)), '[]')
                 from (select library, status, count(*) n from public.input_products group by library, status) c),
    'draftsToReview', (select count(*) from public.input_products where draft_version_id is not null and status <> 'archived'),
    'missingDocumentation', (select count(*) from public.input_products pr
       where pr.status <> 'archived' and not exists (
         select 1 from public.input_version_documents vd join public.input_documents d on d.id = vd.document_id
          where vd.version_id = coalesce(pr.draft_version_id, pr.published_version_id)
            and vd.role in ('label', 'product_sheet') and d.verified_at is not null)),
    'possibleDuplicates', (select count(*) from public.input_products pr
       where pr.status <> 'archived' and exists (
         select 1 from jsonb_array_elements(public.input_product_duplicates(pr.id)) d
          where d->>'decision' is distinct from 'not_duplicate')),
    'manufacturers', (select jsonb_build_object('active', count(*) filter (where status = 'active'), 'archived', count(*) filter (where status = 'archived')) from public.input_manufacturers),
    'suppliers', (select jsonb_build_object('active', count(*) filter (where status = 'active'), 'archived', count(*) filter (where status = 'archived')) from public.input_suppliers)
  );
$$;

-- Names of every product's current version, for the server's similar-name suggestions.
create or replace function public.input_product_name_index()
returns jsonb
language sql
stable
set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object('productId', p.id, 'library', p.library, 'status', p.status,
           'manufacturerId', v.manufacturer_id,
           'names', (select jsonb_agg(x) from (select v.trade_name as x union select n.name from public.input_version_names n where n.version_id = v.id) names))), '[]')
    from public.input_products p join public.input_product_versions v on v.id = coalesce(p.draft_version_id, p.published_version_id)
   where btrim(v.trade_name) <> '';
$$;

-- Manufacturers or suppliers with how many products refer to them.
create or replace function public.input_directory_list(p_kind text, p_q text, p_status text)
returns jsonb
language sql
stable
set search_path = public
as $$
  select coalesce(jsonb_agg(row order by lower(row->>'name')), '[]') from (
    select jsonb_build_object('id', m.id, 'name', m.name, 'countryCode', m.country_code, 'regions', '[]'::jsonb, 'website', m.website,
             'contactEmail', null, 'contactPhone', null, 'notes', m.notes, 'status', m.status, 'version', m.version, 'updatedAt', m.updated_at,
             'productCount', (select count(distinct v.product_id) from public.input_product_versions v
                               join public.input_products p on p.id = v.product_id
                              where v.manufacturer_id = m.id and v.id in (p.published_version_id, p.draft_version_id)),
             'publishedProductCount', (select count(*) from public.input_products p join public.input_product_versions v on v.id = p.published_version_id
                                        where p.status = 'published' and v.manufacturer_id = m.id)) as row
      from public.input_manufacturers m
     where p_kind = 'manufacturer'
       and (coalesce(p_status, 'all') = 'all' or m.status = p_status)
       and (nullif(btrim(p_q), '') is null or m.name ilike '%' || btrim(p_q) || '%')
    union all
    select jsonb_build_object('id', s.id, 'name', s.name, 'countryCode', s.country_code, 'regions', to_jsonb(s.regions), 'website', s.website,
             'contactEmail', s.contact_email, 'contactPhone', s.contact_phone, 'notes', s.notes, 'status', s.status, 'version', s.version,
             'updatedAt', s.updated_at,
             'productCount', (select count(distinct l.product_id) from public.input_product_suppliers l where l.supplier_id = s.id and l.status = 'active'),
             'publishedProductCount', (select count(distinct l.product_id) from public.input_product_suppliers l join public.input_products p on p.id = l.product_id
                                        where l.supplier_id = s.id and l.status = 'active' and p.status = 'published'))
      from public.input_suppliers s
     where p_kind = 'supplier'
       and (coalesce(p_status, 'all') = 'all' or s.status = p_status)
       and (nullif(btrim(p_q), '') is null or s.name ilike '%' || btrim(p_q) || '%')
  ) rows;
$$;

-- ── files: a private bucket (server only; no storage policies) ───────────────
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('input-library', 'input-library', false, 26214400, array['application/pdf', 'image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;

-- A library document's file can't be deleted, overwritten (upsert), moved or
-- renamed through Storage, by any caller including the server: the storage
-- row is refused while an input_documents row names it. Customers have no
-- storage policy at all, so they can't read, list or write this bucket; files
-- are only reached through the server's short-lived signed links.
create or replace function public.input_storage_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    if old.bucket_id = 'input-library' and exists (select 1 from public.input_documents d where d.storage_path = old.name) then
      raise exception 'Library document files can''t be deleted or replaced.' using errcode = 'P0001';
    end if;
    return old;
  end if;
  if old.bucket_id = 'input-library' and exists (select 1 from public.input_documents d where d.storage_path = old.name)
     and (new.bucket_id is distinct from old.bucket_id or new.name is distinct from old.name
          or new.version is distinct from old.version or new.metadata is distinct from old.metadata) then
    raise exception 'Library document files can''t be deleted or replaced.' using errcode = 'P0001';
  end if;
  if new.bucket_id = 'input-library' and (new.bucket_id is distinct from old.bucket_id or new.name is distinct from old.name)
     and exists (select 1 from public.input_documents d where d.storage_path = new.name) then
    raise exception 'Library document files can''t be deleted or replaced.' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

drop trigger if exists input_library_files_guard on storage.objects;
create trigger input_library_files_guard
  before update or delete on storage.objects
  for each row execute function public.input_storage_guard();

-- ── grants: the server reads; only the input_* writers change anything ───────
do $$
declare
  t text;
  f regprocedure;
begin
  for t in select c.relname from pg_class c
            where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relname like 'input\_%' loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from anon, authenticated, public, service_role', t);
    execute format('grant select on table public.%I to service_role', t);
  end loop;
  for f in select p.oid::regprocedure from pg_proc p
            where p.pronamespace = 'public'::regnamespace and p.proname like 'input\_%' loop
    execute format('revoke all on function %s from anon, authenticated, public, service_role', f);
  end loop;
end $$;

-- The server may call these (writers are SECURITY DEFINER; reads run as service_role).
grant execute on function public.input_normalize_name(text) to service_role;
grant execute on function public.input_normalize_registration(text) to service_role;
grant execute on function public.input_text_array(jsonb) to service_role;
grant execute on function public.input_pair_decision(text, uuid, uuid) to service_role;
grant execute on function public.input_current_version(uuid) to service_role;
grant execute on function public.input_directory_duplicates(text, uuid, text) to service_role;
grant execute on function public.input_product_duplicates(uuid) to service_role;
grant execute on function public.input_product_readiness(uuid) to service_role;
grant execute on function public.input_version_json(uuid) to service_role;
grant execute on function public.input_product_detail(uuid) to service_role;
grant execute on function public.input_product_search(jsonb) to service_role;
grant execute on function public.input_library_overview() to service_role;
grant execute on function public.input_product_name_index() to service_role;
grant execute on function public.input_directory_list(text, text, text) to service_role;
grant execute on function public.input_directory_save(uuid, text, text, uuid, integer, jsonb, text, jsonb) to service_role;
grant execute on function public.input_directory_set_status(uuid, text, text, uuid, text, integer, text) to service_role;
grant execute on function public.input_product_save_draft(uuid, text, uuid, text, integer, jsonb, text) to service_role;
grant execute on function public.input_product_discard_draft(uuid, text, uuid, integer, text) to service_role;
grant execute on function public.input_product_review_duplicates(uuid, text, uuid, jsonb) to service_role;
grant execute on function public.input_product_publish(uuid, text, uuid, integer, text) to service_role;
grant execute on function public.input_product_set_status(uuid, text, uuid, text, integer, text) to service_role;
grant execute on function public.input_document_add(uuid, text, uuid, text, text, text, bigint, text, text, text, text, date, text) to service_role;
grant execute on function public.input_document_verify(uuid, text, uuid, text, date, text) to service_role;
grant execute on function public.input_product_set_suppliers(uuid, text, uuid, integer, jsonb, text) to service_role;

-- ── end state ────────────────────────────────────────────────────────────────
do $$
declare
  t text;
begin
  for t in select c.relname from pg_class c
            where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relname like 'input\_%' loop
    if not (select relrowsecurity from pg_class where oid = ('public.' || t)::regclass) then
      raise exception '0179 aborted: row level security is off on public.%', t;
    end if;
    if exists (select 1 from pg_policy where polrelid = ('public.' || t)::regclass) then
      raise exception '0179 aborted: unexpected policy on public.%', t;
    end if;
    if has_table_privilege('anon', 'public.' || t, 'select, insert, update, delete, truncate, references, trigger')
       or has_table_privilege('authenticated', 'public.' || t, 'select, insert, update, delete, truncate, references, trigger') then
      raise exception '0179 aborted: a customer role can reach public.%', t;
    end if;
    if has_table_privilege('service_role', 'public.' || t, 'insert, update, delete, truncate, references, trigger') then
      raise exception '0179 aborted: service_role can write public.% directly', t;
    end if;
  end loop;
  if exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'input\_%'
              and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))) then
    raise exception '0179 aborted: a customer role can run an input_ function';
  end if;
  if exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace
              and p.proname in ('input_log', 'input_record_reviews', 'input_check_actor')
              and has_function_privilege('service_role', p.oid, 'execute')) then
    raise exception '0179 aborted: service_role can call an internal writer helper';
  end if;
  -- Prices and costs never live in the global library.
  if exists (select 1 from pg_attribute a join pg_class c on c.oid = a.attrelid
              where c.relnamespace = 'public'::regnamespace and c.relname like 'input\_%' and a.attnum > 0 and not a.attisdropped
                and a.attname ~ '(price|cost|currency|amount_paid|discount)') then
    raise exception '0179 aborted: a price or cost column exists in the product libraries';
  end if;
  -- No storage policy may open the library bucket: none may mention it, and
  -- none for a customer role may apply to every bucket.
  if exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects'
              and (coalesce(qual, '') || coalesce(with_check, '')) like '%input-library%') then
    raise exception '0179 aborted: a storage policy mentions the input-library bucket';
  end if;
  if exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects'
              and roles && array['anon', 'authenticated', 'public']::name[]
              and (coalesce(qual, '') || coalesce(with_check, '')) not like '%bucket_id%') then
    raise exception '0179 aborted: a customer storage policy applies to every bucket';
  end if;
  if not exists (select 1 from pg_trigger where tgname = 'input_library_files_guard' and tgrelid = 'storage.objects'::regclass and tgenabled <> 'D') then
    raise exception '0179 aborted: the library file guard is missing';
  end if;
  if not exists (select 1 from storage.buckets where id = 'input-library' and not public) then
    raise exception '0179 aborted: the input-library bucket is missing or public';
  end if;
  if not exists (select 1 from public.input_regulatory_authorities where country_code = 'CA' and authority_code = 'PMRA') then
    raise exception '0179 aborted: PMRA is missing';
  end if;
end $$;

commit;
