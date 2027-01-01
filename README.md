# EinHole

[**Open the simulation**](https://einhole-demo.web.app/) ·
[Українською](README.uk.md) · [Development and Orca](CONTRIBUTING.md)

## First orbit

1. Open **Сцени → Binary Singularity** at the bottom. Watch two black
   holes orbit their common center of mass.
2. Use the pause button beside the time slider. Drag to see the disk edge-on.
   Scroll to zoom.
3. Resume. Choose **Створити → Зоря** and drag across the scene to set
   the star’s velocity. Release to launch it.

## Controls

The interface is in Ukrainian. Use these labels to find each control.

| Action | Where to go |
| --- | --- |
| Toggle the controls | **H** or double-tap the scene in inspect mode |
| Restart the scene | **Сцени** → **Перезапустити сцену** |
| View telemetry | pulse icon in the bottom bar |
| Hide the interface, bring it back | crossed eye in the bottom bar, then the eye at the top right |
| Inspect a body | Cancel any active tool (**Скасувати**), then tap the body |
| Free flight | **Камера → Вільний політ**, WASD, Q/E, Shift to speed up |
| Disturb the gas | **Створити → Імпульс для газу → Увімкнути**, then drag |
| Music: play or stop, volume | speaker icon, top right |
| Music: choose a track, seek | tracks icon beside the speaker |
| Save a preset or JSON | **Налаштування → Розширені → Збережені набори** |

**Space** pauses and resumes when the scene has focus. On touch devices
without a mouse, press W, A, S or D on a keyboard to unlock free flight.

Loading a preset restarts the scene. Presets omit live positions and
trajectories.

## Run locally

Use Git, Node.js 24 LTS with npm, and a browser that supports WebGL 2.
Run these commands in a terminal.

```sh
git clone https://github.com/Einshteinnn2/EinHole.git
cd EinHole
npm ci
npm run dev
```

Open the **Local** URL that Vite prints in the terminal. You should see a
black hole against the Milky Way. Keep the terminal open while you explore. Press
**Ctrl+C** there to stop the server.

## Troubleshooting

- **Blank view.** Check WebGL 2 support. For a local build, use the current
  **Local** URL in the Vite terminal.
- **Keys have no effect.** Leave the input or menu and click empty space
  in inspect mode.
- **Slow animation.** Under **Налаштування → Основні**, lower **Деталізація**
  or **Мікрообʼєкти**. The scene keeps running.

## Model limits

This is a qualitative simulation. Massive bodies use softened Newtonian
gravity. The gas has mass and self-gravity. Near black holes the default
gas model uses the Paczyński–Wiita approximation. A shader models light
bending.

## Sky data

NASA/Goddard Space Flight Center Scientific Visualization Studio,
[Deep Star Maps 2020](https://svs.gsfc.nasa.gov/4851). Gaia DR2: ESA/Gaia/DPAC.

Planet surfaces: Mars and Jupiter maps by [Solar System Scope](https://www.solarsystemscope.com/textures/),
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), scaled to 1024x512.

## Get help or contribute

[Report a bug, ask a question, or suggest an idea][issues]. For development
setup and checks, see the [contributing guide](CONTRIBUTING.md).

[issues]: https://github.com/Einshteinnn2/EinHole/issues/new/choose
