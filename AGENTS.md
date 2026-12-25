# EinHole

Physics simulation in the browser: TypeScript, Three.js, no backend.
Live: <https://einhole-demo.web.app>. Code map: [CONTRIBUTING.md](CONTRIBUTING.md).

## Route

1. State goal, non-goals and acceptance check in the issue or PR.
2. Branch from fresh `main`. One problem per PR.
3. Bug: reproduce first (`superpowers:systematic-debugging`).
   Behaviour: failing test first (`superpowers:test-driven-development`).
   Library API: read current docs (Context7), not memory.
4. Gate: `npm test && npm run build`. `npm test` also checks import boundaries
   ([rules](.dependency-cruiser.json)). Fix the code, never relax a rule or test.
5. Scene or UI change: run the smoke check and compare phone screenshots
   before and after.
   GPU gas change (`src/render/gas`): `node scripts/check-gas.mjs` must pass.
6. Open a PR. `Verify demo` must pass. Get an independent review (`code-review`).
7. Green checks and review: merge to `main` at once (it deploys to production), with no preview step or approval wait (owner, 2026-12-25).
8. After deploy, open the live URL and confirm the change.

## Smoke check

```sh
npm run build
./node_modules/.bin/vite preview --port 4173 --strictPort &
sleep 3; node scripts/smoke-demo.mjs http://localhost:4173/; kill $!
```

Claude cloud sessions: set `CHROMIUM_PATH=/opt/pw-browsers/chromium`.

## Rules

- Physics follows real laws. No painted-on effects or per-object scripts.
- Protocols and checks, not prose. Add no other instruction or report files.
- Missing tool or connector: ask the owner with one ready-to-click step.
