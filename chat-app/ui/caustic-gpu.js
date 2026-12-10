// Parallel forward projection of the existing caustic rays. The floating
// render target accumulates the same four bilinear contributions per ray
// as the CPU reference. The resolve pass retains its RGBA8 quantization.
const fullscreen = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

function program(gl, vs, fs) {
  const shaders = [];
  let p;
  try {
    for (const [type, source] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
      const s = gl.createShader(type);
      shaders.push(s);
      gl.shaderSource(s, source);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(s));
    }
    p = gl.createProgram();
    for (const s of shaders) gl.attachShader(p, s);
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(p));
    return p;
  } catch (error) {
    if (p) gl.deleteProgram(p);
    throw error;
  } finally {
    for (const s of shaders) gl.deleteShader(s);
  }
}

function texture(gl, filter = gl.NEAREST) {
  const t = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return t;
}

export function createGpuCausticPipeline(gl, floorFragment, cfg) {
  if (!gl.getExtension("EXT_color_buffer_float") || !gl.getExtension("EXT_float_blend")) return null;
  // Avoid running a large GPU pipeline through a software rasterizer.
  const debug = gl.getExtension("WEBGL_debug_renderer_info");
  if (debug && /swiftshader|llvmpipe|software|basic render/i.test(gl.getParameter(debug.UNMASKED_RENDERER_WEBGL))) return null;
  const waveCount = cfg.ripples.length;
  const rayVertex = `#version 300 es
precision highp float;
layout(location=0) in vec3 a_ray; // lattice x/y, incident flux
uniform sampler2D u_water; // h, centered dH/dx, centered dH/dy
uniform vec2 u_view;
uniform vec2 u_step;
uniform vec2 u_target;
uniform vec3 u_light;
uniform vec2 u_flat;
uniform float u_motion;
uniform vec4 u_waves[${waveCount}]; // kx, ky, amplitude, time-adjusted phase
flat out vec2 v_hit;
flat out float v_flux;
vec3 sampleWater(vec2 uv) {
  ivec2 size = textureSize(u_water, 0);
  vec2 p = clamp(uv, 0.0, 1.0) * vec2(size - 1);
  ivec2 a = ivec2(floor(p)), b = min(a + 1, size - 1);
  vec2 t = fract(p);
  return mix(mix(texelFetch(u_water, a, 0).rgb, texelFetch(u_water, ivec2(b.x,a.y), 0).rgb,t.x),
    mix(texelFetch(u_water, ivec2(a.x,b.y),0).rgb,texelFetch(u_water,b,0).rgb,t.x),t.y);
}
void main() {
  vec2 ray = (a_ray.xy + 0.5) * u_step;
  float cssScale = u_view.x / ${cfg.referenceWidth}.0;
  vec2 waterPoint = (ray - u_flat) * cssScale;
  vec3 water = sampleWater(vec2(waterPoint.x/u_view.x, 1.0-waterPoint.y/u_view.y));
  vec2 grid = vec2(textureSize(u_water, 0)-1);
  vec2 slope = water.yz * 17.0 * grid * vec2(1.0/${cfg.referenceWidth}.0,-cssScale/u_view.y);
  for(int i=0;i<${waveCount};i++) {
    vec4 w = u_waves[i];
    slope += -w.xy * w.z * u_motion * sin(dot(ray,w.xy)+w.w);
  }
  const float eta = ${cfg.eta};
  float normalZ = inversesqrt(1.0 + dot(slope,slope));
  float alignment = (u_light.z - dot(u_light.xy,slope)) * normalZ;
  float normalFactor = (-eta*alignment-sqrt(max(0.0,1.0-eta*eta*(1.0-alignment*alignment))))*normalZ;
  float travel = -(${cfg.poolDepth}.0+water.x*17.0)/(eta*u_light.z+normalFactor);
  v_hit = a_ray.xy + ${cfg.margin}.0 +
    (travel*(eta*u_light.xy-slope*normalFactor)-u_flat)/u_step;
  v_flux = a_ray.z;
  vec2 cell = floor(v_hit);
  if (any(lessThan(cell,vec2(0.0))) || any(greaterThanEqual(cell,u_target-1.0))) {
    gl_Position=vec4(2.0,2.0,0.0,1.0);
    gl_PointSize=1.0;
  } else {
    // A two-by-two point covers exactly the four CPU splat pixels.
    gl_Position=vec4((cell+1.0)/u_target*2.0-1.0,0.0,1.0);
    gl_PointSize=2.0;
  }
}`;
  const rayFragment = `#version 300 es
precision highp float;
flat in vec2 v_hit;
flat in float v_flux;
uniform int u_channel;
out vec4 color;
void main() {
  vec2 weights = max(vec2(0.0),1.0-abs(floor(gl_FragCoord.xy)-v_hit));
  float flux = v_flux * weights.x * weights.y;
  color = u_channel==0 ? vec4(flux,0.0,0.0,0.0) : vec4(0.0,flux,0.0,0.0);
}`;
  const resolveFragment = `#version 300 es
precision highp float;
uniform sampler2D u_hits;
uniform sampler2D u_diffuse;
out vec4 color;
void main(){
  ivec2 p=ivec2(gl_FragCoord.xy),q=p+ivec2(${cfg.margin});
  vec2 near = texelFetch(u_hits,q+ivec2(1,0),0).rg+texelFetch(u_hits,q-ivec2(1,0),0).rg
    +texelFetch(u_hits,q+ivec2(0,1),0).rg+texelFetch(u_hits,q-ivec2(0,1),0).rg;
  vec2 focus=texelFetch(u_hits,q,0).rg*0.84+near*0.04;
  vec2 encoded=focus/(1.0+focus);
  color=vec4(encoded.x,texelFetch(u_diffuse,p,0).gb,encoded.y);
}`;
  const floor300 = "#version 300 es\n" + floorFragment
    .replace("uniform vec4 u_res;", "out highp vec4 fragColor;\nuniform vec4 u_res;")
    .replaceAll("gl_FragColor", "fragColor").replaceAll("texture2D(", "texture(");
  const rays = program(gl, rayVertex, rayFragment);
  const resolve = program(gl, fullscreen, resolveFragment);
  const floor = program(gl, fullscreen, floor300);
  const uniforms = (p, names) => Object.fromEntries(names.map(n => [n, gl.getUniformLocation(p, "u_" + n)]));
  const pipe = {
    gpu: true, program: floor, texture: texture(gl, gl.LINEAR),
    res: gl.getUniformLocation(floor,"u_res"), meta: gl.getUniformLocation(floor,"u_meta"),
    viewportLimit: gl.getParameter(gl.MAX_VIEWPORT_DIMS), map:null,
    rays, resolve, rayUniform:uniforms(rays,["water","view","step","target","light","flat","motion","waves[0]","channel"]),
    resolveUniform:uniforms(resolve,["hits","diffuse"]),
    water: texture(gl), hits: texture(gl), diffuse: texture(gl),
    hitBuffer:gl.createFramebuffer(), resolveBuffer:gl.createFramebuffer(),
    rayBuffers:[], rayCounts:[], rayVao:gl.createVertexArray(), emptyVao:gl.createVertexArray(),
    grid:null, gridW:0, gridH:0, waveData:new Float32Array(waveCount*4),
    cfg, uploadedMap:null,
  };
  gl.useProgram(floor);
  gl.uniform1i(gl.getUniformLocation(floor,"u_floorLight"),0);
  return pipe;
}

function allocate(gl, target, internal, width, height, format, type, data=null) {
  gl.bindTexture(gl.TEXTURE_2D,target);
  gl.texImage2D(gl.TEXTURE_2D,0,internal,width,height,0,format,type,data);
}

function attachTarget(gl, framebuffer, target) {
  gl.bindFramebuffer(gl.FRAMEBUFFER,framebuffer);
  gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,target,0);
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE) throw Error("Caustic render target incomplete");
}

function uploadMap(gl,p,map) {
  const margin=p.cfg.margin;
  gl.activeTexture(gl.TEXTURE0);
  allocate(gl,p.hits,gl.RGBA32F,map.cols+2*margin,map.rows+2*margin,gl.RGBA,gl.FLOAT);
  attachTarget(gl,p.hitBuffer,p.hits);
  allocate(gl,p.diffuse,gl.RGBA8,map.cols,map.rows,gl.RGBA,gl.UNSIGNED_BYTE,map.pixels);
  allocate(gl,p.texture,gl.RGBA8,map.cols,map.rows,gl.RGBA,gl.UNSIGNED_BYTE);
  attachTarget(gl,p.resolveBuffer,p.texture);
  for (let i=0;i<map.lights.length;i++) {
    const light=map.lights[i], values=new Float32Array(light.incident.length*3);
    let n=0;
    for(let row=0;row<map.rayRows;row++) for(let col=0;col<map.rayCols;col++){
      const flux=light.incident[row*map.rayCols+col];
      if(flux===0)continue;
      values[n++]=col-p.cfg.rayMargin;
      values[n++]=row-p.cfg.rayMargin;
      values[n++]=flux;
    }
    const buffer=p.rayBuffers[i]??(p.rayBuffers[i]=gl.createBuffer());
    gl.bindBuffer(gl.ARRAY_BUFFER,buffer);
    gl.bufferData(gl.ARRAY_BUFFER,values.subarray(0,n),gl.STATIC_DRAW);
    p.rayCounts[i]=n/3;
  }
  p.uploadedMap=map;
}

export function projectGpuCaustic(gl,p,map,heightField,cols,rows,width,height,clock) {
  if(p.uploadedMap!==map)uploadMap(gl,p,map);
  if(p.gridW!==cols||p.gridH!==rows){
    p.grid=new Float32Array(cols*rows*3);
    p.gridW=cols;p.gridH=rows;
    gl.activeTexture(gl.TEXTURE0);
    allocate(gl,p.water,gl.RGB32F,cols,rows,gl.RGB,gl.FLOAT);
  }
  // Compute centered differences once per simulation cell instead of
  // recomputing them for every projected light ray.
  const data=p.grid;
  for(let y=0;y<rows;y++){
    const up=(y>0?y-1:1)*cols,down=(y<rows-1?y+1:rows-2)*cols;
    for(let x=0;x<cols;x++){
      const i=y*cols+x,k=i*3;
      data[k]=heightField[i];
      data[k+1]=x===0||x===cols-1?0:(heightField[i+1]-heightField[i-1])*0.5;
      data[k+2]=(heightField[down+x]-heightField[up+x])*0.5;
    }
  }
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D,p.water);
  gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,cols,rows,gl.RGB,gl.FLOAT,data);
  const tw=map.cols+2*p.cfg.margin,th=map.rows+2*p.cfg.margin;
  gl.bindFramebuffer(gl.FRAMEBUFFER,p.hitBuffer);
  gl.viewport(0,0,tw,th);
  gl.clearColor(0,0,0,0);
  gl.clear(gl.COLOR_BUFFER_BIT);
  gl.enable(gl.BLEND);
  gl.blendEquation(gl.FUNC_ADD);
  gl.blendFunc(gl.ONE,gl.ONE);
  gl.useProgram(p.rays);
  gl.bindVertexArray(p.rayVao);
  const u=p.rayUniform;
  gl.uniform1i(u.water,0);
  gl.uniform2f(u.view,width,height);
  gl.uniform2f(u.step,map.stepX,p.cfg.step);
  gl.uniform2f(u.target,tw,th);
  const t=Math.max(0,Math.min(1,clock/.42));
  gl.uniform1f(u.motion,t*t*(3-2*t));
  for(let i=0;i<map.lights.length;i++){
    const light=map.lights[i];
    for(let j=0;j<p.cfg.ripples.length;j++){
      const [kx,ky,a,phase]=p.cfg.ripples[j];
      const f=1.62*Math.sqrt(Math.hypot(kx,ky)/.10);
      p.waveData.set([kx,ky,a,phase-f*clock-kx*light.flatX-ky*light.flatY],j*4);
    }
    gl.uniform4fv(u["waves[0]"],p.waveData);
    gl.uniform3f(u.light,light.x,light.y,light.z);
    gl.uniform2f(u.flat,light.flatX,light.flatY);
    gl.uniform1i(u.channel,i);
    gl.bindBuffer(gl.ARRAY_BUFFER,p.rayBuffers[i]);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0,3,gl.FLOAT,false,0,0);
    gl.drawArrays(gl.POINTS,0,p.rayCounts[i]);
  }
  gl.disable(gl.BLEND);
  gl.bindFramebuffer(gl.FRAMEBUFFER,p.resolveBuffer);
  gl.viewport(0,0,map.cols,map.rows);
  gl.bindVertexArray(p.emptyVao);
  gl.useProgram(p.resolve);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D,p.hits);
  gl.uniform1i(p.resolveUniform.hits,0);
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D,p.diffuse);
  gl.uniform1i(p.resolveUniform.diffuse,1);
  gl.drawArrays(gl.TRIANGLES,0,3);
  gl.bindFramebuffer(gl.FRAMEBUFFER,null);
  gl.activeTexture(gl.TEXTURE0);
}
