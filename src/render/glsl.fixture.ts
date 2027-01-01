import { chromium } from 'playwright';

export type Uniforms = Record<string, { type: '1f' | '1i' | '2f' | '3f' | '4f' | 'mat3'; value: number[] }>;

/**
 * Run one of the engine's fragment shaders on a software GPU and read one output
 * back as floats, one row of pixels. No textures are bound, so every lookup is black.
 */
export async function renderRows(frag: string, jobs: { uniforms: Uniforms; width: number; output: number }[]) {
  const browser = await chromium.launch({
    executablePath: import.meta.env.CHROMIUM_PATH,
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
  try {
    const page = await browser.newPage();
    return await page.evaluate(({ frag, jobs }) => {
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
      for (const [name, unit] of [['uDiskGas', 0], ['uSky', 1], ['uNoise', 2]] as const) {
        gl.uniform1i(gl.getUniformLocation(program, name), unit);
      }
      // A white surface map, so a planet probe reflects what falls on it.
      gl.activeTexture(gl.TEXTURE3);
      gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([255, 255, 255, 255]));
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.activeTexture(gl.TEXTURE0);
      gl.uniform1i(gl.getUniformLocation(program, 'uMap'), 3);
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
    }, { frag, jobs });
  } finally {
    await browser.close();
  }
}
