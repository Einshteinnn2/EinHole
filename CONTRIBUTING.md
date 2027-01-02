# Contributing to EinHole

[Українською](CONTRIBUTING.uk.md) · [Run EinHole](README.md)

## In Orca

**EinHole → main → agent chat → describe the result you want.**
For example, “Keep the pause button within reach when I rotate my phone.”

Use the same chat for questions. For changes, the [agent](AGENTS.md) works
in a separate checkout and returns the PR and [live demo](https://einhole-demo.web.app/).
Track the release in [GitHub Actions][runs]. No manual publish step is needed.

## By hand

If you lack write access, fork the repository. Start a branch from the latest
`main` and keep the change focused on one problem. [GitHub flow][flow]

## Where to make a change

- The [main loop](src/main.ts) loads [scenes](src/scenes/presets.ts) and
  sends simulation state to the renderer. The
  [music player](src/audio/music.ts) stops and resumes with the scene.
- [Physics](src/physics/engine.ts) advances bodies and particles.
  [Physics tests](src/physics/physics.test.ts) check the numerical results.
- [Rendering](src/render/pipeline.ts) draws the scene with WebGL 2 and
  [shaders](src/render/shaders). [Gas](src/render/gas/gasLayer.ts) can also
  use WebGPU.
- [Controls](src/controls) handle camera movement and pointer tools.
  The [HUD](src/ui/hud.ts) binds buttons and shortcuts and displays metrics; [settings controls](src/ui/settingsControls.ts) bind the sliders and switches.

## Check your change

Use [Node.js 24 LTS][node] and npm. Run [`npm ci`][ci] on a fresh checkout
or after a lockfile change. The gate installs Chromium locally and uses
`npm exec` to get the version in `.nvmrc` if your Node version differs.

```sh
npm run gate
```

The gate is the same check that the pull request runs. It writes a desktop and
a phone screenshot to `shots/`.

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

[runs]: https://github.com/Einshteinnn2/EinHole/actions/workflows/demo.yml
[flow]: https://docs.github.com/en/get-started/using-github/github-flow
[node]: https://nodejs.org/en/about/previous-releases
[ci]: https://docs.npmjs.com/cli/v11/commands/npm-ci/
[lint]: https://github.com/DavidAnson/markdownlint-cli2
[outdated]: https://docs.npmjs.com/cli/v11/commands/npm-outdated/
[audit]: https://docs.npmjs.com/cli/v11/commands/npm-audit/
