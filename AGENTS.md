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
   | Behaviour or physics | `superpowers:test-driven-development` | a test of the law |
   | Look of the scene | Save `shots/` from the gate before the change. | phone images before and after |
   | Library or platform API | Context7, not memory | link |

3. **Gate.** Run `npm run gate`. If it is red, fix the code. Never relax a check.
4. **PR.** One problem per PR. `Verify demo` runs the same gate.
5. **Review.** Run `code-review` on the diff. Fix each real finding.
6. **Merge.** Green `Verify demo` on the last commit and clean review: squash
   merge at once. It deploys to production. Send no preview and ask for no
   approval (owner, 2026-12-25).
7. **Deploy.** `Deploy demo` must be green. It tests the live site. If it is red,
   read the failed step. A network or login failure: run the failed job again.
   A smoke failure: revert the merge in a new PR.
8. **Done.** Report the result and the live link. GitHub deletes the branch.

## Forks

- A skill asks for the owner's approval: do not wait. Choose, and say what you chose.
- A step cannot be undone: ask the owner first.
- A tool or connector is missing: ask with one ready-to-click step. Continue other work.
- The gate fails and your change is not the cause: repair the gate in a separate PR.

## Gate

`npm run gate`: skipped tests, unused code, extra documents → import boundaries and
tests → build → browser smoke on desktop and phone → gas laws.

- New computer: `npm ci`, then `npx playwright install chromium`.
- `package-lock.json` changed: `npm ci`.
- Claude cloud session: set `CHROMIUM_PATH=/opt/pw-browsers/chromium`.

## Rules

- Physics follows real laws. No painted-on effects or per-object scripts.
- Protocols and checks, not prose.
