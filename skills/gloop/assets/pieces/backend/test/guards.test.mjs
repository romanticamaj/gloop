// Protects: the backend guard rules and the shipped function skeleton.
// Scope: pure rule functions plus the skeleton copied into a temp directory; no database, no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { migrationProblems, nodeGlobalProblems, envNames, secretProblems, scan, sqlCode } from "../files/tools/backend-guards.mjs";

const PIECE = join(dirname(fileURLToPath(import.meta.url)), "..");
const head = (kind, extra = "") => `-- kind: ${kind}\n-- apply: no ordering\n-- old-clients: column is new and unused by old clients\n${extra}`;
const mig = (name, body = "create table a (id int);", kind = "additive", extra = "") => ({ name, text: `${head(kind, extra)}${body}\n` });

test("migration names: good list passes; bad name, duplicate version and impossible timestamp fail", () => {
  assert.deepEqual(migrationProblems([mig("20260101120000_a.sql"), mig("20260101130000_b.sql"), { name: ".gitkeep" }]), []);
  assert.match(migrationProblems([mig("2026010112_a.sql")])[0], /file name must be/);
  assert.match(migrationProblems([mig("20260101120000_A-b.sql")])[0], /file name must be/);
  assert.match(migrationProblems([{ name: "README.md" }])[0], /file name must be/);
  assert.match(migrationProblems([mig("20260101120000_a.sql"), mig("20260101120000_b.sql")])[0], /already used by 20260101120000_a\.sql/);
  assert.match(migrationProblems([mig("20261341120000_a.sql")])[0], /not a real UTC timestamp/);
});

test("migration order: a new file that sorts before an applied version fails; applied files do not", () => {
  const files = [mig("20260101120000_a.sql"), mig("20260105120000_c.sql"), mig("20260103120000_b.sql")];
  assert.deepEqual(migrationProblems(files, ["20260101120000", "20260103120000", "20260105120000"]), []);
  const p = migrationProblems(files, ["20260101120000", "20260105120000"]);
  assert.equal(p.length, 1);
  assert.match(p[0], /20260103120000_b\.sql: version sorts before 20260105120000/);
});

test("migration header: kind and old-clients are required; destructive needs ruling and restore; contract needs after", () => {
  assert.match(migrationProblems([{ name: "20260101120000_a.sql", text: "create table a ();\n" }])[0], /header needs "-- kind/);
  assert.match(migrationProblems([{ name: "20260101120000_a.sql", text: "-- kind: additive\ncreate table a ();\n" }])[0], /old-clients/);
  const d = migrationProblems([mig("20260101120000_a.sql", "drop table a;", "destructive")]);
  assert.equal(d.length, 2);
  assert.deepEqual(migrationProblems([mig("20260101120000_a.sql", "drop table a;", "destructive", "-- ruling: owner said drop it, 2026-01-01\n-- restore: pg_dump taken before, restore with psql\n")]), []);
  assert.match(migrationProblems([mig("20260101120000_a.sql", "alter table a drop column b;", "contract")])[0], /needs "-- after/);
});

test("migration kind: drops and rewrites are refused in additive and expand files; a mention in a comment is not a hit", () => {
  for (const sql of ["drop table a;", "alter table a drop column b;", "truncate a;", "alter table a rename column b to c;", "alter table a alter column b type bigint;", "alter table a alter column b set not null;", "DROP FUNCTION f();"]) {
    assert.equal(migrationProblems([mig("20260101120000_a.sql", sql)]).length, 1, sql);
    assert.equal(migrationProblems([mig("20260101120000_a.sql", sql, "expand")]).length, 1, sql);
  }
  for (const sql of ["create table a (id int);", "alter table a add column b int;", "create policy p on a using (true);", "create index on a (id); -- later we drop table old"]) {
    assert.deepEqual(migrationProblems([mig("20260101120000_a.sql", sql)]), [], sql);
  }
});

const problemsOf = (sql, kind = "additive") => migrationProblems([mig("20260101120000_a.sql", sql, kind, kind === "contract" ? "-- after: 1.4 shipped 2026-01-01\n" : "")]);

test("migration kind: COLUMN is optional, and delete, every drop and disabling row level security are refused in additive and expand", () => {
  for (const [sql, shown] of [
    ["alter table a drop b;", /"drop b"/],
    ["alter table a drop if exists b;", /"drop if"/],
    ["alter table a rename b to c;", /"rename"/],
    ["alter table a rename to z;", /"rename to"/],
    ["alter table a alter b type bigint;", /"alter b type"/],
    ["alter table a alter b set data type bigint using b::bigint;", /"alter b set data type"/],
    ['alter table a alter column "my col" type text;', /type/],
    ["delete from a where id > 3;", /"delete from"/],
    ["with gone as (delete from a returning id) select 1;", /"delete from"/],
    ["drop policy p on a;", /"drop policy"/],
    ["drop policy if exists p on a; create policy p on a using (true);", /"drop policy"/],
    ["alter table a drop constraint c;", /"drop constraint"/],
    ["drop trigger t on a;", /"drop trigger"/],
    ["drop view v;", /"drop view"/],
    ["drop materialized view v;", /"drop materialized"/],
    ["drop index if exists i;", /"drop index"/],
    ["DROP   INDEX CONCURRENTLY i;", /"DROP INDEX"/],
    ["drop extension pg_trgm;", /"drop extension"/],
    ["alter table a disable row level security;", /"disable row level security"/],
  ]) {
    for (const kind of ["additive", "expand"]) {
      const p = problemsOf(sql, kind);
      assert.equal(p.length, 1, `${kind}: ${sql}`);
      assert.match(p[0], shown, sql);
      assert.match(p[0], new RegExp(`not allowed in a ${kind} migration`));
    }
    assert.deepEqual(problemsOf(sql, "contract"), [], `contract may: ${sql}`);
  }
  // What stays allowed: loosening a column, and the word in a place where it removes nothing.
  for (const sql of [
    "alter table a alter column b drop default;",
    "alter table a alter b drop not null;",
    "alter table a add column b int references c (id) on delete cascade;",
    "create policy p on a for delete using (true);",
    "create trigger t after insert or delete on a for each row execute function f();",
    "grant select, delete on a to authenticated;",
    "alter type mood add value 'calm';",
    "alter table a enable row level security;",
    "alter table a add column type text;",
  ]) assert.deepEqual(problemsOf(sql), [], sql);
});

test("migration kind: a comment, string, quoted name or function body can neither hide a destructive statement nor fake one", () => {
  // Hidden before the fix: the string opens what a plain comment pattern takes for a comment.
  for (const sql of [
    "select '/*'; drop table a; select '*/';",
    "select '--'; truncate a;",
    "select 'it''s'; delete from a;",
    "select 'a\\'; drop table a; select '\\';",                       // a backslash ends nothing in a standard string
    "/* outer /* inner */ still a comment */ drop table a;",            // block comments nest
    "select $q$ text $q$; drop table a;",
    'comment on column a."x" is $$note$$; alter table a drop "x";',
    "do $$ begin drop table a; end $$;",                                 // a DO body runs when the migration is applied
    "DO LANGUAGE plpgsql $body$ begin delete from a; end $body$;",
    "select $1; drop table a;",                                          // $1 is a parameter, not a quote
  ]) assert.equal(problemsOf(sql).length, 1, sql);
  // Faked before the fix: the words are data or a definition, not a statement that runs now.
  for (const sql of [
    "comment on table a is 'we will drop column b later';",
    "insert into notes (body) values ('delete from a; truncate a');",
    "select E'it\\'s; drop table a; --';",                             // E'…' has backslash escapes
    "create function f() returns void language sql as $$ truncate a $$;",
    "create function g() returns trigger language plpgsql as $fn$ begin delete from a; return new; end $fn$;",
    'create table "drop table" (id int);',
    "/* drop table a; /* rename b */ truncate a; */ create table b (id int);",
    "create table b (id int); -- drop policy p on a",
  ]) assert.deepEqual(problemsOf(sql), [], sql);
});

test("sqlCode: what is left is the statement text only, and an unterminated string or comment swallows the rest", () => {
  assert.equal(sqlCode("select 'x' -- c\nfrom \"T\";").replace(/\s+/g, " "), "select '' from _q_;");
  assert.doesNotMatch(sqlCode("select 'open; drop table a;"), /drop/);
  assert.doesNotMatch(sqlCode("/* open drop table a;"), /drop/);
  assert.doesNotMatch(sqlCode("select $$ open drop table a;"), /drop/);
});

test("node globals: bare Buffer/process/require/__dirname fail; imported or commented ones pass", () => {
  assert.equal(nodeGlobalProblems("f.ts", "const b = Buffer.from('a');").length, 1);
  assert.equal(nodeGlobalProblems("f.ts", "const e = process.env.X;").length, 1);
  assert.equal(nodeGlobalProblems("f.ts", "const fs = require('fs'); const d = __dirname;").length, 2);
  assert.deepEqual(nodeGlobalProblems("f.ts", 'import { Buffer } from "node:buffer";\nconst b = Buffer.from("a");'), []);
  assert.deepEqual(nodeGlobalProblems("f.ts", 'import process from "node:process";\nconst e = process.env.X;'), []);
  assert.deepEqual(nodeGlobalProblems("f.ts", '// Buffer.from is not available\nconst s = "process.env";\nconst x = my.process.y; const z = this.Buffer(1);'), []);
});

test("secret names: literal reads are collected; missing, extra and computed names are problems; platform names are free", () => {
  const e = envNames('const a = Deno.env.get("A_KEY") ?? ""; const u = Deno.env.get(\'SUPABASE_URL\'); // Deno.env.get("COMMENTED")');
  assert.deepEqual(e, { names: ["A_KEY", "SUPABASE_URL"], dynamic: false });
  assert.equal(envNames("const v = Deno.env.get(k);").dynamic, true);
  assert.deepEqual(secretProblems("fn", ["A_KEY", "SUPABASE_URL"], ["A_KEY"]), []);
  assert.match(secretProblems("fn", ["A_KEY"], [])[0], /reads A_KEY but secrets\.json does not list it/);
  assert.match(secretProblems("fn", [], ["OLD"])[0], /lists OLD but the code does not read it/);
  assert.match(secretProblems("fn", [], undefined)[0], /secrets\.json is missing/);
  assert.match(secretProblems("fn", [], [], true)[0], /computed name/);
});

function projectFromSkeleton() {
  const root = mkdtempSync(join(tmpdir(), "gloop-backend-"));
  cpSync(join(PIECE, "files/backend"), join(root, "backend"), { recursive: true });
  mkdirSync(join(root, "tools/gloop"), { recursive: true });
  cpSync(join(PIECE, "files/tools/backend-guards.mjs"), join(root, "tools/gloop/backend-guards.mjs"));
  return root;
}
const { NODE_TEST_CONTEXT: _ctx, ...ENV } = process.env;   // a nested node --test stays silent when it inherits this
const nodeTest = (root, glob) => spawnSync(process.execPath, ["--test", ...glob], { cwd: root, encoding: "utf8", env: ENV });

// The handler tests import .ts files, which Node does from 22.18 on; the skeleton's own first test says so by name.
const [nodeMajor, nodeMinor] = process.versions.node.split(".").map(Number);
const importsTs = nodeMajor > 22 || (nodeMajor === 22 && nodeMinor >= 18);
test("the shipped skeleton passes its own guards and its handler test in Node", { skip: !importsTs && "needs Node 22.18 or newer" }, () => {
  const root = projectFromSkeleton();
  assert.deepEqual(scan(root).problems, []);
  const r = nodeTest(root, ["backend/test/guards.test.mjs", "backend/test/health.test.mjs"]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /# pass 5/);
  rmSync(root, { recursive: true });
});

test("scan on a project: an unlisted secret, a Node global in _shared and a bad migration each turn the guard test red", () => {
  const root = projectFromSkeleton();
  writeFileSync(join(root, "backend/supabase/functions/health/index.ts"), 'import { makeHandler } from "./handler.ts";\nconst k = Deno.env.get("NEW_KEY");\nDeno.serve(makeHandler({ now: () => 0, allowedOrigins: () => Deno.env.get("ALLOWED_ORIGINS") ?? k ?? "" }));\n');
  writeFileSync(join(root, "backend/supabase/functions/_shared/key.ts"), "export const eq = (a: string, b: string) => Buffer.from(a).equals(Buffer.from(b));\n");
  writeFileSync(join(root, "backend/supabase/migrations/20260101120000_a.sql"), "create table a ();\n");
  mkdirSync(join(root, "ops"));
  writeFileSync(join(root, "ops/backend-deployed.json"), JSON.stringify({ migration: { "20260201120000": {} } }));
  const { problems } = scan(root);
  assert.equal(problems.length, 4, problems.join("\n"));
  assert.ok(problems.some((p) => /reads NEW_KEY/.test(p)));
  assert.ok(problems.some((p) => /_shared\/key\.ts: uses Buffer/.test(p)));
  assert.ok(problems.some((p) => /sorts before 20260201120000/.test(p)));
  assert.ok(problems.some((p) => /header needs/.test(p)));
  assert.notEqual(nodeTest(root, ["backend/test/guards.test.mjs"]).status, 0);
  rmSync(root, { recursive: true });
});
