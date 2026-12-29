-- gloop-engine testdb@0.1.0 — do not edit here; fix it in the gloop skill
-- Makes a plain Postgres container look enough like a Supabase database for migrations and RLS tests:
-- the three API roles, auth.uid()/auth.role()/auth.jwt(), a minimal auth.users, the migration version
-- table, and the test helpers in schema "tests". Every statement skips what already exists, so the same
-- file also runs on the supabase/postgres image, where the roles and the auth schema are already there.
-- Not provided: the auth service, storage, the edge runtime, pg_cron, vault, pg_net.

do $$
begin
  if not exists (select from pg_roles where rolname = 'anon') then create role anon nologin noinherit; end if;
  if not exists (select from pg_roles where rolname = 'authenticated') then create role authenticated nologin noinherit; end if;
  if not exists (select from pg_roles where rolname = 'service_role') then create role service_role nologin noinherit bypassrls; end if;
end $$;

do $$
begin
  if to_regnamespace('auth') is null then execute 'create schema auth'; end if;
  if to_regnamespace('extensions') is null then execute 'create schema extensions'; end if;
  if to_regclass('auth.users') is null then
    execute 'create table auth.users (id uuid primary key default gen_random_uuid(), email text unique, created_at timestamptz not null default now())';
  end if;
  if to_regprocedure('auth.jwt()') is null then
    execute $f$create function auth.jwt() returns jsonb language sql stable as
      $b$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $b$ $f$;
  end if;
  if to_regprocedure('auth.uid()') is null then
    execute $f$create function auth.uid() returns uuid language sql stable as
      $b$ select nullif(coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''),
                nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'), '')::uuid $b$ $f$;
  end if;
  if to_regprocedure('auth.role()') is null then
    execute $f$create function auth.role() returns text language sql stable as
      $b$ select coalesce(nullif(current_setting('request.jwt.claim.role', true), ''),
                nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role') $b$ $f$;
  end if;
end $$;

-- Same defaults a hosted project has: the API roles may use schema public, and RLS is the gate.
grant usage on schema public to anon, authenticated, service_role;
do $$
begin
  execute 'grant usage on schema auth to anon, authenticated, service_role';
exception when insufficient_privilege then null;   -- supabase/postgres image: already granted, not ours to grant
end $$;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;

create schema if not exists supabase_migrations;
create table if not exists supabase_migrations.schema_migrations (
  version text primary key,
  name text,
  applied_at timestamptz not null default now()
);

-- Test helpers. A test file runs inside one transaction that the runner rolls back.
create schema if not exists tests;
grant usage on schema tests to public;

-- Act as a signed-in user: role "authenticated" plus the JWT claims auth.uid() reads.
create or replace function tests.as_user(uid uuid, extra_claims jsonb default '{}') returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', (jsonb_build_object('sub', uid, 'role', 'authenticated') || extra_claims)::text, true);
  perform set_config('request.jwt.claim.sub', uid::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  perform set_config('role', 'authenticated', true);
end $$;

create or replace function tests.as_anon() returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', '{"role":"anon"}', true);
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', 'anon', true);
  perform set_config('role', 'anon', true);
end $$;

create or replace function tests.as_service() returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', 'service_role', true);
  perform set_config('role', 'service_role', true);
end $$;

-- Back to the role the migrations ran as (for arranging data).
create or replace function tests.as_admin() returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', '', true);
  perform set_config('role', 'none', true);
end $$;

-- Create a user row that foreign keys to auth.users can point at. Call it as admin.
create or replace function tests.make_user(uid uuid, user_email text default null) returns uuid language plpgsql security definer as $$
begin
  insert into auth.users (id, email) values (uid, coalesce(user_email, uid::text || '@example.test'));
  return uid;
end $$;

-- Number of rows a query returns for the current role.
create or replace function tests.rows(query text) returns bigint language plpgsql as $$
declare n bigint;
begin
  execute format('select count(*) from (%s) q', query) into n;
  return n;
end $$;

-- Number of rows a write statement touched for the current role (RLS hides rows from update/delete without an error).
create or replace function tests.affected(statement text) returns bigint language plpgsql as $$
declare n bigint;
begin
  execute statement;
  get diagnostics n = row_count;
  return n;
end $$;

create or replace function tests.eq(label text, got bigint, want bigint) returns void language plpgsql as $$
begin
  if got is distinct from want then
    raise exception 'FAIL %: got %, want %', label, got, want;
  end if;
  raise notice 'ok   %', label;
end $$;

-- The statement must be refused (42501: missing privilege or a row-level security violation).
-- A statement that succeeds, or fails for another reason (missing table, typo), is a failure.
create or replace function tests.denied(label text, statement text) returns void language plpgsql as $$
begin
  begin
    execute statement;
  exception
    when insufficient_privilege then
      raise notice 'ok   %', label;
      return;
  end;
  raise exception 'FAIL %: statement was allowed', label;
end $$;

-- The migration role (testdb.user) owns nothing in "tests" when another role loaded this file; let it use everything.
grant all on schema supabase_migrations to public;
grant all on table supabase_migrations.schema_migrations to public;
