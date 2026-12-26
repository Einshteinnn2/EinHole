# EinHole

[Українською](README.uk.md)

Explore black holes in an interactive 3D simulation. Pause an orbit, look
across a glowing accretion disk, or drag the mouse to launch a star.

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

## See the disk from two angles

1. Press **Space** to pause the simulation. You can still move the camera.
2. Hold the left mouse button and drag down over the scene. From above,
   the disk spreads out around the dark center.
3. Drag back up until you see the disk edge-on. The disk narrows to a band.
   Use the mouse wheel to move closer or farther away.
4. Press **H** to hide the controls and **H** again to bring them back.
   Press **Space** to resume.

## Explore the scene

The bottom bar groups scenes, cameras, and tools in that order.

- **Scenes.** Select **Binary Singularity** to watch two black holes orbit
  their common center of mass. In **Tidal Collision**, watch two disks of
  particles approach each other.
- **Cameras.** Select the first button for orbit mode or the second for
  free flight. In free flight, drag to look around. Use **W/S** to move
  forward and back, **A/D** to move left and right, and **E/Q** to rise
  and descend. Hold **Shift** to speed up.
- **Tools.** With the first tool, click a body to inspect it. In orbit mode
  the camera follows it. Click empty space to clear the selection. With the
  second tool, drag to preview a trajectory and release to launch a body.
  With the third, drag through particles to give them a local impulse.
- **Time.** In the top bar, click the button beside Pause to advance one
  physics step and stay paused. The next button restarts the current scene.

In the settings panel, choose a local audio file or allow microphone access
to make the glow respond to sound. The second tab lets you save presets in
the browser or export them as JSON. Loading a preset restarts the scene
with the saved settings. Live positions and trajectories are omitted.

## Troubleshooting

- **Blank view.** Check that the development server is running, open its
  current **Local** URL, and check that WebGL 2 is available in the browser.
- **Keys have no effect.** Click empty space in the scene with the first tool
  selected. Shortcuts are inactive while a slider or menu has focus.
- **Slow animation.** Lower the particle count in settings. This restarts
  the current scene.

## Model limits

The simulation uses softened Newtonian gravity for massive bodies. For test
particles near black holes, it uses the Paczyński–Wiita approximation by
default. A shader models how light bends. Treat the results as qualitative
illustrations of these effects.

## Sky data

NASA/Goddard Space Flight Center Scientific Visualization Studio,
[Deep Star Maps 2020](https://svs.gsfc.nasa.gov/4851). Gaia DR2: ESA/Gaia/DPAC.

## Get help or contribute

[Report a bug, ask a question, or suggest an idea][issues]. For development
setup and checks, see the [contributing guide](CONTRIBUTING.md).

[issues]: https://github.com/Einshteinnn2/EinHole/issues/new/choose
