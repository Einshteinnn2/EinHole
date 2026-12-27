# EinHole

Physics simulation in the browser: TypeScript, Three.js, WebGPU gas, no backend.
Live: <https://einhole-demo.web.app>. Code map: [CONTRIBUTING.md](CONTRIBUTING.md).

## Route

```text
sync → sort → build → gate → PR → review → CI → merge → deploy → done
                ↑      │ red          │ finding  │ red          │ red
                └──────┴──────────────┴──────────┘              └→ read the log
```

1. **Sync.** Run `git fetch origin main`. A local clone is often old.
2. **Sort.** Pick one row. A task that changes files gets a branch from
   `origin/main`. Write the goal, non-goals and acceptance check in the PR.

   | Task | First move | Proof |
   | --- | --- | --- |
   | Question | Read code and sources. Make no branch. | file and line |
   | Bug | `superpowers:systematic-debugging` | a test fails, then passes |
   | Behaviour or physics | `superpowers:test-driven-development` | law test |
   | Scene visuals | Save gate `shots/` first | phone before and after |
   | Library or platform API | Context7, not memory | link |

3. **Gate.** Run `npm run gate`. If it is red, fix the code. Never relax a check.
4. **PR.** One problem per PR. `Verify demo` runs the same gate.
5. **Review.** Run `code-review` on the diff. Fix each real finding.
6. **Merge.** Green `Verify demo` on the last commit and clean review: squash
   merge at once. It deploys to production. Send no preview and ask for no
   approval (owner, 2026-12-25).
7. **Deploy.** Check `Deploy demo` on current `main`. If superseded, follow the
   newer run. Retry network or login failures. Revert a broken release by PR.
8. **Done.** Require green deploy and the live smoke line for the current SHA.
   Report the result and live link.

## Forks

- Skill asks for approval → choose and report the choice.
- A step cannot be undone: ask the owner first.
- Missing tool → ask with one ready-to-click step. Continue other work.
- Unrelated gate failure → repair the gate in a separate PR.

## Gate

`npm run gate` → lint, imports, tests → build → desktop + phone → gas laws.

- Fresh checkout or lockfile change → `npm ci`.
- Gate uses Node from `.nvmrc` and installs Chromium inside the checkout.
- Claude cloud session: set `CHROMIUM_PATH=/opt/pw-browsers/chromium`.

## Rules

- Physics follows real laws. No painted-on effects or per-object scripts.
- Protocols and checks, not prose.
