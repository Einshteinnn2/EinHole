// Injected before the page scripts: counts what the app asks of WebGL2.
(() => {
  const gl = WebGL2RenderingContext.prototype;
  const stats = { draws: 0, pixels: 0, uploadBytes: 0, objects: new Map() };
  const bytesPerTexel = { [0x881a]: 8, [0x8814]: 16, [0x8058]: 4, [0x8c43]: 4, [0x1908]: 4, [0x1903]: 1, [0x8229]: 1, [0x1902]: 4, [0x81a6]: 4 };
  const bound = new Map();
  let unit = 0, renderbuffer = null;
  const viewport = [0, 0];
  const wrap = (name, after) => {
    const original = gl[name];
    gl[name] = function (...args) {
      const result = original.apply(this, args);
      after.call(this, args, result);
      return result;
    };
  };
  const track = (kind) => {
    wrap(`create${kind}`, (_, object) => stats.objects.set(object, { kind, bytes: 0, parts: new Map() }));
    wrap(`delete${kind}`, ([object]) => stats.objects.delete(object));
  };
  for (const kind of ['Buffer', 'Texture', 'Renderbuffer', 'Framebuffer', 'Program', 'VertexArray']) track(kind);
  const set = (object, part, bytes) => {
    const entry = stats.objects.get(object);
    if (!entry) return;
    entry.parts.set(part, bytes);
    entry.bytes = [...entry.parts.values()].reduce((a, b) => a + b, 0);
  };
  const size = (data, offset, length) => typeof data === 'number' ? data
    : length ? length * data.BYTES_PER_ELEMENT : data.byteLength - (offset ?? 0) * (data.BYTES_PER_ELEMENT ?? 1);
  const buffers = new Map();
  wrap('bindBuffer', ([target, buffer]) => buffers.set(target, buffer));
  wrap('bufferData', ([target, data, , offset, length]) => {
    const bytes = size(data, offset, length);
    set(buffers.get(target), 0, bytes);
    if (typeof data !== 'number') stats.uploadBytes += bytes;
  });
  wrap('bufferSubData', ([, , data, offset, length]) => { stats.uploadBytes += size(data, offset, length); });
  wrap('activeTexture', ([u]) => { unit = u; });
  wrap('bindTexture', ([target, texture]) => bound.set(`${unit}:${target}`, texture));
  const textureAt = (target) => bound.get(`${unit}:${target >= 0x8515 && target <= 0x851a ? 0x8513 : target}`);
  const image = (target, level, format, width, height) =>
    set(textureAt(target), `${target}:${level}`, width * height * (bytesPerTexel[format] ?? 4));
  wrap('texImage2D', (args) => {
    const [target, level, format] = args;
    const source = args.length < 9 ? args[5] : null;
    image(target, level, format, source ? source.width : args[3], source ? source.height : args[4]);
  });
  wrap('texStorage2D', ([target, levels, format, width, height]) => {
    let total = 0;
    for (let i = 0; i < levels; i++) total += Math.max(1, width >> i) * Math.max(1, height >> i);
    set(textureAt(target), 'storage', total * (bytesPerTexel[format] ?? 4) * (target === 0x8513 ? 6 : 1));
  });
  wrap('bindRenderbuffer', ([, object]) => { renderbuffer = object; });
  wrap('renderbufferStorage', ([, format, w, h]) => set(renderbuffer, 0, w * h * (bytesPerTexel[format] ?? 4)));
  wrap('viewport', ([, , w, h]) => { viewport[0] = w; viewport[1] = h; });
  for (const name of ['drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced']) {
    wrap(name, (args) => {
      stats.draws++;
      if (args[0] === 4) stats.pixels += viewport[0] * viewport[1]; // triangles: fullscreen passes and bodies
    });
  }
  window.gpuStats = () => {
    const live = {};
    let bytes = 0;
    for (const entry of stats.objects.values()) {
      live[entry.kind] = (live[entry.kind] ?? 0) + 1;
      bytes += entry.bytes;
    }
    return { draws: stats.draws, pixels: stats.pixels, uploadBytes: stats.uploadBytes, bytes, live };
  };
})();
