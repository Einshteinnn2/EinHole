import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { chromium, devices } from 'playwright';
import { preview } from 'vite';

// Usage: node scripts/smoke-demo.mjs [URL] [--only=desktop|phone|settings|controls]
// [--part=1/2, a share of the control checks]. Without a URL it serves dist/ itself.
const only = process.argv.find((arg) => arg.startsWith('--only='))?.slice('--only='.length);
const share = process.argv.find((arg) => arg.startsWith('--part='))?.slice('--part='.length) ?? '1/1';
const [part, parts] = share.split('/').map(Number);
assert(/^\d+\/\d+$/.test(share) && part >= 1 && part <= parts, 'A part is given as 1/2');
const target = process.argv.slice(2).find((arg) => !arg.startsWith('--'));
const server = target
  ? null
  : await preview({ logLevel: 'error' });
const url = target ?? server.resolvedUrls.local[0];
// Controls and errors do not depend on pixel density, and software WebGL pays for every pixel.
// Layout is in CSS pixels, so it stays as on the device. SMOKE_SCALE=3 gives sharp shots.
const deviceScaleFactor = Number(process.env.SMOKE_SCALE) || 0.5;
const profiles = {
  desktop: { viewport: { width: 960, height: 540 }, deviceScaleFactor },
  phone: { ...devices['iPhone 15'], deviceScaleFactor },
};
// Its own part, on the local build only: software WebGL takes long over every picture.
if (server) profiles.settings = profiles.controls = { viewport: { width: 640, height: 400 }, deviceScaleFactor };
await mkdir('shots', { recursive: true });
const expectedHtml = await readFile('dist/index.html');
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH, // unset = Playwright's own browser (CI)
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});

// Music without the network or a codec: keep only who is playing.
function stubMedia() {
  const playing = new Set();
  const media = HTMLMediaElement.prototype;
  media.play = function () { playing.add(this); return Promise.resolve(); };
  media.pause = function () { playing.delete(this); };
  Object.defineProperty(media, 'paused', { configurable: true, get() { return !playing.has(this); } });
  Object.defineProperty(media, 'src', { configurable: true,
    get() { return this.dataset.src ?? ''; },
    set(url) { this.dataset.src = url; this.dataset.time = 0; this.dispatchEvent(new Event('durationchange')); } });
  // A 200 s track: enough to seek in.
  Object.defineProperty(media, 'duration', { configurable: true, get() { return this.dataset.src ? 200 : NaN; } });
  Object.defineProperty(media, 'currentTime', { configurable: true,
    get() { return Number(this.dataset.time ?? 0); },
    set(time) { this.dataset.time = time; this.dispatchEvent(new Event('timeupdate')); } });
  window.musicTime = () => [...playing][0]?.currentTime ?? -1;
  window.musicPlaying = () => playing.size > 0;
  window.musicSource = () => [...playing][0]?.src ?? '';
}

// A load picks its scene by chance: the checks below start from the lab.
const toLab = (page) => page.locator('[data-scene="gargantua"]').evaluate((button) => button.click());

const errors = [];
try {
  assert(!only || profiles[only], `Unknown profile ${only}`);
  for (const [name, options] of Object.entries(profiles)) {
    if (only && name !== only) continue;
    const page = await browser.newPage(options);
    page.setDefaultTimeout(30_000);
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text());
    });
    page.on('requestfailed', (request) => {
      errors.push(`${request.failure()?.errorText}: ${request.url()}`);
    });
    await page.addInitScript(stubMedia);
    await page.addInitScript(() => {
      document.addEventListener('webglcontextlost', () => console.error('WebGL context lost'), true);
    });

    const response = await page.goto(url);
    assert(response?.ok(), `Demo returned HTTP ${response?.status()}`);
    assert(expectedHtml.equals(await response.body()), 'Demo HTML differs from the verified build');

    await page.locator('canvas#viewport').waitFor({ state: 'visible' });
    await page.getByRole('button', { name: 'Сцени', exact: true }).waitFor({ state: 'visible' });
    // The frame rate sits in telemetry. Only the render loop updates its initial class.
    await page.waitForFunction(() => {
      const fps = document.querySelector('#tel-fps');
      return fps && fps.className !== 'metric-value';
    });
    assert(await page.locator('#viewport').evaluate((canvas) => {
      const gl = canvas.getContext('webgl2');
      return gl && !gl.isContextLost();
    }), 'Demo has no live WebGL 2 context');
    await toLab(page);

    // Every setting of the scene reaches it: on a paused scene the picture changes, or the
    // saved preset, which is read from the engine, does.
    if (name === 'settings' || name === 'controls') {
      await page.locator('#btn-pause').click();
      await page.locator('[data-open="settings"]').click();
      await page.locator('[data-panel-mode="advanced"]').click();
      // Without a value: the far end of the slider, or the other state of the box. Returns the old value.
      const set = (id, value) => page.evaluate(([id, value]) => {
        const input = document.getElementById(`ctl-${id}`);
        const box = input.type === 'checkbox';
        const old = box ? input.checked : input.value;
        if (box) input.checked = value ?? !old;
        else input.value = value ?? (old - input.min > (input.max - input.min) / 2 ? input.min : input.max);
        input.dispatchEvent(new Event(box ? 'change' : 'input', { bubbles: true }));
        if (id === 'pcount') input.dispatchEvent(new Event('change', { bubbles: true }));
        return old;
      }, [id, value]);
      const changes = async (id, read, what) => {
        const before = await read();
        const old = await set(id);
        assert.notEqual(await read(), before, `${id} does not ${what}`);
        await set(id, old);
      };
      const saved = () => page.evaluate(() => {
        document.getElementById('btn-preset-save').click();
        const { name, ...preset } = Object.values(JSON.parse(localStorage.getItem('einhole_user_presets_v1'))).at(-1);
        localStorage.clear();
        return JSON.stringify(preset);
      });
      // After two frames: a slow renderer otherwise hands out the frame from before the change.
      const shot = async () => {
        await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
        return (await page.screenshot({ clip: { x: 0, y: 60, width: 640, height: 260 }, timeout: 90_000 })).toString('base64');
      };
      // The camera may still be gliding: take the picture once two in a row agree.
      const picture = async () => {
        let last = await shot();
        for (let i = 0; i < 20; i++) {
          await page.waitForTimeout(300);
          const next = await shot();
          if (next === last) return next;
          last = next;
        }
        assert.fail('A paused scene does not stand still');
      };
      // The largest difference of one colour, 0 to 255. A paused scene settles by 1 or 2 on its own.
      const difference = (a, b) => page.evaluate(async (shots) => {
        const [x, y] = await Promise.all(shots.map(async (shot) => {
          const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${shot}`)).blob());
          const context = new OffscreenCanvas(image.width, image.height).getContext('2d');
          context.drawImage(image, 0, 0);
          return context.getImageData(0, 0, image.width, image.height).data;
        }));
        return x.reduce((most, value, i) => Math.max(most, Math.abs(value - y[i])), 0);
      }, [a, b]);
      if (name === 'settings') {
        assert(await page.locator('[data-basic] #ctl-tidal').count(), 'Break-up of bodies is not on the basic tab');
        for (const id of ['timescale', 'g', 'pw', 'feed', 'tidal', 'gw', 'visc', 'pcount']) await changes(id, saved, 'reach the scene');
        // The lightest scene: every picture below is drawn faster.
        await set('pcount', '2000');
        await set('detail', '0.5');
        // Auto resolution would redraw on its own.
        await set('drs', false);
        await page.keyboard.press('Escape');
        // Nothing is put back: the picture after one setting is the picture before the next.
        // Detail takes a small step, because software WebGL pays for every pixel.
        let last = await picture();
        for (const [id, value] of [['bloom'], ['detail', '0.6'], ['density'], ['temp'], ['doppler'], ['nebula'], ['stars'], ['fov'], ['mass']]) {
          await set(id, value);
          const next = await picture();
          assert(await difference(last, next) > 3, `${id} does not change the picture`);
          last = next;
        }
        // A scene without a black hole keeps its settings in place, off, with the reason.
        await page.locator('[data-open="scenes"]').click();
        await page.locator('[data-scene="cloud"]').click();
        assert.deepEqual(await page.evaluate(() => ['density', 'temp', 'visc', 'doppler', 'feed', 'tidal', 'pw', 'gw']
          .filter((id) => {
            const input = document.getElementById(`ctl-${id}`);
            return !input.disabled || !input.closest('.locked') || input.closest('.control-row, .toggle-row').style.display === 'none';
          })), [], 'A setting of a black hole is not off in the cloud');
      } else {
        // Every control of the interface: used, seen to act, and taken back where it was used.
        // A control that this list does not know, and a listed one that is gone, fail the build.
        await page.reload();
        await page.getByRole('button', { name: 'Сцени', exact: true }).waitFor();
        await toLab(page);
        await page.locator('#btn-pause').click();
        await set('pcount', '2000');
        await set('detail', '0.5');
        await set('drs', false);

        const click = (selector) => page.locator(selector).first().click();
        const shown = (selector) => page.locator(selector).first().isVisible();
        const text = (selector) => page.locator(selector).textContent();
        const attr = (selector, name) => page.locator(selector).first().getAttribute(name);
        const distance = async () => parseFloat(await text('#tel-distance'));
        const until = (what, test) => page.waitForFunction(test, null, { timeout: 60_000, polling: 250 })
          .catch(() => assert.fail(what));
        // Opens a panel only if it is shut; settings show the tab that holds the control.
        const open = async (sheet, tab) => {
          if (!await shown(`[data-sheet="${sheet}"]`)) await click(`[data-open="${sheet}"]`);
          if (tab) await click(`[data-panel-mode="${tab}"]`);
        };
        const shut = async () => { for (let i = 0; i < 3; i++) await page.keyboard.press('Escape'); };
        const differs = async (what, before) => assert(await difference(before, await picture()) > 3, what);
        const TRACK_COUNT = await page.locator('[data-track]').count();
        // A value goes there and comes back; `read` is what the scene runs with.
        const there = async (id, read) => {
          const before = await read();
          const old = await set(id);
          assert.notEqual(await read(), before, `${id} has no effect`);
          await set(id, old);
          assert.equal(await read(), before, `${id} has no way back`);
        };
        const state = (id) => async () => there(id, saved);
        const camera = async (mode) => { await open('camera'); await click(`[data-cam="${mode}"]`); await shut(); };
        // A drag over the scene turns an orbit camera and leaves a still one.
        const drag = async (dx) => {
          await page.mouse.move(200, 150);
          await page.mouse.down();
          await page.mouse.move(200 + dx, 150, { steps: 6 });
          await page.mouse.up();
        };
        const turns = async () => {
          const before = await picture();
          await drag(150);
          const moved = await difference(before, await picture()) > 3;
          await drag(-150);
          return moved;
        };
        const held = async (key, count = 12) => {
          const frames = () => page.evaluate((n) => new Promise((done) => {
            const step = () => (n-- ? requestAnimationFrame(step) : done());
            step();
          }), count);
          await page.keyboard.down(key);
          await frames();
          await page.keyboard.up(key);
          await frames();
        };
        const fly = async (speed) => {
          await set('camspeed', String(speed));
          await camera('free');
          const from = await distance();
          await held('KeyS');
          const gone = Math.abs(await distance() - from);
          await camera('orbit');
          return gone;
        };
        const sheetButton = (sheet) => async () => {
          await shut();
          await click(`[data-open="${sheet}"]`);
          assert(await shown(`[data-sheet="${sheet}"]`), `${sheet} does not open`);
          await click(`[data-open="${sheet}"]`);
          assert(!await shown(`[data-sheet="${sheet}"]`), `${sheet} does not close at the same button`);
        };
        const closeButton = (sheet) => async () => {
          await shut();
          await open(sheet);
          await click(`[data-sheet="${sheet}"] [data-close-sheet]`);
          assert(!await shown(`[data-sheet="${sheet}"]`), `the cross of ${sheet} does not close`);
          await open(sheet); // the way back is the panel's own button
          await shut();
        };
        const scene = (id, from) => async () => {
          const now = async () => JSON.parse(await saved()).sceneId;
          const pick = async (which) => { await open('scenes'); await click(`[data-scene="${which}"]`); };
          await pick(from);
          await pick(id);
          assert.equal(await now(), id, `scene ${id} does not load`);
          await pick(from);
          assert.equal(await now(), from, `no way back from scene ${id}`);
        };
        const track = (index) => async () => {
          const other = (index + 1) % TRACK_COUNT;
          const pick = async (which) => {
            await open('tracks');
            await click(`[data-track="${which}"]`);
            assert.equal(await attr(`[data-track="${which}"]`, 'aria-pressed'), 'true', `track ${which} is not chosen`);
            return page.evaluate(() => window.musicSource());
          };
          const before = await pick(other);
          assert.notEqual(await pick(index), before, `track ${index} does not change the music`);
          assert.equal(await pick(other), before, `no way back from track ${index}`);
          await shut();
        };
        // A tool starts from the create panel and ends at the same button of the dock.
        const tool = (start, names, cancel) => async () => {
          await shut();
          await open('create');
          if (start === '[data-tool="impulse"]') await page.evaluate(() => { document.querySelector('.tool-details').open = true; });
          await click(start);
          assert(await shown('#placement-banner'), `${start} starts nothing`);
          assert.equal(await text('#placement-name'), names, `${start} starts another tool`);
          await click(cancel);
          assert(!await shown('#placement-banner'), `${start} is not cancelled by ${cancel}`);
        };
        const firstPreset = async () => {
          await open('settings', 'advanced');
          await click('#btn-preset-save');
          return page.locator('#preset-select').inputValue();
        };
        const KEY = 'einhole_user_presets_v1';
        const restored = async (id, load) => {
          const before = await saved();
          await firstPreset();
          const kept = await page.evaluate((key) => localStorage.getItem(key), KEY);
          await set(id);
          assert.notEqual(await saved(), before, `${id} has no effect`);
          // Reading the scene saves over the store, so the chosen set goes back into it.
          await page.evaluate(([key, value]) => {
            const name = document.getElementById('preset-select').value;
            localStorage.setItem(key, JSON.stringify({ [name]: Object.values(JSON.parse(value))[0] }));
          }, [KEY, kept]);
          await load();
          // A file is read in the background: ask until it is in.
          let now = await saved();
          for (let i = 0; i < 40 && now !== before; i++) {
            await page.waitForTimeout(250);
            now = await saved();
          }
          assert.equal(now, before, 'A saved set does not bring the settings back');
        };

        const BODY_NAMES = { black_hole: 'Чорна діра', star: 'Зоря', planet: 'Планета' };
        const CONTROLS = {
          'btn-pause': async () => {
            const before = await attr('#btn-pause', 'aria-label');
            await click('#btn-pause');
            assert.notEqual(await attr('#btn-pause', 'aria-label'), before);
            await click('#btn-pause');
            assert.equal(await attr('#btn-pause', 'aria-label'), before);
          },
          'btn-hide-hud': async () => {
            await shut();
            await click('#btn-hide-hud');
            assert(!await shown('#btn-pause'), 'the interface stays');
            await click('#btn-hide-hud');
            assert(await shown('#btn-pause'), 'the interface does not come back');
          },
          'btn-music': async () => {
            const before = await page.evaluate(() => window.musicPlaying());
            await click('#btn-music');
            await until('the music button does nothing', `window.musicPlaying() === ${!before}`);
            await click('#btn-music');
            await until('the music button has no way back', `window.musicPlaying() === ${before}`);
          },
          'ctl-volume': async () => {
            const before = await text('#val-volume');
            await page.locator('#ctl-volume').fill('0.2', { force: true });
            assert.equal(await text('#val-volume'), '20%');
            await page.locator('#ctl-volume').fill(String(parseInt(before, 10) / 100), { force: true });
            assert.equal(await text('#val-volume'), before);
          },
          'ctl-seek': async () => {
            await open('tracks');
            await click('[data-track="0"]');
            await until('no track length', () => !document.querySelector('#ctl-seek').disabled);
            for (const [to, reads] of [['100', '1:40'], ['0', '0:00']]) {
              await page.locator('#ctl-seek').fill(to);
              assert.equal(await text('#seek-now'), reads, 'the seek bar does nothing');
              assert.equal(await page.evaluate(() => window.musicTime()), Number(to), 'the seek bar does not move the music');
            }
            await shut();
          },
          ...Object.fromEntries(['scenes', 'camera', 'create', 'settings', 'telemetry', 'tracks'].map((s) => [`open=${s}`, sheetButton(s)])),
          ...Object.fromEntries(['scenes', 'camera', 'create', 'settings', 'telemetry', 'tracks'].map((s) => [`close=${s}`, closeButton(s)])),
          ...Object.fromEntries(Array.from({ length: TRACK_COUNT }, (_, i) => [`track=${i}`, track(i)])),
          ...Object.fromEntries(['gargantua', 'binary', 'tidal_collision', 'cloud', 'algol', 'merger']
            .map((id) => [`scene=${id}`, scene(id, id === 'gargantua' ? 'binary' : 'gargantua')])),
          ...Object.fromEntries(['basic', 'advanced'].map((tab) => [`panel-mode=${tab}`, async () => {
            const other = tab === 'basic' ? 'advanced' : 'basic';
            await open('settings', other);
            assert.equal(await shown(`#ctl-${tab === 'basic' ? 'mass' : 'g'}`), false);
            await open('settings', tab);
            assert(await shown(`#ctl-${tab === 'basic' ? 'mass' : 'g'}`), `tab ${tab} does not show`);
            await open('settings', other);
            assert.equal(await shown(`#ctl-${tab === 'basic' ? 'mass' : 'g'}`), false, `no way back from tab ${tab}`);
            await shut();
          }])),
          'ctl-timescale': state('timescale'), 'ctl-g': state('g'), 'ctl-pw': state('pw'), 'ctl-feed': state('feed'),
          'ctl-tidal': state('tidal'), 'ctl-gw': state('gw'), 'ctl-visc': state('visc'), 'ctl-pcount': state('pcount'),
          // What these do to the picture is judged above; here their value goes there and back.
          'ctl-detail': state('detail'), 'ctl-density': state('density'), 'ctl-temp': state('temp'),
          'ctl-doppler': state('doppler'), 'ctl-bloom': state('bloom'), 'ctl-nebula': state('nebula'),
          'ctl-stars': state('stars'), 'ctl-fov': state('fov'),
          'ctl-mass': async () => there('mass', () => text('#val-mass')),
          // Under a software renderer the frames are slow, so automatic resolution goes below the chosen one.
          'ctl-drs': async () => {
            const full = '50%';
            await set('drs', true);
            await set('detail', '1.5');
            await until('automatic resolution does not act', () => parseInt(document.querySelector('#tel-drs').textContent, 10) < 150);
            await set('drs', false);
            await until('automatic resolution has no way back', () => document.querySelector('#tel-drs').textContent === '150%');
            await set('detail', '0.5');
            await until('detail does not come back', `document.querySelector('#tel-drs').textContent === '${full}'`);
          },
          'ctl-camspeed': async () => {
            const old = await page.locator('#ctl-camspeed').inputValue();
            const slow = await fly(2);
            const fast = await fly(40);
            assert(fast > slow * 3 + 1, `camera speed has no effect: ${slow} and ${fast}`);
            await set('camspeed', old);
          },
          'cam=orbit': async () => {
            await camera('static');
            assert(!await turns(), 'the still camera turns');
            await camera('orbit');
            assert(await turns(), 'the orbit camera does not turn');
          },
          'cam=static': async () => {
            await camera('static');
            assert(!await turns(), 'the still camera turns');
            await camera('orbit');
            assert(await turns(), 'no way back from the still camera');
          },
          'cam=free': async () => {
            assert(await fly(40) > 1, 'the free camera does not fly');
            assert(await turns(), 'no way back from free flight');
          },
          'cam=cinematic': async () => {
            await click('#btn-pause'); // the autopilot flies with the scene's time
            await camera('cinematic');
            const from = await distance();
            await until('the autopilot does not fly', `Math.abs(parseFloat(document.querySelector('#tel-distance').textContent) - ${from}) > 0.4`);
            await camera('orbit');
            await click('#btn-pause');
            assert(await turns(), 'no way back from the autopilot');
          },
          // From a far point of free flight each of the two brings the view back to its centre.
          'btn-focus-hole': async () => {
            await fly(40);
            const far = await distance();
            await open('camera');
            await click('#btn-focus-hole');
            await until('"to the hole" does not move the camera', `Math.abs(parseFloat(document.querySelector('#tel-distance').textContent) - ${far}) > 3`);
          },
          'btn-cam-bary': async () => {
            await camera('free');
            await held('KeyD');
            const away = await picture();
            await open('camera');
            await click('#btn-cam-bary');
          await shut();
            await differs('"to the centre of mass" does nothing after free flight', away);
            await camera('orbit');
          },
          'btn-insp-close': async () => {
            await shut();
            await open('scenes');
            await click('#btn-reset');
            await page.waitForTimeout(6000); // the fly-in ends with the hole in the middle
            const size = page.viewportSize();
            await page.mouse.click(size.width / 2, size.height / 2);
            await page.locator('#body-inspector').waitFor();
            await click('#btn-insp-close');
            assert(!await shown('#body-inspector'), 'the body card does not close');
          },
          // A restart and the defaults are one-way by what they are: their effect is checked.
          'btn-reset': async () => {
            const before = await text('#val-mass');
            await set('mass');
            assert.notEqual(await text('#val-mass'), before);
            await open('scenes');
            await click('#btn-reset');
            await until('a restart does not give the scene its mass back', `document.querySelector('#val-mass').textContent === '${before}'`);
          },
          'btn-defaults': async () => {
            await open('settings', 'basic');
            await click('#btn-defaults');
            const defaults = await saved();
            await set('temp');
            assert.notEqual(await saved(), defaults);
            await open('settings', 'basic');
            await click('#btn-defaults');
            assert.equal(await saved(), defaults, 'the defaults do not come back');
            await set('pcount', '2000');
            await set('detail', '0.5');
            await set('drs', false);
          },
          // Saved sets: delete is the way back of saving, loading the way back of every setting.
          'btn-preset-save': async () => {
            await open('settings', 'advanced');
            await page.evaluate(() => localStorage.clear());
            await click('#btn-preset-save');
            const name = await page.locator('#preset-select').inputValue();
            assert(name && (await page.evaluate((key) => localStorage.getItem(key), 'einhole_user_presets_v1')).includes(name), 'nothing is saved');
            await page.evaluate(() => localStorage.clear());
          },
          'preset-select': async () => {
            const name = await firstPreset();
            await page.locator('#preset-select').selectOption('');
            assert(await page.locator('#btn-preset-load').isDisabled(), 'with no set chosen, load is on');
            await page.locator('#preset-select').selectOption(name);
            assert(!await page.locator('#btn-preset-load').isDisabled(), 'a chosen set cannot be loaded');
            await page.evaluate(() => localStorage.clear());
          },
          'btn-preset-delete': async () => {
            const name = await firstPreset();
            const kept = await page.evaluate((key) => localStorage.getItem(key), KEY);
            await click('#btn-preset-delete');
            assert.equal(await page.evaluate((key) => localStorage.getItem(key), KEY), '{}', 'the set is not deleted');
            assert.equal(await text('#btn-preset-delete'), 'Повернути', 'no way back from delete');
            await click('#btn-preset-delete');
            assert.equal(await page.evaluate((key) => localStorage.getItem(key), KEY), kept, 'the set does not come back');
            assert.equal(await page.locator('#preset-select').inputValue(), name, 'the set is not chosen again');
            await page.evaluate(() => localStorage.clear());
          },
          'btn-preset-load': async () => restored('temp', async () => {
            await open('settings', 'advanced');
            await click('#btn-preset-load');
          }),
          'btn-preset-export': async () => {
            await open('settings', 'advanced');
            const [file] = await Promise.all([page.waitForEvent('download'), click('#btn-preset-export')]);
            assert.match(file.suggestedFilename(), /^einhole-preset-.*\.json$/);
          },
          'ctl-preset-import': async () => {
            await open('settings', 'advanced');
            const [file] = await Promise.all([page.waitForEvent('download'), click('#btn-preset-export')]);
            const exported = await readFile(await file.path());
            await restored('temp', () => page.locator('#ctl-preset-import')
              .setInputFiles({ name: 'set.json', mimeType: 'application/json', buffer: exported }));
          },
          ...Object.fromEntries(['black_hole', 'star', 'planet']
            .map((kind) => [`create=${kind}`, tool(`[data-create="${kind}"]`, BODY_NAMES[kind], '[data-open="create"]')])),
          'tool=impulse': tool('[data-tool="impulse"]', 'Імпульс для газу', '[data-open="create"]'),
          'btn-cancel-placement': tool('[data-create="star"]', BODY_NAMES.star, '#btn-cancel-placement'),
          summary: async () => {
            await shut();
            await open('create');
            const isOpen = () => page.evaluate(() => document.querySelector('.tool-details').open);
            await page.evaluate(() => { document.querySelector('.tool-details').open = false; });
            await click('summary');
            assert(await isOpen(), 'the impulse tools do not unfold');
            await click('summary');
            assert(!await isOpen(), 'the impulse tools do not fold back');
          },
          // What each kind of impulse does to the gas: src/render/gas/gasImpulse.law.test.ts.
          'ctl-tool-sub': async () => {
            await shut();
            await open('create');
            await page.evaluate(() => { document.querySelector('.tool-details').open = true; });
            for (const mode of ['repel', 'swirl']) {
              await open('create');
              await page.evaluate(() => { document.querySelector('.tool-details').open = true; });
              await page.locator('#ctl-tool-sub').selectOption(mode);
              await click('[data-tool="impulse"]');
              assert.equal(await attr('#placement-banner', 'data-impulse'), mode, 'the chosen impulse does not reach the tool');
              await click('#btn-cancel-placement');
            }
            await shut();
          },
        };
        const present = await page.locator('#hud-root :is(button, input, select, summary)').evaluateAll((all) => all.map((el) => {
          if (el.id) return el.id;
          if (el.matches('summary')) return 'summary';
          if ('closeSheet' in el.dataset) return `close=${el.closest('[data-sheet]').dataset.sheet}`;
          const [name, value] = ['open', 'scene', 'cam', 'track', 'create', 'tool', 'panelMode']
            .map((key) => [key, el.dataset[key]]).find(([, value]) => value !== undefined) ?? ['?', el.outerHTML.slice(0, 80)];
          return `${name === 'panelMode' ? 'panel-mode' : name}=${value}`;
        }));
        assert.deepEqual(present.filter((key) => !CONTROLS[key]), [], 'A control has no check of its effect and way back');
        assert.deepEqual(Object.keys(CONTROLS).filter((key) => !present.includes(key)), [], 'A listed control is gone from the interface');
        const failed = [];
        for (const [name, check] of Object.entries(CONTROLS).filter((_, i) => i % parts === part - 1)) {
          await shut();
          await check().catch((error) => failed.push(`${name}: ${error.message.split('\n')[0]}`));
        }
        assert.deepEqual(failed, [], 'Controls without an effect or a way back');
      }

      console.log(`${name}: passed`);
      await page.close();
      continue;
    }

    // Every visible control is fully on screen and nothing covers it.
    assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('button, input')]
      .filter((el) => el.checkVisibility({ opacityProperty: true, visibilityProperty: true }))
      .filter((el) => {
        const { left, right, top, bottom, width, height } = el.getBoundingClientRect();
        if (left < 0 || top < 0 || right > innerWidth || bottom > innerHeight) return true;
        const hit = document.elementFromPoint(left + width / 2, top + height / 2);
        return !el.contains(hit) && !hit?.closest('label')?.contains(el);
      })
      .map((el) => el.id || el.outerHTML.slice(0, 80))), [], `${name}: a control is off screen or covered`);
    await page.screenshot({ path: `shots/${name}.png`, timeout: 90_000 });

    // Over the scene there are controls only: not one caption, label or number.
    // The one exception: the time bar says so when the scene cannot keep up with the chosen speed.
    assert.deepEqual(await page.evaluate(() => {
      const seen = [];
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const text = walker.currentNode.textContent.trim();
        const box = walker.currentNode.parentElement;
        const lag = box.id === 'val-timescale' && /^[\d.]+× із [\d.]+×$/.test(text);
        // The owner's label: the name, and nothing else.
        const brand = box.closest('.brand-mark') && text === 'EinHole';
        if (text && !lag && !brand && box.checkVisibility({ opacityProperty: true, visibilityProperty: true })) seen.push(text);
      }
      return seen;
    }), [], 'Text is visible over the scene');

    await page.locator('#btn-pause svg rect').first().waitFor({ state: 'visible' });
    await page.keyboard.press('Space');
    await page.locator('#btn-pause svg polygon').waitFor({ state: 'visible' });
    await page.keyboard.press('Space');
    await page.locator('#btn-pause svg rect').first().waitFor({ state: 'visible' });

    // Only the sound control starts and stops the music: the scene's pause, by key and by tap, leaves it.
    const music = (on) => page.waitForFunction((want) => window.musicPlaying() === want, on);
    const pauseLeavesMusic = async (want) => {
      await page.evaluate(() => document.activeElement.blur()); // Space on a focused button presses it
      const button = page.locator('#btn-pause');
      for (const act of [() => page.keyboard.press('Space'), () => (name === 'phone' ? button.tap() : button.click())]) {
        for (const icon of ['polygon', 'rect']) {
          await act();
          await page.locator(`#btn-pause svg ${icon}`).first().waitFor({ state: 'visible' });
          assert.equal(await page.evaluate(() => window.musicPlaying()), want, `${name}: the scene pause changed the music`);
        }
        await page.evaluate(() => document.activeElement.blur());
      }
    };
    // The pause is no gesture for the music: neither its key nor its button starts it.
    await (name === 'phone' ? page.locator('#btn-pause').tap() : page.locator('#btn-pause').click());
    await page.locator('#btn-pause').click();
    assert.equal(await page.evaluate(() => window.musicPlaying()), false, `${name}: the scene pause started the music`);
    await page.evaluate(() => document.activeElement.blur());
    await page.keyboard.press('Shift'); // any other first gesture starts it
    await music(true);
    await pauseLeavesMusic(true);
    await page.locator('#btn-music').click();
    await music(false);
    await pauseLeavesMusic(false); // off stays off
    await page.locator('#btn-music').click();
    await music(true);

    // Controls are checked on the local build. A deployed URL serves the same HTML,
    // and repeating them there pushes the deploy job past its time limit.
    if (server) {
      const phone = name === 'phone';
      const press = (selector) => (phone ? page.locator(selector).tap() : page.locator(selector).click());
      // Finishes the slide and waits for its frame: a touch is aimed at the last painted frame, and a slow
      // runner paints late.
      const still = (selector) => page.locator(selector).evaluate((el) => {
        el.getAnimations({ subtree: true }).forEach((a) => a.finish());
        return new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      });
      // One start control for the scene, in the time bar; no frame stepping; only sound at the top.
      assert.equal(await page.locator('.hud-timebar #btn-pause').count(), 1, 'The start control is not in the time bar');
      assert.equal(await page.locator('#btn-step').count(), 0, 'The step item is back');
      assert.equal(await page.getByText('крок').count(), 0, 'A step item is back');
      const ids = (selector) => page.locator(selector).evaluateAll((all) => all.map((b) => b.dataset.open || b.id));
      assert.deepEqual(await ids('.hud-topbar button'), ['btn-music', 'tracks']);
      assert.deepEqual(await ids('.hud-bottom-dock button:visible'), ['scenes', 'camera', 'create', 'settings', 'telemetry', 'btn-hide-hud']);
      // The name stands at the top left.
      const brand = page.locator('#hud-root .brand-mark');
      assert.equal((await brand.textContent()).trim(), 'EinHole');
      const mark = await brand.boundingBox();
      assert(mark.x < 40 && mark.y < 40, `${name}: the name is not at the top left (${JSON.stringify(mark)})`);
      // One control, one place: the same point of the screen takes the way in and the way back.
      const painted = () => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
      const point = async (selector) => {
        const { x, y, width, height } = await page.locator(selector).boundingBox();
        return [x + width / 2, y + height / 2];
      };
      const poke = async (at) => {
        await painted();
        await (phone ? page.touchscreen.tap(...at) : page.mouse.click(...at));
      };
      const twice = async (selector, state) => {
        const at = await point(selector);
        const before = await state();
        await poke(at);
        assert.notEqual(await state(), before, `${name}: ${selector} did not act`);
        await poke(at);
        assert.equal(await state(), before, `${name}: the same point does not undo ${selector}`);
      };
      const shows = (selector) => () => page.locator(selector).evaluate((el) => !el.hidden);

      const eye = page.locator('#btn-hide-hud');
      const place = await eye.boundingBox();
      const spot = await point('#btn-hide-hud');
      await poke(spot);
      assert.deepEqual(await page.locator('#hud-root button:visible').evaluateAll((all) => all.map((b) => b.id)), ['btn-hide-hud']);
      assert.deepEqual(await eye.boundingBox(), place, `${name}: the button moved`);
      assert.equal(await page.locator('#hud-root > *').evaluateAll((all) => all.filter((el) => el.checkVisibility()).length), 1,
        `${name}: something besides the dock stays on screen`);
      assert.equal(await eye.getAttribute('aria-label'), 'Показати інтерфейс');
      assert(await eye.evaluate((el) => Number(getComputedStyle(el).opacity)) >= 0.7, `${name}: the button that shows the interface is faint`);
      if (phone) assert(await eye.evaluate((el) => Number(getComputedStyle(el).opacity)) < 1, `${name}: the tap leaves the button lit`);
      await poke(spot);
      assert.equal(await eye.getAttribute('aria-label'), 'Приховати інтерфейс');
      await brand.waitFor();
      if (!phone) assert.equal(await page.evaluate(() => document.activeElement.id), 'btn-pause', `${name}: after a click Space does not pause`);
      // The keyboard stays on the button, so Enter goes there and back.
      await eye.focus();
      await page.keyboard.press('Enter');
      await page.keyboard.press('Enter');
      assert.equal(await page.evaluate(() => document.activeElement.id), 'btn-hide-hud', `${name}: Enter moves the focus away`);

      for (const sheet of ['scenes', 'camera', 'create', 'settings', 'telemetry', 'tracks']) {
        await twice(`#hud-root [data-open="${sheet}"]`, shows(`[data-sheet="${sheet}"]`));
      }
      await twice('#btn-pause', () => page.locator('#btn-pause').innerHTML());
      await twice('#btn-music', () => page.evaluate(() => window.musicPlaying()));
      // A tool starts from the create button, and the same button cancels it.
      const create = await point('#hud-root [data-open="create"]');
      for (const start of ['[data-create="star"]', '[data-tool="impulse"]']) {
        await poke(create);
        if (start.includes('impulse')) await page.locator('.tool-details summary').click();
        await page.locator(start).click();
        await page.locator('#placement-banner').waitFor();
        assert.equal(await page.locator('[data-open="create"]').getAttribute('aria-label'), 'Скасувати');
        await poke(create);
        assert(await page.locator('#placement-banner').isHidden(), `${name}: ${start} is not cancelled where it started`);
        assert(await page.locator('#sheet-create').isHidden(), `${name}: cancel opened the panel again`);
      }
      // The later checks read the create panel from its top, with the extra tools folded.
      await page.evaluate(() => {
        const toggle = document.querySelector('[data-open="create"]');
        toggle.click(); // a hidden panel keeps its scroll position
        document.querySelector('.tool-details').open = false;
        document.querySelector('#sheet-create .sheet-body, #sheet-create .panel-body').scrollTop = 0;
        toggle.click();
      });
      // The audio block stands alone, and the light is its own.
      assert.deepEqual(await page.locator('.hud-audio button').evaluateAll((all) => all.map((b) => b.id || b.dataset.open)),
        ['btn-music', 'tracks']);
      assert.equal(await page.locator('.hud-audio #sound-glow').count(), 1, 'The light is not behind the audio block');

      // A still camera: pause, end the fly-in with one wheel step, wait until it settles.
      const distance = async () => parseFloat(await page.locator('#tel-distance').textContent());
      await page.locator('#btn-pause').click();
      await page.locator('#viewport').dispatchEvent('wheel', { deltaY: 1, bubbles: true, cancelable: true });
      await page.waitForFunction(() => {
        const now = parseFloat(document.querySelector('#tel-distance').textContent);
        const still = Math.abs(now - window.lastDistance) < 0.2;
        window.lastDistance = now;
        return still;
      }, null, { polling: 2000, timeout: 90_000 });
      await page.locator('#btn-pause').click();

      // The speaker: volume only. Its slider slides out by mouse, finger or keyboard.
      const box = page.locator('#sound-box');
      const volume = async () => Number(await page.locator('#ctl-volume').inputValue());
      await press('#btn-music');
      await page.mouse.move(100, 300);
      await page.locator('#viewport').dispatchEvent('pointerdown');
      await box.waitFor({ state: 'hidden' });
      await music(false);
      const at = async (selector, share) => {
        const bar = await page.locator(selector).boundingBox();
        return { x: bar.x + bar.width * share, y: bar.y + bar.height / 2 };
      };
      const cdp = phone ? await page.context().newCDPSession(page) : null;
      const line = async (selector, from, to) => {
        const [a, b] = [await at(selector, from), await at(selector, to)];
        return Array.from({ length: 9 }, (_, i) => ({ x: a.x + (b.x - a.x) * i / 8, y: a.y }));
      };
      const drag = async (points) => {
        if (phone) {
          const touch = (type, touchPoints) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints });
          await touch('touchStart', [points[0]]);
          for (const point of points.slice(1)) await touch('touchMove', [point]);
          await touch('touchEnd', []);
        } else {
          await page.mouse.move(points[0].x, points[0].y);
          await page.mouse.down();
          for (const point of points.slice(1)) await page.mouse.move(point.x, point.y);
          await page.mouse.up();
        }
      };
      // Measured while hidden: after a tap the volume stays only a few seconds, and software rendering is slow.
      const sweep = await line('#ctl-volume', 0.25, 0.85);
      // The tap must open the volume. It is then held open for the drag: on a slow runner the few seconds
      // of a touch pass before the first touch event arrives.
      await page.evaluate(() => {
        const sound = document.querySelector('.sound');
        window.volumeHeld = new MutationObserver(() => {
          if (sound.classList.contains('open')) window.volumeOpened = true;
          else if (window.volumeOpened) sound.classList.add('open');
        });
        window.volumeHeld.observe(sound, { attributeFilter: ['class'] });
      });
      if (phone) await press('#btn-music');
      else { await page.locator('#btn-music').hover(); await box.waitFor({ state: 'visible' }); await press('#btn-music'); }
      await page.waitForFunction(() => window.volumeOpened);
      await box.waitFor({ state: 'visible' });
      await still('.sound');
      await drag(sweep);
      await page.evaluate(() => window.volumeHeld.disconnect());
      await music(true);
      assert.equal(await page.locator('.sound input').count(), 1, 'The speaker holds more than the volume');
      // A mouse that stays on the slider after the drag keeps it open.
      if (!phone) { await page.waitForTimeout(1500); assert(await page.locator('.sound.open').count(), 'The volume closed under the pointer'); }
      const dragged = await volume();
      assert(dragged > 0.7, `${name}: drag left the volume at ${dragged}`);
      // Wheel notches and small trackpad steps change the volume, not the camera.
      await page.evaluate(() => {
        window.leakedWheels = 0;
        window.addEventListener('wheel', () => { window.leakedWheels++; });
      });
      const before = await distance();
      await page.locator('#ctl-volume').dispatchEvent('wheel', { deltaY: 200, bubbles: true, cancelable: true });
      for (let i = 0; i < 25; i++) await page.locator('#ctl-volume').dispatchEvent('wheel', { deltaY: 4, bubbles: true, cancelable: true });
      assert(Math.abs(await volume() - (dragged - 0.3)) < 0.02, `${name}: wheel gave ${await volume()}`);
      await page.waitForTimeout(1500);
      assert.equal(await page.evaluate(() => window.leakedWheels), 0, `${name}: a wheel over the volume reached the page`);
      assert(Math.abs(await distance() - before) < 2, `${name}: scrolling over the volume moved the camera`);
      await page.locator('#ctl-volume').focus();
      const keyed = await volume();
      await page.keyboard.press('ArrowLeft');
      assert(await volume() < keyed, `${name}: the keyboard did not change the volume`);
      await page.keyboard.press('Escape');
      await box.waitFor({ state: 'hidden' });

      // The glow shows while the track plays and fades out when it stops.
      await page.waitForFunction(() => getComputedStyle(document.querySelector('#sound-glow')).opacity === '1');
      await press('#btn-music');
      await music(false);
      // A fade, not a switch: judged by the style, because a slow runner reads it late.
      await page.locator('#sound-glow:not(.on)').waitFor({ state: 'attached' });
      assert(await page.locator('#sound-glow').evaluate((el) => parseFloat(getComputedStyle(el).transitionDuration) >= 1),
        `${name}: the glow does not fade out`);
      await page.waitForFunction(() => getComputedStyle(document.querySelector('#sound-glow')).opacity === '0');

      // The tracks: the list and the seek bar, no volume. A choice plays.
      await page.locator('#viewport').dispatchEvent('pointerdown');
      await press('[data-open="tracks"]');
      await still('#sheet-tracks');
      assert.equal(await page.locator('#sheet-tracks input').count(), 1, 'The track panel holds more than the seek bar');
      await page.locator('[data-track="2"]').click();
      await music(true);
      assert(await page.evaluate(() => window.musicSource().includes('401a9265')), `${name}: the track did not change`);
      await page.waitForFunction(() => document.querySelector('#seek-total').textContent === '3:20');
      const time = () => page.evaluate(() => window.musicTime());
      const tap = await at('#ctl-seek', 0.75);
      if (phone) await page.touchscreen.tap(tap.x, tap.y);
      else await page.mouse.click(tap.x, tap.y);
      assert(Math.abs(await time() - 150) < 12, `${name}: a press on the seek bar gave ${await time()} s`);
      assert.match(await page.locator('#seek-now').textContent(), /^2:[234]\d$/);
      await drag(await line('#ctl-seek', 0.75, 0.25));
      assert(Math.abs(await time() - 50) < 12, `${name}: a drag on the seek bar gave ${await time()} s`);
      await page.locator('#ctl-seek').focus();
      const sought = await time();
      await page.keyboard.press('ArrowRight');
      assert(await time() > sought, `${name}: the keyboard did not seek`);
      await page.locator('#sheet-tracks [data-close-sheet]').click();

      // An open panel lets the scene through: a bright orange backdrop keeps its light and its colour. The
      // text stays readable on it by its own dark outline.
      await page.locator('#hud-root [data-open="settings"]').first().click();
      await still('[data-sheet="settings"]');
      const edge = await page.locator('[data-sheet="settings"]').boundingBox();
      await page.evaluate(() => {
        const flat = document.createElement('div');
        flat.id = 'backdrop';
        flat.style.cssText = 'position:fixed;inset:0;background:rgb(255,180,100)';
        document.querySelector('#hud-root').before(flat);
      });
      // The whole page: a clipped screenshot leaves the backdrop filter out.
      const shot = await page.screenshot({ scale: 'css', timeout: 120_000 });
      const [red, green, blue] = await page.evaluate(async ([data, x, y]) => {
        const image = new Image();
        image.src = `data:image/png;base64,${data}`;
        await image.decode();
        const context = new OffscreenCanvas(image.width, image.height).getContext('2d');
        context.drawImage(image, 0, 0);
        return Array.from(context.getImageData(x, y, 1, 1).data);
      }, [shot.toString('base64'), Math.round(edge.x + 4), Math.round(edge.y + edge.height / 2)]);
      assert(red > 160 && red < 200 && green / red > 0.6 && green / red < 0.75 && blue / red < 0.45,
        `${name}: orange (255,180,100) shows as (${red},${green},${blue}) through the panel`);
      const outline = await page.locator('[data-sheet="settings"] .sheet-body, [data-sheet="settings"] .panel-body').first()
        .evaluate((el) => [getComputedStyle(el).webkitTextStrokeWidth, getComputedStyle(el).paintOrder]);
      assert(parseFloat(outline[0]) >= 3 && outline[1].startsWith('stroke'), `${name}: the text has no outline (${outline})`);
      await page.evaluate(() => document.querySelector('#backdrop').remove());
      await page.locator('[data-sheet="settings"] [data-close-sheet]').click();

      // No open panel hides the black hole, and the open volume covers no close button.
      const size = page.viewportSize();
      // The time-speed slider stays above the dock and reacts, whatever is open.
      const speedWorks = async (open) => {
        const slider = page.locator('#ctl-timescale');
        const was = await slider.inputValue();
        // The centre, measured at the click: the rate label beside the slider changes its width.
        await slider.click({ timeout: 15000 });
        assert.notEqual(await slider.inputValue(), was, `${name}: the speed slider is dead with ${open} open`);
        await slider.fill(was);
      };
      for (const view of phone ? [size, { width: 360, height: 640 }] : [size]) {
        await page.setViewportSize(view);
        const sound = await page.locator('.hud-audio').boundingBox();
        const brandRight = await brand.evaluate((el) => el.getBoundingClientRect().right);
        for (const sheet of ['scenes', 'camera', 'create', 'settings', 'tracks', 'telemetry']) {
          await page.locator(`#hud-root [data-open="${sheet}"]`).first().click();
          const panel = page.locator(`[data-sheet="${sheet}"]`);
          await still(`[data-sheet="${sheet}"]`);
          const r = await panel.evaluate((el) => el.getBoundingClientRect().toJSON());
          const x = view.width / 2, y = view.height / 2, hole = 36;
          assert(r.right < x - hole || r.left > x + hole || r.bottom < y - hole || r.top > y + hole,
            `${name} ${view.width}x${view.height}: ${sheet} hides the black hole (${JSON.stringify(r)})`);
          assert(r.left >= 0 && r.right <= view.width && r.top >= 0 && r.bottom <= view.height, `${name}: ${sheet} is cut`);
          assert(r.top >= sound.y + sound.height || r.left >= sound.x + sound.width || r.right <= sound.x,
            `${name}: ${sheet} covers the sound`);
          await page.locator('#btn-music').focus();
          await page.keyboard.press('Shift+Tab');
          await page.keyboard.press('Tab');
          await box.waitFor({ state: 'visible' });
          await still('.sound');
          assert.deepEqual(await panel.locator('button:visible').evaluateAll((all) => all.filter((b) => b.scrollHeight > b.clientHeight + 1).map((b) => b.textContent.trim())),
            [], `${name}: text spills out of a button in ${sheet}`);
          // What does not fit is announced, and the arrow goes away at the end.
          const clipped = await panel.evaluate((el) => {
            const body = el.querySelector('.sheet-body, .panel-body, .telemetry-grid');
            return body ? body.scrollHeight - body.clientHeight > 2 : false;
          });
          await page.locator(`[data-sheet="${sheet}"]${clipped ? '.more' : ':not(.more)'}`).waitFor();
          if (clipped) {
            await panel.evaluate((el) => { el.querySelector('.sheet-body, .panel-body, .telemetry-grid').scrollTop = 1e4; });
            await page.locator(`[data-sheet="${sheet}"]:not(.more)`).waitFor();
          }
          await panel.locator('[data-close-sheet]').click({ trial: true });
          await speedWorks(sheet);
          const volumeLeft = await box.evaluate((el) => el.getBoundingClientRect().left);
          assert(volumeLeft >= brandRight, `${name}: the volume starts at ${volumeLeft}px, over the name`);
          const slider = await page.locator('#ctl-volume').evaluate((el) => el.getBoundingClientRect().width);
          assert(slider >= 60, `${name} ${view.width}px: the volume slider is only ${slider}px long`);
          await panel.locator('[data-close-sheet]').click();
        }
      }
      // The card of a body, opened by a press on the hole, leaves the hole in view too.
      if (phone) await page.setViewportSize({ width: 360, height: 640 });
      const centre = page.viewportSize();
      const home = await page.locator('#btn-hide-hud').boundingBox();
      if (phone) await page.touchscreen.tap(centre.width / 2, centre.height / 2);
      else await page.mouse.click(centre.width / 2, centre.height / 2);
      await page.locator('#body-inspector').waitFor();
      await still('#body-inspector');
      // A body card keeps the button, and hidden with the card open it returns from the same point.
      const button = [home.x + home.width / 2, home.y + home.height / 2];
      for (const shown of [false, true]) {
        assert.deepEqual(await page.locator('#btn-hide-hud').boundingBox(), home, `${name}: the body card moves the button`);
        if (phone) await page.touchscreen.tap(...button);
        else await page.mouse.click(...button);
        assert.equal(await page.locator('#body-inspector').isVisible(), shown, `${name}: the card does not follow the interface`);
      }
      await speedWorks('a body card');
      const card = await page.locator('#body-inspector').evaluate((el) => el.getBoundingClientRect().toJSON());
      assert(card.right < centre.width / 2 - 36 || card.top > centre.height / 2 + 36, `${name}: the body card hides the black hole (${JSON.stringify(card)})`);
      await page.locator('#btn-insp-close').click();
      await page.setViewportSize(size);
      // A phone on its side: the hint of a body being placed leaves the black hole in view.
      if (phone) {
        for (const side of [{ width: 844, height: 390 }, { width: 568, height: 320 }]) {
          await page.setViewportSize(side);
          await page.locator('[data-open="create"]').click();
          await page.locator('[data-create="star"]').click();
          await still('#placement-banner');
          const hint = await page.locator('#placement-banner').evaluate((el) => el.getBoundingClientRect().toJSON());
          const x = side.width / 2, y = side.height / 2, hole = 36;
          assert(hint.right < x - hole || hint.left > x + hole || hint.bottom < y - hole || hint.top > y + hole,
            `phone ${side.width}x${side.height}: the placement hint hides the black hole (${JSON.stringify(hint)})`);
          await page.locator('#btn-cancel-placement').click();
        }
        await page.setViewportSize(size);
      }
      // Buttons are large enough for a finger.
      if (phone) assert.deepEqual(await page.locator('.hud-actions button, .hud-timebar button, .dock-button')
        .evaluateAll((all) => all.map((b) => b.getBoundingClientRect()).filter((r) => r.width < 44 || r.height < 44).length), 0);
    }

    // A new star keeps the hole in view: both are on screen some seconds later.
    await page.locator('[data-open="create"]').click();
    await page.locator('[data-create="star"]').click();
    const view = page.viewportSize();
    // Far to the side: a camera that followed the star would push the hole off screen.
    await page.mouse.move(view.width * 0.04, view.height * 0.6);
    await page.mouse.down();
    await page.mouse.move(view.width * 0.04, view.height * 0.52, { steps: 5 });
    await page.mouse.up();
    await page.waitForTimeout(6000);
    assert.equal(await page.evaluate(() => document.querySelector('canvas[data-framed]')?.dataset.framed), 'true',
      'The new star and the hole are not both on screen');

    // A new body does not cover the scene with its numbers.
    await page.locator('[data-open="create"]').click();
    await page.locator('[data-create="black_hole"]').click();
    const speed = await page.locator('#ctl-timescale').inputValue();
    await page.mouse.move(300, 250);
    await page.mouse.down();
    await page.mouse.move(300, 235, { steps: 5 });
    await page.mouse.up();
    // The spawn happened, and it left the speed of time to the user.
    await page.locator('#placement-banner').waitFor({ state: 'hidden' });
    assert.equal(await page.locator('#ctl-timescale').inputValue(), speed, 'A thrown body changed the time speed');
    assert(await page.locator('#body-inspector').isHidden(), 'Creating a body opened its panel');
    await page.close();
    if (server && name === 'desktop') {
      const other = await browser.newPage(options);
      await other.addInitScript(stubMedia);
      // Always the same chance: only the memory of the last load can change the next one.
      await other.addInitScript(() => { Math.random = () => 0; });
      other.on('pageerror', (error) => errors.push(error.message));
      other.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
      // Every load shows another scene and starts another song than the load before.
      let last = {};
      for (let load = 0; load < 6; load++) {
        await other.goto(url);
        await other.getByRole('button', { name: 'Сцени', exact: true }).waitFor();
        await other.keyboard.press('Shift'); // a first gesture starts the music
        await other.waitForFunction(() => window.musicSource() !== '');
        const now = {
          scene: await other.locator('[data-scene][aria-pressed="true"]').getAttribute('data-scene'),
          song: await other.evaluate(() => window.musicSource()),
        };
        if (!load) assert(!now.song.includes('5fb00a40'), 'The songs are not shuffled');
        assert.notEqual(now.scene, last.scene, `load ${load}: the same scene again`);
        assert.notEqual(now.song, last.song, `load ${load}: the same song again`);
        last = now;
      }
      await other.close();
    }
    console.log(`${name}: passed`);
  }
} finally {
  await browser.close();
  await server?.close();
  if (errors.length) console.error(errors.join('\n'));
}

assert.deepEqual(errors, [], 'Demo reported startup or rendering errors');
console.log(`Demo smoke passed at ${url}`);
