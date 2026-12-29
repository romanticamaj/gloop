export const meta = { // gloop-engine
  name: 'gloop-milestone',
  description: 'Run one milestone: preflight from git, acceptance check and plan per feature, test-first build in a worktree, review of the diff against the stamp, bounded fix rounds, one-at-a-time landing on the integration branch, exit check. Never deploys.',
  whenToUse: 'When the owner asks to run a milestone or several features with subagents. Args: {milestone, go, agents, preflight?, features?, land?}. Start it through the gloop-milestone project skill, which gets the owner\'s go for the agent count first.',
  phases: [
    { title: 'Preflight', detail: 'milestones.mjs preflight: clean integration branch, prerequisites, human gates, scheduled runs' },
    { title: 'Plan', detail: 'per feature: are the acceptance items buildable as written; save plan.md' },
    { title: 'Build', detail: 'per feature: test-first in a worktree, fast gates, stamp' },
    { title: 'Verify', detail: 'per feature: read the diff, acceptance item against test, stamp for the exact tree; fix rounds' },
    { title: 'Land', detail: 'one at a time: update from integration, all gates once, merge with the checklist, clean up' },
    { title: 'Exit', detail: 'exit criteria: record evidence, list what needs the owner' },
  ],
}
// The Workflow runtime requires `export const meta` to open the file, so the engine mark sits on that line.
//
// Nothing in this file names a machine, an account, a path, a model or a product. Those come from
// gloop.config.json and gloop.local.json through `node tools/gloop/milestones.mjs preflight`.
// The runtime gives this script no clock, no random numbers and no file access: agents write the run
// records with `features.mjs phase`, at the start and at the end of every phase.

// ---------------------------------------------------------------- inputs
const input = typeof args === 'string' ? { milestone: args } : (args || {})
const M = input.milestone
if (!M) throw new Error('args.milestone is required, e.g. {milestone: "m1", go: "<the owner\'s words>", agents: 24}')
const ONLY = Array.isArray(input.features) && input.features.length ? input.features : null
const FEATURES_FLAG = ONLY ? ` --features ${ONLY.join(',')}` : ''

// The owner's go for the agent count comes first. Without it the run costs nothing and says what to ask.
if (!input.go || typeof input.agents !== 'number') {
  return {
    milestone: M,
    stopped: 'consent',
    next: `Run \`node tools/gloop/milestones.mjs preflight ${M}${FEATURES_FLAG}\`, tell the owner the expected agent count, and start again with go: "<their words>" and agents: <the maximum they agreed to>.`,
  }
}

const FE = 'node tools/gloop/features.mjs'
const common =
  'You are one step of a gloop milestone run in this repository. The project AGENTS.md applies; if docs/agent-rules.md exists, read it first.\n' +
  'Rules for every step of the run:\n' +
  '- Never deploy, upload, publish or release anything, never push to the production branch, never run tools/gloop/go.mjs, never read, print or store a secret, never change repository or service settings, never spend money. If your step seems to need one of these, stop and return blocked with the reason.\n' +
  '- Never lower a threshold, raise a timeout or retry count, skip, delete or weaken a test or a gate to get green. A gate that is red for a reason outside this feature is a blocker to report.\n' +
  '- Do not edit the manifests under features/ or milestones/. If an acceptance item is wrong or cannot be met as written, return blocked with the item and the reason; scope changes belong to the owner.\n' +
  '- Return blocked instead of guessing when a decision belongs to the owner, when a new dependency or paid service would be added, or when the same gate is red twice.\n' +
  `- Run records are how a later session resumes after this one dies. Where a step below says "record", run that ${FE} command exactly; do not skip it and do not write the record files by hand.\n`

// ---------------------------------------------------------------- schemas
const str = { type: 'string' }
const strs = { type: 'array', items: str }
const PREFLIGHT = {
  type: 'object',
  properties: {
    ok: { type: 'boolean' },
    problems: strs,
    notes: strs,
    integration: str,
    milestone: { type: 'object', properties: { id: str, title: str, goal: str, killCriterion: {} }, required: ['id'] },
    config: {
      type: 'object',
      properties: {
        land: str, landing: str, pushIntegration: { type: 'boolean' }, budgetFloor: { type: 'number' }, featurePrefix: str,
        models: { type: 'object', properties: { plan: {}, build: {}, verify: {}, review: {}, land: {} } },
      },
      required: ['land', 'landing'],
    },
    features: {
      type: 'array',
      items: {
        type: 'object',
        properties: { id: str, title: str, risk: str, dependsOn: strs, branch: str, rounds: { type: 'number' }, reviewers: strs, resume: {}, ownerVerify: { type: 'boolean' } },
        required: ['id', 'title', 'risk', 'dependsOn', 'branch', 'rounds', 'reviewers'],
      },
    },
    skipped: { type: 'array', items: { type: 'object', properties: { id: str, reason: str }, required: ['id', 'reason'] } },
    merged: strs,
    agents: { type: 'object', properties: { min: { type: 'number' }, max: { type: 'number' } }, required: ['min', 'max'] },
    exitCheck: { type: 'boolean' },
  },
  required: ['ok', 'problems', 'integration', 'config', 'features', 'skipped', 'agents', 'exitCheck'],
}
const PLAN = {
  type: 'object',
  properties: {
    verdict: { enum: ['ready', 'needs_decision'] },
    planFile: str,
    issues: strs,
    question: { type: 'string', description: 'when needs_decision: the one question, with the options and what each costs' },
  },
  required: ['verdict', 'issues'],
}
const BUILD = {
  type: 'object',
  properties: {
    status: { enum: ['done', 'blocked'] },
    branch: str,
    head: str,
    check: { type: 'string', description: 'the last lines of the check run' },
    notes: { type: 'string', description: 'findings you believe are wrong and why; anything the next step must know' },
    blocker: str,
  },
  required: ['status'],
}
const REVIEW = {
  type: 'object',
  properties: {
    pass: { type: 'boolean' },
    findings: {
      type: 'array',
      items: {
        type: 'object',
        properties: { severity: { enum: ['blocker', 'major', 'minor'] }, where: str, problem: str, evidence: str },
        required: ['severity', 'where', 'problem'],
      },
    },
  },
  required: ['pass', 'findings'],
}
const LANDING = {
  type: 'object',
  properties: { status: { enum: ['merged', 'blocked'] }, commit: str, cleaned: { type: 'boolean' }, blocker: str },
  required: ['status'],
}
const EXIT = {
  type: 'object',
  properties: {
    status: str,
    criteria: {
      type: 'array',
      items: { type: 'object', properties: { id: str, status: { enum: ['met', 'not_met', 'needs_owner'] }, evidence: str }, required: ['id', 'status', 'evidence'] },
    },
  },
  required: ['criteria'],
}

// A review blocks on any finding that is not minor, and also when it said pass=false without naming one.
const blocking = (r, who) => {
  if (!r) return [{ severity: 'blocker', where: who, problem: `the ${who} returned no result; run it again` }]
  const found = (r.findings || []).filter((f) => f.severity !== 'minor')
  if (r.pass === false && !found.length) found.push({ severity: 'major', where: who, problem: `the ${who} said pass=false without a blocking finding; it must restate what fails` })
  return found
}
const minors = (r) => ((r && r.findings) || []).filter((f) => f.severity === 'minor')
const fmt = (fs) => fs.map((f, i) => `${i + 1}. [${f.severity}] ${f.where}: ${f.problem}${f.evidence ? ` (evidence: ${f.evidence})` : ''}`).join('\n')
const withModel = (opts, model) => (model ? { ...opts, model } : opts)

// ---------------------------------------------------------------- preflight
phase('Preflight')
const PRE_CMD = `node tools/gloop/milestones.mjs preflight ${M}${FEATURES_FLAG} --json`
const pre = input.preflight || await agent(
  `${common}\nPreflight for milestone ${M}. Change nothing.\nRun \`${PRE_CMD}\` in the main checkout and return its JSON output exactly as printed, field for field. ` +
  'Do not add, drop, reorder or reinterpret anything, and do not check git yourself: the script derives every fact. If the command prints no JSON, return ok=false with its error text as the only problem.',
  { label: `preflight ${M}`, phase: 'Preflight', schema: PREFLIGHT, effort: 'low' },
)
if (!pre) throw new Error('the preflight agent returned nothing')
if (!pre.ok) return { milestone: M, stopped: 'preflight', problems: pre.problems, notes: pre.notes }
if (pre.agents.max > input.agents) {
  return {
    milestone: M,
    stopped: 'consent',
    next: `This run can use up to ${pre.agents.max} agents; the owner agreed to ${input.agents}. Ask again with the new number, or pass fewer features.`,
  }
}

const INTEG = pre.integration
const CFG = pre.config
const MODELS = CFG.models || {}
const LAND = input.land !== false && CFG.land === 'agent'
const BUDGET_FLOOR = input.budgetFloor || CFG.budgetFloor || 300000
const features = pre.features
const byId = Object.fromEntries(features.map((f) => [f.id, f]))
log(`${M}: ${features.length} feature(s) to build: ${features.map((f) => f.id).join(', ') || 'none'}; up to ${pre.agents.max} agents; go: "${input.go}"`)
for (const s of pre.skipped) log(`not in this run: ${s.id}: ${s.reason}`)

// The build-phase check: every gate the change selects that needs no simulator or emulator (levels fast and heavy).
const CHECK_FAST = `node tools/gloop/check.mjs --changed --base ${INTEG} --level heavy`
const CHECK_ALL = `node tools/gloop/check.mjs --changed --base ${INTEG} --level all`
// One worktree per feature, at a fixed place, so a later step and a later session can find it.
const WT = (f) => `.gloop/worktrees/${f.branch}`
const worktreeOf = (f) =>
  `Worktree: ${WT(f)} in the main checkout, on branch ${f.branch} from ${INTEG}. If it exists, continue in it. Otherwise create it with \`node tools/gloop/worktree.mjs new ${f.branch}\` ` +
  `(it also links the local config and gives the worktree its own index for ports); without that script, \`git worktree add ${WT(f)} -b ${f.branch} ${INTEG}\`, or without -b when the branch already exists. Never build in the main checkout.`
const resumeNote = (f) => (f.resume ? `\nAn earlier session worked on this feature and stopped: ${f.resume}. Do not start over. Run \`${FE} show ${f.id}\` and \`${FE} feature-status ${f.id}\` first and continue from what exists.\n` : '')

// ---------------------------------------------------------------- per feature: plan, build, verify, fix
const planFeature = (f) => agent(
  `${common}\nAcceptance check and plan for feature ${f.id} ("${f.title}", risk ${f.risk}) of ${M}. Change no tracked file.${resumeNote(f)}\n` +
  `1. Record: \`${FE} phase ${f.id} plan --start --branch ${f.branch}\`.\n` +
  `2. Run \`${FE} show ${f.id}\`. Read the manifest, any specRefs, and the code the feature builds on.\n` +
  '3. Decide whether every acceptance item can be built and tested as written: is it consistent with the others and with the code, does its named test layer exist in this project, would two people agree on whether it holds.\n' +
  `4. If yes: write the plan to the file \`plan.md\` in the directory printed by \`${FE} run-dir ${f.id}\` (keep a plan that is already there if it is still right). The plan lists, per acceptance item, the failing test to write first (file and test name exactly as the manifest names it), then the files to change, in order. Record \`${FE} phase ${f.id} plan --end\` and return verdict=ready with planFile.\n` +
  `5. If an item is wrong, contradicts another, or needs a decision that is the owner's: record \`${FE} phase ${f.id} plan --end --outcome blocked --note "<the question>"\` and return verdict=needs_decision with the issues and the one question. Do not plan around it.`,
  withModel(f.risk === 'low' ? { label: `plan ${f.id}`, phase: 'Plan', schema: PLAN, effort: 'low' } : { label: `plan ${f.id}`, phase: 'Plan', schema: PLAN }, MODELS.plan),
)

const buildFeature = (f, plan) => agent(
  `${common}\nBuild feature ${f.id} ("${f.title}") of ${M}, test first, in the feature's own worktree.${resumeNote(f)}\n` +
  `${worktreeOf(f)}\n` +
  `1. Record: \`${FE} phase ${f.id} build --start --branch ${f.branch} --worktree ${WT(f)}\`.\n` +
  `2. Read the plan (${plan.planFile || `plan.md under \`${FE} run-dir ${f.id}\``}) and \`${FE} show ${f.id}\`.\n` +
  '3. For each acceptance item: write the test the manifest names, run it and see it fail for the right reason, commit it (`test: … (failing)`), then implement until it passes and commit. A test that passes before the change proves nothing. Every new test file starts with the two comment lines the commits gate requires (`// Protects: <what breaks if this test is deleted>` and `// Scope: <what it covers and what it does not>`); a `fix:` commit touches a test or carries a `No-Test-Reason: <why>` trailer.\n' +
  `4. After each item passes: \`${FE} result ${f.id} <item-id> pass\`.\n` +
  `5. Every commit message ends with the trailer \`Feature: ${f.id}\`.\n` +
  `6. Commit everything, then run \`${CHECK_FAST}\` until it is green. It writes a stamp for the exact tree, so if you change anything afterwards, commit and run it again. Device-level gates run once at landing; run one now only if an acceptance item's own test lives in it (\`node tools/gloop/check.mjs --gate <name>\`).\n` +
  `7. \`${FE} feature-status ${f.id}\` must show every item with its test present.\n` +
  `8. Record \`${FE} phase ${f.id} build --end\` (or \`--end --outcome blocked --note "<why>"\`). Leave the worktree in place with nothing uncommitted. Do not push and do not merge.\n` +
  'Return status=done with the branch and its head, or status=blocked with the blocker.',
  withModel({ label: `build ${f.id}`, phase: 'Build', schema: BUILD }, MODELS.build),
)

const verifyFeature = (f, round) => agent(
  `${common}\nIndependent review of branch ${f.branch} (feature ${f.id} of ${M}), round ${round}. You did not write this code; assume it is wrong until shown otherwise. Change no file and do not check out the branch in the main checkout.\n` +
  'You do not rebuild and you do not run the gates again: the builder already ran them, and the stamp proves it for the exact tree.\n' +
  `1. Record: \`${FE} phase ${f.id} verify --start\`.\n` +
  `2. Stamp: run \`node tools/gloop/features.mjs gates ${f.id} --ref ${f.branch}\`. It names the gates a review needs on the exact tree of the branch head (the fast gates of the change, and the gate that holds each acceptance item's test) and exits 0 only when every one of them is stamped. A non-zero exit is a blocker finding that quotes its "NOT stamped" line. Do not run the gates to make it pass.\n` +
  `3. Read the diff: \`git diff ${INTEG}...${f.branch}\`, and \`${FE} feature-status ${f.id} --ref ${f.branch}\`.\n` +
  '4. For each acceptance item: the named test exists, it asserts what the item says (not less), and it would fail without the change. Decide the last point by reading the test against the diff; if you cannot tell, you may run that one test with the non-test part of the diff reverted in a scratch worktree (`git worktree add --detach <dir> ' + `${f.branch}` + '`, removed afterwards). Those are the only tests you may run.\n' +
  '5. Also check: tests are deterministic (no sleeps as synchronisation, no real network or device in a fast test); no test, gate or threshold was weakened, skipped or deleted; nothing outside the feature\'s scope changed; every commit on the branch carries the trailer `Feature: ' + `${f.id}` + '` in its last paragraph; no secret, key or machine path was added.\n' +
  `6. Save the findings: pipe a JSON array of {severity, where, problem, evidence} to \`${FE} findings ${f.id} --round ${round} --by verifier\` (an empty array when there are none). Severity: blocker or major must be fixed before landing; minor becomes a follow-up.\n` +
  `7. Record \`${FE} phase ${f.id} verify --end --outcome ok\` when nothing blocks, otherwise \`--outcome fail\`.\n` +
  'Return pass and the same findings, each with evidence (file:line or command output).',
  withModel({ label: `verify ${f.id} r${round}`, phase: 'Verify', schema: REVIEW }, MODELS.verify),
)

// Second reviewer, high risk only: what goes wrong for other people when this code is wrong.
const reviewFeature = (f, round) => agent(
  `${common}\nRisk review of branch ${f.branch} (feature ${f.id} of ${M}, risk high), round ${round}. Change no file; do not run gates; do not write phase records (the verifier does).\n` +
  `Read \`git diff ${INTEG}...${f.branch}\` and \`${FE} show ${f.id}\`. Look only for: who can read or change data they should not (access rules, authentication, authorisation); data that can be lost or corrupted (migrations, deletes, partial writes, retries); secrets or personal data in code, logs or tests; behaviour that differs from the acceptance text or silently narrows it; what happens on failure and on the second attempt.\n` +
  `Save the findings: pipe a JSON array of {severity, where, problem, evidence} to \`${FE} findings ${f.id} --round ${round} --by risk-reviewer\`. Return pass and the same findings.`,
  withModel({ label: `risk review ${f.id} r${round}`, phase: 'Verify', schema: REVIEW }, MODELS.review),
)

const fixFeature = (f, round, issues) => agent(
  `${common}\nFix round ${round} for branch ${f.branch} (feature ${f.id} of ${M}). Work in the feature's worktree, ${WT(f)}; do not make another.\n` +
  `1. Record: \`${FE} phase ${f.id} fix --start\`.\n` +
  '2. For each finding below: add or adjust a test that exposes it first, see it fail, then fix. If you believe a finding is wrong, change nothing for it and say why in notes.\n' +
  `3. Commit (trailer \`Feature: ${f.id}\`), then \`${CHECK_FAST}\` until green, so the stamp matches the new head.\n` +
  `4. Record \`${FE} phase ${f.id} fix --end\`. Leave nothing uncommitted. Do not push and do not merge.\n\nFindings:\n${fmt(issues)}`,
  withModel({ label: `fix ${f.id} r${round}`, phase: 'Verify', schema: BUILD }, MODELS.build),
)

const buildAndVerify = async (f, plan) => {
  const b = await buildFeature(f, plan)
  if (!b || b.status !== 'done') return { ok: false, reason: b ? b.blocker || 'the build was blocked' : 'the build agent returned nothing' }
  const followUps = []
  for (let round = 0; round <= f.rounds; round += 1) {
    const reviews = await parallel([
      () => verifyFeature(f, round),
      ...(f.reviewers.includes('review') ? [() => reviewFeature(f, round)] : []),
    ])
    const names = ['verifier', 'risk reviewer']
    const issues = reviews.flatMap((r, i) => blocking(r, names[i]))
    if (round === f.rounds || issues.length === 0) followUps.push(...reviews.flatMap(minors))
    if (issues.length === 0) return { ok: true, rounds: round, followUps }
    if (round === f.rounds) return { ok: false, reason: `findings remain after ${f.rounds} fix round(s)`, findings: issues }
    const fixed = await fixFeature(f, round + 1, issues)
    if (!fixed || fixed.status !== 'done') return { ok: false, reason: fixed ? fixed.blocker || 'the fix was blocked' : 'the fix agent returned nothing', findings: issues }
  }
  return { ok: false, reason: 'unreachable' }
}

// ---------------------------------------------------------------- landing, one at a time
const MERGE_STEPS = CFG.landing === 'pr'
  ? `Push the feature branch (never the production branch), open a pull request against ${INTEG} with the message file as its body, wait for its checks, and when they are green merge it with a merge commit whose body is the message file. A second red check run on the same branch is a stop: return blocked. Then bring the main checkout's ${INTEG} up to date with a fast-forward pull.`
  : `In the main checkout (on ${INTEG}, clean): \`git merge --no-ff -F <message file> <branch>\`. Then confirm \`git rev-parse HEAD^{tree}\` equals the Stamp trailer; if it does not, ${INTEG} moved under you: undo with \`git reset --keep ORIG_HEAD\` and start again from step 2.${CFG.pushIntegration ? ` Then push ${INTEG} to its remote.` : ' Do not push.'}`
let landQueue = Promise.resolve()
const land = (f, r) => {
  const next = landQueue.then(() => agent(
    `${common}\nLand branch ${f.branch} (feature ${f.id} of ${M}) on ${INTEG}. Landings run one at a time; you are the only one now. Every step is safe to repeat.\n` +
    `1. Record: \`${FE} phase ${f.id} land --start\`.\n` +
    `2. In the feature's worktree (${WT(f)}; if it is gone, \`git worktree add ${WT(f)} ${f.branch}\`) merge ${INTEG} into the branch. Resolve a conflict only when the resolution is mechanical; otherwise return blocked with the files.\n` +
    `3. In that worktree run \`${CHECK_ALL}\`. This is the one place the device-level gates (simulator and emulator) run. If it is red because of this feature, fix it test first and run it once more; a second red run, or a red that this feature did not cause, is a stop: return blocked with the gate and the last lines of its log.\n` +
    `4. \`node tools/gloop/stamp.mjs verify --ref HEAD --plan-base ${INTEG}\` must exit 0.\n` +
    `5. Write the landing message to a file under \`${FE} run-dir ${f.id}\`: subject \`feat: ${f.title} (${f.id})\`; body = the output of \`${FE} checklist ${f.id} --ref ${f.branch} --strict\` (it must exit 0: every item ticked, every test named), then "Review: ${r.rounds} fix round(s)", then the follow-ups below; last lines the trailers \`Feature: ${f.id}\` and \`Stamp: <output of git rev-parse HEAD^{tree} in the worktree>\`. \`${FE} check-message <file>\` must print ok.\n` +
    `6. ${MERGE_STEPS}\n` +
    `7. \`${FE} status\` must no longer show ${f.id} as in-flight. Record \`${FE} phase ${f.id} land --end\`.\n` +
    `8. Clean up with \`${FE} cleanup ${f.id}\` (after the land phase has ended: it removes the worktree and the merged branch and records the cleanup phase; it refuses when something is uncommitted or not merged: then stop and say so; never force it). Leave the run directory in place.\n` +
    `If you stop early, record \`${FE} phase ${f.id} land --end --outcome blocked --note "<why>"\`.\n\nFollow-ups (minor findings) for the message:\n${fmt(r.followUps || []) || '(none)'}`,
    withModel({ label: `land ${f.id}`, phase: 'Land', schema: LANDING }, MODELS.land),
  ))
  landQueue = next.catch(() => null)
  return next
}

// ---------------------------------------------------------------- the run, as a dependency graph
// A feature starts as soon as the features it depends on in this run have merged. It does not wait for
// unrelated features. One feature that needs the owner stops itself and its dependants, not the run.
const results = {}
const needsOwner = []
const started = {}
const start = (id) => started[id] || (started[id] = runFeature(byId[id]).catch((e) => { results[id] = { status: 'failed', reason: String(e) }; return false }))
const runFeature = async (f) => {
  const deps = await Promise.all(f.dependsOn.map((d) => (byId[d] ? start(d) : true)))
  if (deps.some((ok) => !ok)) { results[f.id] = { status: 'skipped', reason: 'a feature it depends on did not merge in this run' }; return false }
  if (budget.total && budget.remaining() < BUDGET_FLOOR) { results[f.id] = { status: 'deferred', reason: 'the token budget is below the floor; run the feature again later' }; return false }
  log(`start ${f.id}`)
  const plan = await planFeature(f)
  // No plan, no build: a feature whose plan step returned nothing is not built blind.
  if (!plan || !plan.verdict) { results[f.id] = { status: 'failed', reason: 'the plan step returned nothing; run the feature again' }; return false }
  if (plan.verdict !== 'ready') {
    needsOwner.push({ feature: f.id, question: plan.question || plan.issues.join('; ') })
    results[f.id] = { status: 'needs_decision', question: plan.question, issues: plan.issues }
    return false
  }
  const r = await buildAndVerify(f, plan)
  if (!r.ok) { results[f.id] = { status: 'failed', reason: r.reason, findings: r.findings, branch: f.branch }; return false }
  if (!LAND) { results[f.id] = { status: 'verified', branch: f.branch, rounds: r.rounds, followUps: r.followUps }; return false }
  const landed = await land(f, r)
  if (!landed || landed.status !== 'merged') { results[f.id] = { status: 'failed', reason: landed ? landed.blocker || 'landing was blocked' : 'the land agent returned nothing', branch: f.branch }; return false }
  results[f.id] = { status: 'merged', commit: landed.commit, rounds: r.rounds, followUps: r.followUps, cleaned: landed.cleaned, ownerVerify: f.ownerVerify === true }
  return true
}
for (const f of features) start(f.id)
await Promise.all(Object.values(started))

// ---------------------------------------------------------------- exit
phase('Exit')
const allMerged = features.every((f) => results[f.id] && results[f.id].status === 'merged')
let exit = null
if (pre.exitCheck && allMerged) {
  exit = await agent(
    `${common}\nExit check for milestone ${M}, in the main checkout on ${INTEG}.\n` +
    `1. Run \`node tools/gloop/milestones.mjs exit ${M} --json\`.\n` +
    '2. For each exit criterion that is not met: do what its "how" says when that is a command, a test or an inspection you can do without a device you do not have, an account, a long run, or a judgement that is the owner\'s. Record the outcome either way, a failure too: ' +
    `\`node tools/gloop/milestones.mjs record-exit ${M} <id> --status met|not_met --evidence "<command and its result, or the test name>" --by agent\`. Never record met for something you did not run.\n` +
    '3. A criterion that needs the owner is returned as needs_owner with the exact steps for them; record nothing for it.\n' +
    `4. If you recorded anything, commit milestones/${M}.evidence.jsonl alone (it is the evidence log, not a manifest) with the subject \`docs: ${M} exit evidence\`.\n` +
    `5. Return the criteria and the status line of \`node tools/gloop/milestones.mjs status ${M}\`.`,
    { label: `exit ${M}`, phase: 'Exit', schema: EXIT },
  )
} else {
  log(allMerged ? 'features outside this run are not merged yet: exit check skipped' : 'not every feature merged: exit check skipped')
}

const followUps = Object.entries(results).flatMap(([id, r]) => (r.followUps || []).map((f) => ({ feature: id, ...f })))
return {
  milestone: M,
  go: input.go,
  features: results,
  needsOwner: needsOwner.length ? needsOwner : undefined,
  ownerVerify: Object.entries(results).filter(([, r]) => r.ownerVerify).map(([id]) => id),
  followUps,
  exit,
  killCriterion: pre.milestone ? pre.milestone.killCriterion : null,
  next: allMerged
    ? `Run \`${FE} handoff\`; put the follow-ups in features/backlog.md; ask the owner to look at the ownerVerify features and to do the exit items marked needs_owner.`
    : `Run \`${FE} handoff\`. For failed features read the reason and .gloop/runs/<id>/findings.md, decide, then run again with features: [ids].`,
}
