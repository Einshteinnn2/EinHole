# EinHole

Physics simulation in the browser: TypeScript, Three.js, WebGPU gas, no backend.
Live: <https://einhole-demo.web.app>. Code map: [CONTRIBUTING.md](CONTRIBUTING.md).

## Start in Orca

Keep the owner's chat on `main`. Clarify the goal only if needed.
Run `git fetch origin main` and check the branch and working tree.

- **Question** → read the relevant source. Answer with a file and line.
- **Change** → reuse this task's workspace or create one from `origin/main`.
  Work in the returned path. Leave unrelated work untouched. Outside Orca
  use a branch from `origin/main`.
- **Parallel work** → use Orca orchestration. Give each edit one owner.
  Read-only reviewers can share the task workspace. Run one gate at a time.

For a new task from `main`, pass these arguments to the session's Orca CLI.
Skip the install hook and run `npm ci` in the new checkout.

```text
worktree create --name <task> --no-parent --base-branch origin/main --setup skip
```

## Route

```text
task → gate → PR → review + CI → squash → Firebase → live check
          ↑           │ finding or failure             │
          └───────────┘                      newer main? follow it
```

1. **Scope.** One problem per PR. Include the goal, non-goals and acceptance
   check. Keep the owner's request in plain language.
   Write no new module, algorithm, script, tool or dependency until a search finds no trusted, maintained
   ready one. Proof in the PR body before the code: places, queries, candidates (link, stars, release date), why not.
2. **Proof.** Pick the relevant check.

   | Task | First move | Proof |
   | --- | --- | --- |
   | Bug | `superpowers:systematic-debugging` | a test fails, then passes |
   | Behaviour | `superpowers:test-driven-development` | a test fails, then passes |
   | Physics or look of bodies | `claude-science:sci-core-lit-review` → `citation-check` → `analysis` | `*.law.test.ts` with `Source:`, tolerance, independent reference |
   | Scene visuals | Save gate `shots/` first | phone before and after |
   | Library or platform API | Context7, not memory | link |

3. **Gate.** Run `npm run gate`. If it is red, fix the code. Never relax a check.
4. **PR.** Target `main`. [Verify demo](.github/workflows/demo.yml) runs the same checks in parallel.
5. **Review.** Run `code-review` on the diff. If unavailable, use an independent
   reviewer agent. Fix real findings and recheck the final diff.
   Before merge, read the CodeRabbit comments on the PR. Fix each real finding
   or answer why not. It is not a required check: a PR without its review
   (not installed, rate limit, paused) is not blocked.
6. **Merge.** Green `Verify demo` on the last commit and clean review: squash
   merge at once. It deploys to production. Send no preview and ask for no
   approval (owner, 2026-12-25).
7. **Deploy.** Check `Deploy demo` on current `main`. If superseded, follow the
   newer run. Retry network or login failures. Revert a broken release by PR.
8. **Done.** For current `main`, require a green deploy and its log line
   `Demo smoke passed at https://einhole-demo.web.app`. Report result, PR and
   live link. Mark the task workspace completed. From the main chat, remove
   only your own temporary Orca worktree by exact ID after verifying the
   merged head, clean files, no unsaved artifacts and no active sessions.
   Never force removal or remove the owner's chat.

## Roles

One owner per change, from [.claude/agents](.claude/agents): `science`,
`render`, `interface`. Plan with `Plan`, accept with `reviewer`; neither
writes code. `scripts/`, `.github/` and configs belong to the main session.
Imports between `src/` folders: `.dependency-cruiser.json`.

## Forks

- Skill asks for approval → choose and report the choice.
- A step cannot be undone: ask the owner first.
- Missing tool → ask with one ready-to-click step. Continue other work.
- Unrelated gate failure → repair the gate in a separate PR.

## Gate

`npm run gate` → lint, law sources, imports, tests → build → load, gas laws → desktop + phone.
Sharp phone shots for a look change: `SMOKE_SCALE=3 npm run gate`.

- Fresh checkout or lockfile change → `npm ci`. Let any setup hook finish first.
- Gate uses Node from `.nvmrc` and installs Chromium inside the checkout.
- Claude cloud session: set `CHROMIUM_PATH=/opt/pw-browsers/chromium`.

## Rules

- Protocols and checks, not prose.

## Invariants

Goal: a physics engine, not a cartoon. What the screen shows follows from physical laws.
`held`: a test checks the rule. `part`: a test checks a piece, the gap is named. `open`: no test.
A new or changed test updates its row.
Test N of `e2e/effects.spec.mjs` checks one visible effect of row N in the built picture, not the whole row.

| # | Invariant | Test | State |
| - | --------- | ---- | ----- |
| 1 | Bodies and gas move only by gravity, inertia and gas forces. No scripted paths. | `src/physics/physics.test.ts` `src/physics/invariants.test.ts` `src/physics/sceneEdge.law.test.ts` `src/physics/freeMotion.law.test.ts` `src/physics/merger.law.test.ts` `src/physics/innerOrbit.law.test.ts` `src/physics/debrisMerge.law.test.ts` `src/physics/starCollision.law.test.ts` `src/physics/miniDisk.law.test.ts` `src/render/gas/gasImpulse.law.test.ts` `src/render/gas/gasDrag.law.test.ts` `src/render/gas/gasPairDisk.law.test.ts` `scripts/check-gas.mjs` `src/render/gas/gasSelfGravity.law.test.ts` `src/physics/gasAsleep.law.test.ts` `src/physics/gravity.law.test.ts` `src/physics/oneLaw.law.test.ts` `e2e/effects.spec.mjs` | part: the accretion feed puts swallowed gas back on a disk orbit; the disks and ring of the binary scene are test gas (no self-gravity, no pull or mass on the holes); the gas self-gravity tree pulls about 6% too hard; the card softens its gas self-gravity by 0.25 more than the engine and above 2048 parcels sums a sample of the sources; the GPU shock viscosity is checked by direction only; the pressure constants of the GPU gas have no source; on the card gas with two to four holes, torn gas flies past the disk without hitting or heating it (stream-disk collision, Chan et al. 2019) |
| 2 | An added body gets an orbit. A speed set by the user stays unchanged. | `src/physics/placedOrbit.law.test.ts` `src/physics/closePair.law.test.ts` `src/physics/physics.test.ts` `src/physics/tappedStar.law.test.ts` `src/physics/sceneOrbit.law.test.ts` `src/physics/twoHoleDisks.law.test.ts` `e2e/effects.spec.mjs` | held |
| 3 | The stronger source pulls the gas: hole from star, heavy star from light star, hole from hole. | `src/physics/physics.test.ts` `src/physics/tidalTails.law.test.ts` `src/physics/closePair.law.test.ts` `src/physics/rocheOverflow.law.test.ts` `src/scenes/binaryRoom.law.test.ts` `src/physics/ringSupply.law.test.ts` `scripts/check-gas.mjs` `src/render/gas/gasBody.law.test.ts` `src/physics/twoHoleDisks.law.test.ts` `src/render/gasFeed.law.test.ts` `e2e/effects.spec.mjs` | held |
| 4 | Compression and friction heat the gas visibly. | `src/physics/physics.test.ts` `src/physics/heating.law.test.ts` `src/render/gasColour.law.test.ts` `src/render/gas/gasHeat.law.test.ts` `e2e/effects.spec.mjs` | part: compression heat colours the parcel dots and the GPU gas, the one-hole disk does not use it yet, gas of a torn star is drawn at the star's temperature cooling to 5000 K, times its adiabatic compression factor (other torn gas at the engine's, capped at 5000 K), friction heat is tested in the collision step only and the shown temperature then relaxes to a formula of speed and depth that has no source, heat near a body radiates in 0.035/Ω (a numerical choice against estimator noise), screen colour checked without a hole only; on the card gas with two to four holes, torn gas flies past the disk without hitting or heating it (stream-disk collision, Chan et al. 2019) |
| 5 | Polar jets are fed only by infalling gas. | `src/physics/jetPower.law.test.ts` `src/physics/diskInflow.law.test.ts` `src/render/jetFeed.law.test.ts` `src/render/gas/gasFall.law.test.ts` `src/render/gas/gasCarry.law.test.ts` `e2e/effects.spec.mjs` | part: the screen follows the inflow; drained gas returns when the supply switch is on again (`src/physics/ringSupply.law.test.ts`), the jet's return after it is untested; on the WebGPU gas a reseed (particle slider, a new hole in a lone-hole scene) does not conserve mass, and above 4x speed on slow frames the gas runs slower than the bodies |
| 6 | Light comes only from a source or is bent by gravity. No painted halos. Solid bodies are opaque. | `src/render/emission.law.test.ts` `src/render/shadow.law.test.ts` `src/render/body.law.test.ts` `src/render/glare.law.test.ts` `src/render/firstStar.law.test.ts` `src/render/sky.law.test.ts` `src/render/gas/gasSplat.law.test.ts` `src/render/gas/gasLens.law.test.ts` `src/render/gas/gasTone.law.test.ts` `src/render/light.law.test.ts` `src/render/debrisColumn.law.test.ts` `src/render/bodyLens.law.test.ts` `src/render/farBend.law.test.ts` `src/render/gas/gasColumn.law.test.ts` `src/render/redshift.law.test.ts` `src/render/gas/gasSheet.law.test.ts` `e2e/effects.spec.mjs` | part: untested are glare blend state and level weights, the light of the WebGPU gas of 2 to 4 holes (its image position has a test; it has no second image, and the CPU parcels still use the point lens; the arcs and second images of a star or planet do not hide it, and its round occluder keeps the unstretched radius), a wide skirt inside the one parcel draw, and an invented shape of gas light (a painted ring in the disk). Known gap: on a coarse grid the light next to the critical curve changes with the grid position (0.38 to 1.20 of the fine value). Factors without a law: disk fine structure, inner fade, gains and beam compression; parcel size, skirt and gain; planet exposure 1.25 and light powers; sky gain, contrast and flashes; jet profile, colour and 15% through the disk; glare cut in the shadow; vignette; WebGPU gas colours and gains |
| 7 | Lag changes neither settings nor laws. Memory does not grow in a long scene. | `src/physics/timeRate.law.test.ts` `src/controls/sceneSwitch.test.ts` `src/render/gas/gasLayer.test.ts` `scripts/check-load.mjs` `e2e/effects.spec.mjs` | part: the long scene is 800 frames after 30 scene loads with changed settings, WebGPU memory is counted as new buffers and textures during gas steps only (`scripts/check-gas.mjs`), drawing resolution can fall to half under load |
| 8 | A simplification is allowed only if it is not visible and its law test is green. | `scripts/law-gate.test.mjs` `src/render/gas/gasMass.law.test.ts` `src/physics/physics.test.ts` `e2e/effects.spec.mjs` | part: a weak device draws 25 000 wider parcels (`src/render/gas/gasPoint.law.test.ts`); side by side the grain still differs from 100 000; screens from 1,000,000 CSS px draw the WebGPU gas at half size (compared by hand 2027-01-01, no test on pixels); at half detail the thin gas stream is drawn about twice as wide (`e2e/effects.spec.mjs` 8 checks only that nothing is lost) |
