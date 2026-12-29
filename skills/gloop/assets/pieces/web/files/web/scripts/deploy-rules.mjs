// gloop-engine web@0.1.0 — do not edit here; fix it in the gloop skill
// Two rules of the hosting setup, as pure functions (settings: web/deploy.config.json).
//   shouldBuild     the "ignored build step": build only when a path that can change the site changed,
//                   and never build a preview while previews are "off"
//   previewProblem  a preview build must be marked as using the test backend, or it does not build

const isPreview = (env) => (env.VERCEL_ENV || env.DEPLOY_ENV || "") === "preview" || (env.CF_PAGES === "1" && env.CF_PAGES_BRANCH && env.CF_PAGES_BRANCH !== env.PRODUCTION_BRANCH);

export function validRules(rules) {
  const errors = [];
  if (!Array.isArray(rules?.sitePaths) || !rules.sitePaths.length || rules.sitePaths.some((p) => typeof p !== "string" || !p || p.startsWith("/") || p.includes(".."))) errors.push("sitePaths: a non-empty array of repo-relative paths");
  if (!["off", "test-backend"].includes(rules?.previews)) errors.push('previews: "off" or "test-backend"');
  if (rules?.stripEnv !== undefined && !(Array.isArray(rules.stripEnv) && rules.stripEnv.every((n) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(n)))) errors.push("stripEnv: an array of environment variable names");
  return errors;
}

/**
 * diffStatus: exit status of `git diff --quiet <previous> HEAD -- <sitePaths>` (0 same, 1 changed, anything else unknown).
 * Returns {build, reason}. Unknown builds: an extra build is cheap, a skipped release is not.
 */
export function shouldBuild(env, rules, diffStatus) {
  if (isPreview(env) && rules.previews === "off") return { build: false, reason: 'preview deployments are off (deploy.config.json "previews")' };
  if (diffStatus === 0) return { build: false, reason: `no change under ${rules.sitePaths.join(", ")}` };
  if (diffStatus === 1) return { build: true, reason: `changes under ${rules.sitePaths.join(", ")}` };
  return { build: true, reason: "could not compare with the previous deployment; building to be safe" };
}

/** A message when this build must stop, else null. */
export function previewProblem(env, rules) {
  if (!isPreview(env)) return null;
  if (rules.previews === "off") return 'Preview deployments are off for this project (web/deploy.config.json "previews": "off"). A preview would talk to the production backend.';
  if (env.BACKEND_ENV !== "test") return 'This preview build is not marked as using the test backend. In the hosting project, set BACKEND_ENV=test and the test backend URL and keys for the Preview environment only; production values must not be shared with Preview.';
  return null;
}
