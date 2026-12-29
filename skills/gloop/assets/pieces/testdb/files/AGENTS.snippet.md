### Test database
- `bash tools/gloop/testdb.sh run` starts a disposable Postgres on the Docker context from `gloop.local.json`, applies every migration, runs `backend/supabase/tests/*.sql`, and removes the container. [enforced: tools/gloop/testdb.sh]
- It covers migrations, RLS policies and SQL functions. It does not cover the auth service, the edge runtime or storage. [unenforced {{TODAY}}]
- Every table with user data gets an RLS test; pair each "sees nothing" check with a positive control. Pattern: `backend/supabase/tests/000_rls_example.sql`. [unenforced {{TODAY}}]
- `testdb.sh status` is the read-only check; `testdb.sh purge` removes this project's test containers, and the image only when this project pulled it. No Docker context is a red gate. Never skip it and never point tests at the hosted project. [enforced: tools/gloop/testdb.sh]
