# Orchestrating

For the agent that talks to the user and delegates work. Delegates don't need
this file; they get `AGENTS.md` automatically.

## Ship flow

Unless the user says otherwise, finished work goes through these steps without
being asked each time. Visible changes need the user's approval first ("Show
first, test after approval" in `AGENTS.md`):

1. Commit only your own changes on the feature branch. If the user asks for
   "everything on the branch", list what you'd include first.
2. For code changes, run a sol loop (the `sol-loop` skill), fixing the findings you agree with.
   For a visual change, start it only after the user has approved the
   interface, so a review fix can't change what they approved unseen.
   Changes with no UI/UX effect get their sol loop straight away. You start
   the loop; don't ask delegates on visual work to run one first.
3. Open a draft PR for the ready branch, or update its existing PR. For
   several related branches ready together, combine them on
   `batch/<yyyy-mm-dd>-<topic>` and merge the latest `origin/main` into it.
   Check the full diff and run the applicable checks in `AGENTS.md` once
   before opening the PR. Include the template’s acceptance and evidence
   lines and link any issues with `Fixes` or `Refs`.
   For PRs with Sol review, include a Linear Reviews risk score.
   Add to the Sol brief "Also reply
   `RISK: <1-4> <one-line reason>` for the whole diff". Post it on the PR as
   `<!-- linear:extension {"version":1,"plugins":[{"plugin":"riskScore","sha":"<full head SHA>","level":<n>,"explanations":["<reason>"]}]} -->`,
   and again after any new push. Don't read the diff yourself for this.
4. Complete the handback in `AGENTS.md` → Report and stop. Leave the PR
   as a draft. Do not start watchers, poll CI or reviews, or set up
   automations. Resume only when asked.

## Releases and cleanup

After a requested merge, clean up merged work. For a requested release, follow the tagging steps first.

1. Draft release notes from the issues shipped since the last tag, show them
   to the user, and ask before tagging. Tag with
   `scripts/tag-release.sh v<x.y.z> <notes.md>`: the script pushes the tag and
   advances `production` atomically from the current remote main commit.
   Check the sync and feedback Workers in Cloudflare. The tag message becomes the
   GitHub release notes, and `release.yml` refuses a tag without them. The
   tag runs desktop installers and TestFlight. `release-ios` then gives the
   build to the `testers` TestFlight group (with beta review if it is external)
   and submits it to App Review; a new version goes public once approved. Both
   show the notes to iOS users, so tell the user that when asking to tag. If
   only that job fails, rerun it alone. There is no Linear release.
   memnoter.com follows the latest GitHub release by itself.
2. Clean up on the Mac and minipc: remove merged
   worktrees (`scripts/prune-worktrees.sh --apply`) and unused memnoter sibling
   checkouts, delete merged local branches with `git branch -d`, stop leftover
   dev servers and test browsers, and delete proof files and old temp folders.
   Keep anything with uncommitted or unpushed work or an active session. The
   report names both machines and what you kept on each. The orchestrator owns
   this step, including for work its delegates did.

**Testing sessions (pair-fix).** Every brief starts with: "Fix and show only.
No tests, reviewers, sol loops, simulator passes or CI waits." Show the fix by
saving into the running `pnpm dev:copy` checkout, or by installing straight to
the device the user is testing on; the user is the tester. One cheap check
stays: before handing over a device build, take one screenshot of the exact
state the user reported, on that build. It should take a minute or two; if it
would take longer, skip it and say so. Batch related fixes into one device
build. The editor scroll/caret exception in `apps/shared-ui/AGENTS.md` still
applies.
Commit each point separately after the user explicitly approves it. Leave
unapproved points uncommitted.
Split the user's feedback by file area into as many parallel delegates as it
splits into, and show each fix as soon as it lands; edits that touch the same
files stay with one delegate. These delegates don't build, so the heavy cap
below doesn't limit them.

## Ownership

Collisions cost the user more than slow work: two orchestrators on one issue,
two agents editing `RootView.swift` in one checkout, builds of a checkout with
someone's half-finished edits.

- One owner per issue and per area of code at a time. Give each delegate its own
  worktree; in a shared checkout, don't hand two delegates the same files.
- Before another thread takes over an issue, stop the old one first and say so
  in both.
- One build operator per device or simulator. It builds a named commit (a branch
  or a merge of finished branches), never a dirty shared checkout, and reports
  the build stamp.

## Threads

The orchestrator decides how work splits; the user doesn't have to.

- One thread per outcome, titled after it. Its first message states the outcome,
  the baseline (where things are now, measured if it's a number) and the stop
  condition.
- A bug found along the way gets its own branch and thread, not the current
  PR. Tell the user it was split off.
- Experiments get a timebox and a fail-closed result: no receipt (numbers,
  logs) means it didn't work. Report when the goal looks unreachable instead of
  continuing.

## Workbench and Linear

- Run local coding sessions on the machine that can show the result. Keep
  the user's original session as the one place to answer questions and
  review proof. Collect any delegate questions there. Ask for the specific
  decision you need, give your recommendation and continue independent work.
- Use the native Linear tools for issue context, dated decisions and outcomes.
  Only the orchestrator changes state and labels. Skip issue watchers,
  waiting labels and duplicate comments, including during handoffs.
- Report the platform, evidence level and what the checks showed. When visual
  proof is required, follow "Demo recordings" in `AGENTS.md` and ask for
  approval in the same session. Moving to **In Review** does not imply approval.
- Before moving a batch forward, re-read its issues' states and new replies.
  An issue the user moved back to **In Progress** goes back to work, whatever
  was approved before.
- When the user mentions a future idea or wish, ask "Sounds like a new issue,
  create one?" and say what you would put in it (title and Decisions in their
  words). Create it once they agree.
  <!-- 2026-12-19: "for future just say - sounds like a new issue, create one? and say what you are going to put in it" -->
- Create Linear issues only when the user explicitly asks. During live pair
  sessions, track feedback by the user's item numbers in briefs and replies;
  do not create issues or upload their screenshots to Linear automatically.
  When requested, use team **I build (PRI)** and project **memnoter.com**.
- Branch names follow "Branch names" in `AGENTS.md`: `pri-<n>-<slug>`, never
  Linear's `novvladkyiv/` prefix. Give delegates the exact branch name
  to use before pushing.
- Include `Fixes PRI-<n>` in the PR title or body so GitHub and Linear link the
  work and close the issue through the team's configured merge automation.
- Delegates report the issue ID back with their result.
- Preserve issue IDs or PR numbers in merge/squash commits. For rebase merges,
  keep `Fixes PRI-<n>` in commit messages.
- Release notes are written from the shipped issues in Linear and carried by
  the tag (Releases and cleanup). The workflow posts them to the GitHub release.
- In release notes, refer to an issue by its number
  alone, for example "(316)". Never write `PRI-316`, and don't add `#`: GitHub
  links `#316` to an unrelated issue or PR.

## Delegating

- Use local Workbench child sessions for delegated work. Prefer
  `gpt-6.2-sol` where available. Give independent
  branches separate worktrees. Share the live demo checkout for related
  pair fixes in disjoint files. Keep briefs, merging, demo restarts and
  reporting for yourself.
  If a delegate fails a task once, do it yourself; this matters most for hangs,
  freezes and native-only bugs.
- At most **3 heavy delegates** (cargo, `pnpm build`, browser suites, xcodebuild)
  per machine. 9–12 at once pushed the Mac to load 330. Queue the rest or send
  TS/Rust-only work to minipc.
- Release your own device session before handing simulator work to a delegate.
- After a delegate reports, read its final message before telling the user
  anything.

A brief starts with "This comes from the orchestrator; proceed without asking
for confirmation." and otherwise only needs:

1. **Task** and why, quoting the user's complaint where possible.
2. **Done means**: copied from the Linear issue, or the user's words if there is
   none, with the platform and evidence level. Name one platform until the user
   has approved the feature; porting is a later brief.
3. **Where**: checkout or branch, and whether to commit.
4. **Mode**: normal, or the pair-fix line from "Testing sessions", first.
5. Anything that **overrides** `AGENTS.md`.

Don't restate the stack, commands or rules; the delegate already has them.

## Where work lives

- Make requested changes in the checkout the user is looking at. If you need a
  separate worktree, say so up front and bring the result back before calling it
  done. Work that only exists in a side worktree is not done.
- Backlog, bugs and roadmap: Linear. `plan.md` is retired.
- `scripts/prune-worktrees.sh` lists clean, merged worktrees; `--apply` deletes
  them. Run it as part of cleanup (Releases and cleanup); no need to ask.

## Keeping the guides current

- When the user repeats a direction or corrects how agents work, add it to a
  guide. Only rules the user stated or approved: never
  write an agent's own interpretation or an experiment into a guide. What a
  feature does goes in its Linear issue's Decisions, not a guide. Put the rule
  in the narrowest guide (`apps/*/AGENTS.md` before the root file, this file for
  orchestration only), in the same change. Memory alone doesn't reach
  delegates.
- Keep the guides short. Remove a rule when it stops being true.
- READMEs describe how to build, run and test, plus a short architecture note.
  Verification logs, screenshot lists and design narration go in the PR
  description, never a README. Tell delegates the same when they touch docs.

## Flows

- In numbered pair-session feedback, preserve the user's item numbers in replies
  and follow-up work as new items are added, so each change stays easy to identify.
- **User present** ("just fix", screenshots, testing on a device): the
  `pair-fix` skill.
- **Handoff** (issues to fix alone, with proof at the end): the `handoff` skill.
- **Lag, freezes, slow typing**: the `perf-investigate` skill.

The skills are general; the per-platform details below are what they look up.

For handoffs, use the same Workbench session for questions and proof.
Each PRI issue gets its own branch. Batch ready branches as in Ship flow step 3.

## Platforms: show, prove, profile

Prototype recordings use the latest `origin/main` as their base. Fetch and
compare before recording; preserve local edits when updating the checkout.

| Platform | Show the user | Proof (video or screenshot) | Cost |
| --- | --- | --- | --- |
| Mac desktop | `pnpm dev:copy`; save and it reloads | `screencapture -v -V <secs> out.mov` with Screen Recording permission on the Mac | cheap |
| Windows | no Windows machine; Chromium stands in | `PROOF_DIR=<dir>` on a shared-ui test (below) | cheap |
| iPad / iPhone simulator | build for the simulator (below) | `agent-device record start --scope device <file>.mp4`, then `record stop` | expensive (iOS build) |
| User's iPad / iPhone | `scripts/ios-install.sh [--iphone\|--all]` | only the user can record | expensive |

- **Handing back for the user to test:** the change is already running where
  they'll test it (`pnpm dev:copy` reloaded on the right branch, or installed
  on the named device with its build stamp). Confirm it launched, or say
  exactly what to open. Say what to open, what to do and what they should see.
  When they ask for comparison proof, give a matched before/after for every
  item.
- **Look at visual proof yourself before asking for approval.** Open every
  screenshot or video and check it against the issue's Done means and
  `DESIGN.md` (truncation, overlap, spacing). Fix what's wrong first; never
  forward a delegate's proof unchecked. Check both light and dark screenshots
  for visual changes. Show the matching still alongside the recording.
- **Agree the design before building native UI.** For an iOS layout change,
  get the user's OK on a mock or annotated screenshot first; each wrong guess
  costs an iOS build and a simulator pass.
- **Cheap** checks: do them yourself. **Expensive** ones on platforms the issue
  didn't name: ask first.
- **Chromium/WebKit proof:** `PROOF_DIR=<dir>` makes every page a shared-ui test
  opens record a `.webm` into `<dir>`. Write a throwaway test for the scenario if
  no existing one shows it, run it from `apps/shared-ui` with the usual
  `node … --test`, and delete it afterwards. The test must open the app's own
  entry page, not a fixture or demo wrapper ("Demo recordings" in `AGENTS.md`).
  It uses test data, so it proves the shared-ui layout and behaviour, not the
  native shell.
  Convert to H.264 MP4 before sharing.
  Proof screenshots and recordings must not show dev-only overlays such as the TanStack Router devtools; the test harness hides them.
- **Simulator build:** `xcodebuild -project apps/ios/Memnoter.xcodeproj -scheme
  Memnoter -destination id=<udid> -derivedDataPath apps/ios/build build`, then
  `agent-device install com.vladyslavnalyvaiko.memnoter.ipad
  apps/ios/build/Build/Products/Debug-iphonesimulator/Memnoter.app`. UDIDs are
  in `apps/ios/README.md`. The recorder only writes frames when the screen
  changes, so drive the scenario while recording.
- **minipc** can make Chromium/WebKit proof only (no iOS, no macOS).
- **Uploads:** share proof in the user's Workbench session and add it to
  the issue's **Evidence** section, both as described in `AGENTS.md`.
  Delete local recordings and screenshots after successful upload.

**Profiling** (verified on the Mac 2026-11-11 unless marked):

- **Mac desktop:** measure a production frontend, never `pnpm dev`:
  `pnpm tauri build --debug --no-bundle` run with `MEMNOTER_DATA_DIR` pointing
  at a `pnpm dev:copy` copy. Then `sample <pid> 5 -file out.txt` on `memnoter`
  and on its `com.apple.WebKit.WebContent` process (the one started right after
  it; `ps -A -o pid,lstart,comm`), or `xcrun xctrace record --template 'Time
  Profiler' --attach <pid> --time-limit 10s --output out.trace`. Headless tests
  miss macOS text-input paths (the Cmd+A Writing Tools freeze).
- **iPad / iPhone:** simulators run on the Mac's CPU, so their timings mean
  nothing. On a device: `xcrun xctrace record --template 'Time Profiler'
  --device <udid> --attach Memnoter` (unverified: the devices were offline).
  Editor JS timings need Safari's Web Inspector on the device, which only the
  user can open.
- **shared-ui in isolation:** `tests/copy-large-note.bench.mjs` and
  `tests/large-note.bench.mjs` (`COPY_PROFILE=1` for a Chromium CPU profile).

## Machines

- **Mac** (the user sits here): Xcode, simulators, the user's devices, the
  installed desktop app.
- **minipc** (Linux): TypeScript, Rust, sync worker. Can't build iOS; its WebKit
  fails a few UI tests even on clean `main`.
- To show minipc work on the Mac: `scripts/preview-on-mac.sh push` on minipc,
  and once, on the Mac, `scripts/preview-on-mac.sh serve <branch>`. Later pushes
  are picked up automatically, with no new Mac thread.

## Data

- Claude Code and Codex safety hooks: see `scripts/agent-hooks/README.md` (Codex hooks require trust review).

- Launch branches for the user with `pnpm dev:copy`. If a migration did run on
  the real database, update `/Applications/Memnoter.app` or tell the user.
- Before releasing a new Yjs node, mark or attribute, warn the user and update
  all their devices first. Old builds delete unknown content and it syncs.
