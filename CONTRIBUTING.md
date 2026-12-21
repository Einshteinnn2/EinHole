# Contributing to EinHole

[Українською](CONTRIBUTING.uk.md) · [Run EinHole](README.md)

If you lack write access, fork the repository. Start a branch from the latest
`main` and keep the change focused on one problem. [GitHub flow][flow]

## Where to make a change

- The [main loop](src/main.ts) loads [scenes](src/scenes/presets.ts) and
  sends simulation state and [audio levels](src/audio/audioSource.ts) to
  the renderer.
- [Physics](src/physics/engine.ts) advances bodies and particles.
  [Physics tests](src/physics/physics.test.ts) check the numerical results.
- [Rendering](src/render/pipeline.ts) draws the scene with WebGL 2 and
  [shaders](src/render/shaders).
- [Controls](src/controls) handle camera movement and pointer tools.
  The [HUD](src/ui/hud.ts) binds buttons and shortcuts and displays metrics.

## Check your change

Use [Node.js 24 LTS][node] and npm. Run these commands from the project root.

1. Run [`npm ci`][ci] to install the versions in `package-lock.json`.
2. Run `npm test`. Vitest should report that all physics tests passed.
   The CPU test requires an average below 4 ms per step. If it fails under
   load, rerun it on an idle machine and report both timings.
3. Run `npm run build`. TypeScript checks the source and Vite writes
   `dist/index.html` and the assets.
4. Run `npm run preview` and open the local URL that [Vite][vite] prints.
   Check that **Gargantua Lab** and the controls appear. Press **Space** to
   pause the simulation. The pause icon changes to play. Press **Space** again
   to resume. Stop the server with **Ctrl+C**.

For documentation changes, update both languages. Run [markdownlint][lint]
and resolve any reported issues.

```sh
npx --yes markdownlint-cli2@0.25.0 "*.md" ".github/**/*.md"
```

For dependency updates, compare versions with [`npm outdated`][outdated].
Run [`npm audit`][audit] before and after the update. Include the lockfile
changes, old and new versions, and any changes in the audit findings.

## Open a pull request

Push your branch and target `main`. Describe how to reproduce the change,
link any related issue, and include commands, results and skipped checks.
For visual changes, add before and after images of the same scene.

[flow]: https://docs.github.com/en/get-started/using-github/github-flow
[node]: https://nodejs.org/en/about/previous-releases
[ci]: https://docs.npmjs.com/cli/v11/commands/npm-ci/
[vite]: https://v6.vite.dev/guide/static-deploy
[lint]: https://github.com/DavidAnson/markdownlint-cli2
[outdated]: https://docs.npmjs.com/cli/v11/commands/npm-outdated/
[audit]: https://docs.npmjs.com/cli/v11/commands/npm-audit/
