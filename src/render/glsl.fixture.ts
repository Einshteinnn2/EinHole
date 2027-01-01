import { chromium } from 'playwright';

import { SKY_ANISOTROPY } from './shaders/sky.glsl.ts';

export type Uniforms = Record<string, { type: '1f' | '1i' | '2f' | '3f' | '4f' | 'mat3'; value: number[] }>;

/**
 * Run one of the engine's fragment shaders on a software GPU and read one output
 * back as floats, one row of pixels. No textures are bound, so every lookup is black, unless
 * `checker` puts a black and white checker of that size on unit 1.
 */
export async function renderRows(frag: string, jobs: { uniforms: Uniforms; width: number; output: number }[],
  checker?: { width: number; height: number; stripes?: boolean }) {
  const browser = await chromium.launch({
    executablePath: import.meta.env.CHROMIUM_PATH,
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
  try {
    const page = await browser.newPage();
    return await page.evaluate(({ frag, jobs, checker, anisotropy }) => {
      const gl = document.createElement('canvas').getContext('webgl2')!;
      if (!gl.getExtension('EXT_color_buffer_float')) throw new Error('no float render targets');
      const program = gl.createProgram()!;
      const vert = '#version 300 es\nin vec2 p; out vec2 vUv; void main(){ vUv = p*0.5+0.5; gl_Position = vec4(p,0.,1.); }';
      for (const [type, source] of [[gl.VERTEX_SHADER, vert], [gl.FRAGMENT_SHADER, `#version 300 es\n${frag}`]] as const) {
        const shader = gl.createShader(type)!;
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader)!);
        gl.attachShader(program, shader);
      }
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program)!);
      gl.useProgram(program);
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
      const p = gl.getAttribLocation(program, 'p');
      gl.enableVertexAttribArray(p);
      gl.vertexAttribPointer(p, 2, gl.FLOAT, false, 0, 0);
      // Samplers of different types must not share a texture unit.
      for (const [name, unit] of [['uDiskGas', 0], ['uStars', 1], ['uMilkyWay', 1], ['uNoise', 2]] as const) {
        gl.uniform1i(gl.getUniformLocation(program, name), unit);
      }
      // A white surface map, so a planet probe reflects what falls on it.
      gl.activeTexture(gl.TEXTURE3);
      gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([255, 255, 255, 255]));
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      if (checker) {
        const { width: w, height: h, stripes } = checker;
        const texels = new Uint8Array(4 * w * h);
        for (let i = 0; i < w * h; i++) texels.fill(((stripes ? 0 : i % w) + Math.floor(i / w)) % 2 ? 255 : 0, 4 * i, 4 * i + 4);
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, texels);
        gl.generateMipmap(gl.TEXTURE_2D);
        // Filtered as the engine filters its sky maps.
        const filter = gl.getExtension('EXT_texture_filter_anisotropic');
        if (filter) gl.texParameterf(gl.TEXTURE_2D, filter.TEXTURE_MAX_ANISOTROPY_EXT,
          Math.min(anisotropy, gl.getParameter(filter.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
      }
      gl.activeTexture(gl.TEXTURE0);
      for (const name of ['uMap', 'uPlanetMap0', 'uPlanetMap1']) gl.uniform1i(gl.getUniformLocation(program, name), 3);
      return jobs.map(({ uniforms, width, output }) => {
        for (const [name, { type, value }] of Object.entries(uniforms)) {
          const at = gl.getUniformLocation(program, name);
          if (type === 'mat3') gl.uniformMatrix3fv(at, false, value);
          else if (type === '1i') gl.uniform1i(at, value[0]);
          else gl[`uniform${type}v`](at, value);
        }
        const buffers: number[] = [];
        gl.bindFramebuffer(gl.FRAMEBUFFER, gl.createFramebuffer());
        for (let i = 0; i <= output; i++) {
          gl.bindRenderbuffer(gl.RENDERBUFFER, gl.createRenderbuffer());
          gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA32F, width, 1);
          buffers.push(gl.COLOR_ATTACHMENT0 + i);
          gl.framebufferRenderbuffer(gl.FRAMEBUFFER, buffers[i], gl.RENDERBUFFER, gl.getParameter(gl.RENDERBUFFER_BINDING));
        }
        gl.drawBuffers(buffers);
        gl.viewport(0, 0, width, 1);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        gl.readBuffer(buffers[output]);
        const pixels = new Float32Array(width * 4);
        gl.readPixels(0, 0, width, 1, gl.RGBA, gl.FLOAT, pixels);
        const error = gl.getError();
        if (error) throw new Error(`GL error ${error}`);
        return Array.from(pixels);
      });
    }, { frag, jobs, checker, anisotropy: SKY_ANISOTROPY });
  } finally {
    await browser.close();
  }
}
