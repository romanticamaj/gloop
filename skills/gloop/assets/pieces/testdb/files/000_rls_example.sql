-- RLS test pattern. Copy this file, point it at your own tables, then delete the example table part.
-- The runner (tools/gloop/testdb.sh test) wraps each file in begin … rollback, so nothing here stays.
-- Helpers (schema "tests", from testdb-bootstrap.sql):
--   tests.as_user(uuid [, extra claims jsonb])   act as a signed-in user; auth.uid() returns that id
--   tests.as_anon() / tests.as_service() / tests.as_admin()
--   tests.make_user(uuid)                        a row in auth.users (as admin)
--   tests.rows('select …')                       rows the current role can see
--   tests.affected('update|delete …')            rows the current role could change
--   tests.eq(label, got, want)                   fails the file when they differ
--   tests.denied(label, 'statement')             the statement must be refused with 42501
-- New public tables get every right for anon and authenticated, as on the hosted platform (default privileges
-- in testdb-bootstrap.sql). So an update or delete that no policy allows changes 0 rows and is NOT an error:
-- assert it with tests.affected(…) = 0. tests.denied fits a statement that must fail (an insert against
-- "with check", or a right the migration revoked); otherwise it reports "statement was allowed".
-- Rule: pair every "sees nothing" check with a positive control that sees the rows. Without it, a missing
-- table grant or an empty table also reads as "denied" and the test proves nothing.

-- Example table. In a real test the table comes from your migrations; only the arrange/act/assert part stays.
create table public.gloop_example_notes (
  id bigint generated always as identity primary key,
  owner uuid not null references auth.users (id),
  body text not null
);
alter table public.gloop_example_notes enable row level security;
create policy notes_owner on public.gloop_example_notes
  for all to authenticated
  using (owner = auth.uid())
  with check (owner = auth.uid());
grant select, insert, update, delete on public.gloop_example_notes to anon, authenticated, service_role;

-- Arrange (as admin).
select tests.make_user('00000000-0000-0000-0000-0000000000a1');
select tests.make_user('00000000-0000-0000-0000-0000000000b2');
insert into public.gloop_example_notes (owner, body) values
  ('00000000-0000-0000-0000-0000000000a1', 'a1 note'),
  ('00000000-0000-0000-0000-0000000000b2', 'b2 note');

-- A signed-in user.
select tests.as_user('00000000-0000-0000-0000-0000000000a1');
select tests.eq('user sees only their own note',
  tests.rows('select * from public.gloop_example_notes'), 1);
select tests.eq('user cannot update another user''s note',
  tests.affected($$update public.gloop_example_notes set body = 'x' where owner = '00000000-0000-0000-0000-0000000000b2'$$), 0);
select tests.denied('user cannot insert a note owned by someone else',
  $$insert into public.gloop_example_notes (owner, body) values ('00000000-0000-0000-0000-0000000000b2', 'forged')$$);
select tests.eq('user can insert their own note',
  tests.affected($$insert into public.gloop_example_notes (owner, body) values ('00000000-0000-0000-0000-0000000000a1', 'mine')$$), 1);

-- Not signed in.
select tests.as_anon();
select tests.eq('anon sees no notes',
  tests.rows('select * from public.gloop_example_notes'), 0);

-- Positive control: the rows exist and the table is reachable.
select tests.as_service();
select tests.eq('service role sees every note (positive control)',
  tests.rows('select * from public.gloop_example_notes'), 3);
