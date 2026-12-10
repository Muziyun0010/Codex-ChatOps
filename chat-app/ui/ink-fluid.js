// Real volumetric ink: a staggered 3D velocity/pressure grid and a
// separate finer concentration volume, packed into 2D texture atlases.
// The host wave injects momentum, not pigment or pre-shaped vortices.
const vertex = `#version 300 es
out vec2 uv;
void main() {
  uv = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(uv * 2.0 - 1.0, 0.0, 1.0);
}`;

// Keep sampler accesses specialized: ANGLE/D3D11 can miscompile shared
// sampler-parameter helpers called with more than one texture.
const volumeSamplers = [
  ["Vel", "u_velocity", true],
  ["Ink", "u_density", true],
  ["Forward", "u_forward", true],
  ["Source", "u_source", true],
  ["Pressure", "u_pressure", false],
  ["Divergence", "u_divergence", false],
  ["Curl", "u_curl", false],
].map(([name, uniform, filtered]) => `
vec4 voxel${name}(ivec3 c,ivec3 g) {
  c=clamp(c,ivec3(0),g-1);
  return texelFetch(${uniform},tileOrigin(c.z,g)+c.xy,0);
}
${filtered ? `
vec4 slice${name}(vec2 p,int z,ivec3 g) {
  vec2 q=clamp(p*vec2(g.xy),vec2(0.5),vec2(g.xy)-0.5);
  return texture(${uniform},(vec2(tileOrigin(z,g))+q)/vec2(textureSize(${uniform},0)));
}
vec4 volume${name}(vec3 p,ivec3 g) {
  float z=clamp(p.z*float(g.z)-0.5,0.0,float(g.z-1));
  int a=int(floor(z)),b=min(a+1,g.z-1);
  return mix(slice${name}(p.xy,a,g),slice${name}(p.xy,b,g),fract(z));
}
` : ""}
`).join("\n");

const common = `#version 300 es
precision highp float;
precision highp int;
in vec2 uv;
out vec4 color;
uniform sampler2D u_velocity, u_density, u_forward, u_pressure, u_divergence, u_curl, u_waveField, u_source, u_column;
uniform ivec3 u_grid, u_velGrid, u_inkGrid, u_srcGrid;
uniform vec3 u_domain;
uniform vec2 u_waveSize;
uniform vec4 u_launch;
uniform float u_dt, u_time, u_feed, u_energy, u_waveDepth;
const ivec3 X=ivec3(1,0,0), Y=ivec3(0,1,0), Z=ivec3(0,0,1);
int tiles(ivec3 g) {return min(8,g.z);}
ivec2 tileOrigin(int z,ivec3 g) {return ivec2(z%tiles(g),z/tiles(g))*g.xy;}
ivec3 cell() {
  ivec2 q=ivec2(gl_FragCoord.xy);
  return ivec3(q%u_grid.xy,q.x/u_grid.x+tiles(u_grid)*(q.y/u_grid.y));
}
vec3 cellPosition(ivec3 c) {return (vec3(c)+0.5)/vec3(u_grid);}
${volumeSamplers}
// MAC velocity components are stored on the positive faces of each cell.
// Interpolate each component at its own staggered sampling location.
vec3 velocity(vec3 p) {
  vec3 halfCell=0.5/vec3(u_velGrid);
  vec3 v=vec3(
    volumeVel(p-vec3(halfCell.x,0,0),u_velGrid).x,
    volumeVel(p-vec3(0,halfCell.y,0),u_velGrid).y,
    volumeVel(p-vec3(0,0,halfCell.z),u_velGrid).z);
  vec3 wall=clamp(min(p,1.0-p)*vec3(u_velGrid),0.0,1.0);
  return v*wall;
}
vec3 trace(vec3 p,float dt,float settle) {
  vec3 a=velocity(p)-vec3(0,settle,0);
  vec3 mid=p-0.5*dt*a/u_domain;
  vec3 b=velocity(mid)-vec3(0,settle,0);
  return clamp(p-dt*b/u_domain,0.0,1.0);
}
vec3 faces(ivec3 c) {return voxelVel(c,u_velGrid).xyz;}
vec3 centered(ivec3 c) {
  vec3 v=faces(c);
  return 0.5*(v+vec3(c.x>0?faces(c-X).x:0.0,
    c.y>0?faces(c-Y).y:0.0,c.z>0?faces(c-Z).z:0.0));
}
vec3 spacingRatio() {return vec3(u_velGrid)/u_domain/float(u_velGrid.x);}
float pressure(ivec3 c){return voxelPressure(c,u_velGrid).r;}
vec2 waveAt(vec2 p){
  vec2 q=clamp(vec2(p.x,1.0-p.y*u_waveDepth),0.0,1.0);
  return texture(u_waveField,(q*(u_waveSize-1.0)+0.5)/u_waveSize).rg;
}
float waveAge(float x) {
  float a=abs(x*2.0-1.0);
  return u_launch.x-u_launch.w*a*(0.55+0.45*a);
}
float hash(vec3 p){
  p=fract(p*vec3(0.1031,0.1099,0.1379));
  p+=dot(p,p.yzx+19.19);
  return fract((p.x+p.y)*p.z);
}
float noise3(vec3 p){
  vec3 i=floor(p),f=fract(p);
  f=f*f*(3.0-2.0*f);
  float a=mix(hash(i),hash(i+vec3(1,0,0)),f.x);
  float b=mix(hash(i+vec3(0,1,0)),hash(i+vec3(1,1,0)),f.x);
  float c=mix(hash(i+vec3(0,0,1)),hash(i+vec3(1,0,1)),f.x);
  float d=mix(hash(i+vec3(0,1,1)),hash(i+vec3(1,1,1)),f.x);
  return 2.0*mix(mix(a,b,f.y),mix(c,d,f.y),f.z)-1.0;
}
float inkBed(vec3 p){
  // Full-width, full-depth sediment with a softly graded interface.
  float y=p.y*u_domain.y;
  float uneven=noise3(vec3(p.x*8.0,2.0,p.z*3.7)+vec3(5.1,0.0,1.6));
  float ridge=noise3(vec3(p.x*11.5,4.7,p.z*1.9)+vec3(6.3,0.0,1.8));
  float thickness=0.148+0.030*uneven+0.035*ridge;
  float body=1.12+0.48*noise3(vec3(p.x*7.2,y*12.0,p.z*2.2)+vec3(9.6,1.3,5.2));
  return 1.28*body*(1.0-smoothstep(thickness*0.60,thickness,y))
      +0.17*(1.0-smoothstep(0.045,thickness+0.09,y));
}
float launchPulse(vec3 p) {
  float age=waveAge(p.x);
  return smoothstep(0.0,0.085,age)*(1.0-smoothstep(u_launch.z+0.08,u_launch.z+0.60,age));
}
vec3 waveForce(vec3 p) {
  // A finite depthwise overturning impulse, spread across the whole bed.
  // Rising water in the interior returns along the two depth walls. Its
  // vertical and depth components come from one stream potential, not
  // separate visible swirls or an extra pigment-only lift.
  float y=p.y*u_domain.y, z=p.z;
  float pulse=launchPulse(p);
  float a=exp(-y/0.075), b=exp(-y/0.53);
  float F=(1.0-a)*b;
  float dF=b*(a/0.075-(1.0-a)/0.53);
  float d=2.0*z-1.0, d2=d*d, d4=d2*d2;
  float shape=1.0-5.0*d4;
  float integral=0.5*d*(1.0-d4);
  float top=1.0-smoothstep(0.80,1.0,p.y);
  vec3 force=vec3(0.0,F*shape,-u_domain.z*dF*integral)*0.95*pulse*top;
  // Only a small, smoothly varying disturbance seeds shear instability.
  // The visible curls come from the subsequent 3D pressure and advection.
  vec3 q=p*u_domain;
  float n=noise3(q*13.0+vec3(1.7,3.1,8.3)+vec3(0,0,0.35*u_time));
  float n2=noise3(q*21.0+vec3(8.9,1.2,3.6));
  float n3=noise3(q*11.0+vec3(5.3,9.8,1.9)-vec3(0.2*u_time,0,0));
  vec2 w=waveAt(p.xy);
  float strength=clamp(abs(w.x)*0.40+abs(w.y)*0.030,0.0,0.65);
  float stirred=max(pulse*0.7,strength*0.48)*(1.0-smoothstep(0.48,0.95,y));
  force+=stirred*F*vec3(0.56*n,0.32*n2,0.42*n3);
  // Opposite horizontal pressure slopes on the flanks of the actual wave.
  float e=0.025;
  float slope=waveAt(p.xy+vec2(e,0)).x-waveAt(p.xy-vec2(e,0)).x;
  force.x-=0.30*slope*F*top;
  return force*u_energy;
}
`;

const fragments = {
  copy: `void main(){ivec3 c=cell();if(c.z>=u_grid.z){color=vec4(0);return;}
    color=volumeSource(cellPosition(c),u_srcGrid);}`,
  seed: `void main(){ivec3 c=cell();if(c.z>=u_grid.z){color=vec4(0);return;}
    color=vec4(inkBed(cellPosition(c)),0,0,1);}`,
  curl: `void main(){
    ivec3 c=cell();if(c.z>=u_grid.z){color=vec4(0);return;}
    vec3 k=spacingRatio();
    vec3 dx=0.5*k.x*(centered(c+X)-centered(c-X));
    vec3 dy=0.5*k.y*(centered(c+Y)-centered(c-Y));
    vec3 dz=0.5*k.z*(centered(c+Z)-centered(c-Z));
    vec3 w=vec3(dy.z-dz.y,dz.x-dx.z,dx.y-dy.x);
    color=vec4(w,length(w));
  }`,
  momentum: `void main(){
    ivec3 c=cell();if(c.z>=u_grid.z){color=vec4(0);return;}
    vec3 p=cellPosition(c);
    // A midpoint backtrace of the staggered vector field. Values in
    // the output retain their face locations for the pressure projection.
    vec3 halfCell=0.5/vec3(u_grid);
    vec3 px=p+vec3(halfCell.x,0,0),py=p+vec3(0,halfCell.y,0),pz=p+vec3(0,0,halfCell.z);
    vec3 adv=vec3(velocity(trace(px,u_dt,0.0)).x,
      velocity(trace(py,u_dt,0.0)).y,velocity(trace(pz,u_dt,0.0)).z);
    vec3 k=spacingRatio();
    vec4 w=voxelCurl(c,u_grid);
    vec3 grad=vec3(voxelCurl(c+X,u_grid).a-voxelCurl(c-X,u_grid).a,
      voxelCurl(c+Y,u_grid).a-voxelCurl(c-Y,u_grid).a,
      voxelCurl(c+Z,u_grid).a-voxelCurl(c-Z,u_grid).a)*k;
    grad/=max(length(grad),0.0001);
    // 3D vorticity confinement compensates numerical dissipation.
    // The wave transfers a finite impulse to the sediment-loaded fluid.
    // Differential acceleration at the ink interface creates shear;
    // both the lifted water and its return flow are pressure-projected.
    float load=volumeInk(p,u_inkGrid).r;
    float impulse=launchPulse(p)*u_energy;
    // Differential wave acceleration generates interfacial shear. The
    // upper surfaces of loaded lobes spread into the adjacent dilute
    // water; the resulting return motion is solved by the 3D projection.
    // No fixed circulation direction or imposed visible ink contours.
    float y=p.y*u_domain.y;
    float uneven=noise3(vec3(p.x*9.0,y*4.0,p.z*1.8)+vec3(1.9,7.2,3.4));
    float dense=1.0-exp(-1.25*load);
    float e=0.025;
    float left=volumeInk(p-vec3(e,0,0),u_inkGrid).r;
    float right=volumeInk(p+vec3(e,0,0),u_inkGrid).r;
    float below=volumeInk(p-vec3(0,e/u_domain.y,0),u_inkGrid).r;
    float above=volumeInk(p+vec3(0,e/u_domain.y,0),u_inkGrid).r;
    float back=volumeInk(p-vec3(0,0,e/u_domain.z),u_inkGrid).r;
    float front=volumeInk(p+vec3(0,0,e/u_domain.z),u_inkGrid).r;
    float interfaceMask=clamp((below-above)*1.1,0.0,1.0);
    vec2 spread=clamp(vec2(left-right,back-front)*1.25,-1.0,1.0);
    float crest=impulse*(0.35+0.65*interfaceMask);
    vec3 force=waveForce(p)+cross(grad,w.xyz)*23.0;
    force.y+=4.3*impulse*dense*(0.75+0.62*uneven);
    force.xz+=vec2(3.8,0.80)*crest*spread*smoothstep(0.025,0.10,y);
    force.y-=0.28*(1.0-impulse)*dense;
    vec3 v=adv*exp(-0.67*u_dt)+force*u_dt;
    v*=min(1.0,0.92/max(0.0001,length(v)));
    if(c.x==u_grid.x-1)v.x=0.0;
    if(c.y==u_grid.y-1)v.y=0.0;
    if(c.z==u_grid.z-1)v.z=0.0;
    color=vec4(v,1);
  }`,
  divergence: `void main(){
    ivec3 c=cell();if(c.z>=u_grid.z){color=vec4(0);return;}
    vec3 v=faces(c), back=vec3(c.x>0?faces(c-X).x:0.0,
      c.y>0?faces(c-Y).y:0.0,c.z>0?faces(c-Z).z:0.0);
    color=vec4(dot(v-back,spacingRatio()),0,0,1);
  }`,
  pressure: `void main(){
    ivec3 c=cell();if(c.z>=u_grid.z){color=vec4(0);return;}
    vec3 k=spacingRatio();k*=k;
    vec3 sum=vec3(pressure(c-X)+pressure(c+X),pressure(c-Y)+pressure(c+Y),pressure(c-Z)+pressure(c+Z));
    float div=voxelDivergence(c,u_grid).r;
    float p=(dot(k,sum)-div)/(2.0*(k.x+k.y+k.z));
    color=vec4(p,0,0,1);
  }`,
  project: `void main(){
    ivec3 c=cell();if(c.z>=u_grid.z){color=vec4(0);return;}
    float p=pressure(c);
    vec3 v=faces(c)-(vec3(pressure(c+X),pressure(c+Y),pressure(c+Z))-p)*spacingRatio();
    if(c.x==u_grid.x-1)v.x=0.0;
    if(c.y==u_grid.y-1)v.y=0.0;
    if(c.z==u_grid.z-1)v.z=0.0;
    color=vec4(v,1);
  }`,
  advect: `void main(){
    ivec3 c=cell();if(c.z>=u_grid.z){color=vec4(0);return;}
    vec3 p=cellPosition(c);
    float settle=0.018*smoothstep(0.0,0.06,p.y*u_domain.y);
    color=vec4(volumeInk(trace(p,u_dt,settle),u_inkGrid).r,0,0,1);
  }`,
  pigment: `void main(){
    ivec3 c=cell();if(c.z>=u_grid.z){color=vec4(0);return;}
    vec3 p=cellPosition(c);
    float settle=0.018*smoothstep(0.0,0.06,p.y*u_domain.y);
    vec3 back=trace(p,u_dt,settle);
    float old=voxelInk(c,u_inkGrid).r;
    float forward=voxelForward(c,u_inkGrid).r;
    float reverse=volumeForward(trace(p,-u_dt,settle),u_inkGrid).r;
    ivec3 base=ivec3(floor(back*vec3(u_inkGrid)-0.5));
    float lo=1e6,hi=0.0;
    for(int z=0;z<2;z++)for(int y=0;y<2;y++)for(int x=0;x<2;x++){
      float d=voxelInk(base+ivec3(x,y,z),u_inkGrid).r;
      lo=min(lo,d);hi=max(hi,d);
    }
    float d=clamp(forward+0.50*(old-reverse),lo,hi);
    float near=(voxelForward(c+X,u_grid).r+voxelForward(c-X,u_grid).r
      +voxelForward(c+Y,u_grid).r+voxelForward(c-Y,u_grid).r
      +voxelForward(c+Z,u_grid).r+voxelForward(c-Z,u_grid).r)/6.0;
    d=mix(d,near,0.023);
    float y=p.y*u_domain.y;
    // The sediment can be depleted, mixed and settle back. Supply only
    // restores the bottom reservoir during the lull between wave impulses.
    d*=exp(-u_dt*(0.38*smoothstep(0.03,0.18,y)+1.75*smoothstep(0.55,1.15,y)));
    float bed=1.0-smoothstep(0.025,0.09,y);
    float rest=1.0-launchPulse(p);
    d+=max(0.0,inkBed(p)-d)*bed*(1.0-exp(-1.15*u_dt*u_feed*rest));
    color=vec4(max(0.0,d),0,0,1);
  }`,
  column: `void main(){
    ivec2 p=ivec2(gl_FragCoord.xy);
    float sum=0.0, squared=0.0;
    // Orthographic optical depth through the actual pigment volume.
    for(int z=0;z<u_inkGrid.z;z++){
      float d=max(0.0,voxelInk(ivec3(p,z),u_inkGrid).r);
      sum+=d;squared+=d*d;
    }
    float mean=sum/float(u_inkGrid.z);
    float loaded=squared/max(0.001,sum);
    color=vec4(mean,loaded,0,1);
  }`,
  render: `void main(){
    vec2 c=texture(u_column,uv).rg;
    float fade=1.0-smoothstep(0.92,1.0,uv.y);
    // The second moment distinguishes dense ink folds from equal-volume
    // dilute clouds. It is an empirical pigment extinction correction.
    float tau=c.x*(1.65+1.15*c.y);
    float a=u_energy*fade*0.86*(1.0-exp(-tau));
    // Daylight Xuan palette: slate-teal ink on pale paper. Retain
    // optical density differences without crushing loaded folds to black.
    vec3 dilute=vec3(0.56,0.61,0.63);
    vec3 middle=vec3(0.36,0.435,0.455);
    vec3 concentrated=vec3(0.19,0.275,0.30);
    vec3 ink=mix(dilute,middle,smoothstep(0.035,0.48,c.x));
    ink=mix(ink,concentrated,smoothstep(0.12,1.45,c.y));
    color=vec4(ink*a,a);
  }`,
};

function compile(gl,body) {
  const shaders=[],program=gl.createProgram();
  try {
    for(const [type,source] of [[gl.VERTEX_SHADER,vertex],[gl.FRAGMENT_SHADER,common+body]]) {
      const shader=gl.createShader(type);shaders.push(shader);
      gl.shaderSource(shader,source);gl.compileShader(shader);
      if(!gl.getShaderParameter(shader,gl.COMPILE_STATUS))throw Error(gl.getShaderInfoLog(shader));
      gl.attachShader(program,shader);
    }
    gl.linkProgram(program);
    if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(program));
    const names=["velocity","density","forward","pressure","divergence","curl","waveField","source","column",
      "grid","velGrid","inkGrid","srcGrid","domain","waveSize","launch","dt","time","feed","energy","waveDepth"];
    return {program,u:Object.fromEntries(names.map(n=>[n,gl.getUniformLocation(program,"u_"+n)]))};
  } catch(error) {gl.deleteProgram(program);throw error;}
  finally {for(const shader of shaders)gl.deleteShader(shader);}
}

function target(gl,grid,channels=1,column=false){
  const [x,y,z]=grid,cols=Math.min(8,z);
  const width=column?x:x*cols,height=column?y:y*Math.ceil(z/cols);
  const texture=gl.createTexture(),framebuffer=gl.createFramebuffer();
  gl.bindTexture(gl.TEXTURE_2D,texture);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
  const internal=channels===4?gl.RGBA16F:channels===2?gl.RG16F:gl.R16F;
  const format=channels===4?gl.RGBA:channels===2?gl.RG:gl.RED;
  gl.texImage2D(gl.TEXTURE_2D,0,internal,width,height,0,format,gl.HALF_FLOAT,null);
  gl.bindFramebuffer(gl.FRAMEBUFFER,framebuffer);
  gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,texture,0);
  if(gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE){
    gl.deleteFramebuffer(framebuffer);gl.deleteTexture(texture);
    throw Error("Ink volume framebuffer incomplete");
  }
  gl.clearColor(0,0,0,0);gl.clear(gl.COLOR_BUFFER_BIT);
  return {grid,width,height,texture,framebuffer};
}
function pass(gl,s,name,out,inputs,width,height){
  const {program,u}=s.programs[name];
  gl.useProgram(program);gl.bindFramebuffer(gl.FRAMEBUFFER,out?.framebuffer??null);
  gl.viewport(0,0,out?.width??width,out?.height??height);
  gl.uniform3iv(u.grid,out?.grid??s.inkGrid);
  gl.uniform3iv(u.velGrid,s.velGrid);gl.uniform3iv(u.inkGrid,s.inkGrid);
  gl.uniform3iv(u.srcGrid,inputs.source?.grid??s.inkGrid);
  gl.uniform3fv(u.domain,s.domain);gl.uniform2f(u.waveSize,s.waveField.width,s.waveField.height);
  gl.uniform4fv(u.launch,s.launch);
  gl.uniform1f(u.dt,s.step);gl.uniform1f(u.time,s.time);gl.uniform1f(u.feed,s.feed);
  gl.uniform1f(u.energy,s.energy);gl.uniform1f(u.waveDepth,s.waveDepth);
  let unit=0;
  for(const [key,input] of Object.entries(inputs)){
    if(u[key]===null)continue;
    gl.activeTexture(gl.TEXTURE0+unit);gl.bindTexture(gl.TEXTURE_2D,input.texture);
    gl.uniform1i(u[key],unit++);
  }
  gl.drawArrays(gl.TRIANGLES,0,3);
}
function swap(pair){[pair[0],pair[1]]=[pair[1],pair[0]];}
function resize(gl,s,aspect){
  const depth=0.24;
  // Cap the total velocity volume, not just its width/height. Physical
  // cell spacing is approximately isotropic even in a tall window.
  const w=Math.max(24,Math.min(72,Math.floor(Math.cbrt(128000/Math.max(0.12,aspect*depth)))));
  const h=Math.max(8,Math.round(w*aspect)),z=Math.max(8,Math.round(w*depth));
  s.domain[1]=aspect;s.domain[2]=depth;
  const g=[w,h,z],d=[w*2,h*2,z];
  if(s.velGrid.every((v,i)=>v===g[i]))return;
  const previous=s.targets,oldV=s.velocity?.[0],oldD=s.density?.[0];
  s.velGrid=new Int32Array(g);s.inkGrid=new Int32Array(d);s.targets=[];s.columnValid=false;
  const make=(grid,channels,column)=>{
    const t=target(gl,grid,channels,column);s.targets.push(t);return t;
  };
  s.velocity=[make(g,4),make(g,4)];s.pressure=[make(g),make(g)];
  s.divergence=make(g);s.curl=make(g,4);
  s.density=[make(d),make(d)];s.forward=make(d);
  s.column=make([d[0],d[1],1],2,true);
  if(oldV)pass(gl,s,"copy",s.velocity[0],{source:oldV});
  if(oldD)pass(gl,s,"copy",s.density[0],{source:oldD});
  else pass(gl,s,"seed",s.density[0],{});
  for(const t of previous){gl.deleteFramebuffer(t.framebuffer);gl.deleteTexture(t.texture);}
}

export function createInkFluidPipeline(gl){
  if(!gl.getExtension("EXT_color_buffer_float"))return null;
  const debug=gl.getExtension("WEBGL_debug_renderer_info");
  if(debug&&/swiftshader|llvmpipe|software|basic render/i.test(gl.getParameter(debug.UNMASKED_RENDERER_WEBGL)))return null;
  const s={programs:{},vao:gl.createVertexArray(),domain:new Float32Array([1,1,0.24]),
    velGrid:new Int32Array(3),inkGrid:new Int32Array(3),targets:[],
    step:1/40,time:0,debt:0,feed:0,energy:0,waveDepth:1,
    launch:new Float32Array([99,1,0.32,0.42]),
    waveField:{texture:gl.createTexture(),width:1,height:1},waveData:null,
    viewportLimit:gl.getParameter(gl.MAX_VIEWPORT_DIMS),reset:false};
  try {
    for(const [name,body] of Object.entries(fragments))s.programs[name]=compile(gl,body);
    gl.bindTexture(gl.TEXTURE_2D,s.waveField.texture);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
    return s;
  } catch(error) {
    for(const p of Object.values(s.programs))gl.deleteProgram(p.program);
    gl.deleteVertexArray(s.vao);gl.deleteTexture(s.waveField.texture);throw error;
  }
}
function uploadWave(gl,s,h,v,cols,rows){
  if(!h||!v||cols<2||rows<2){cols=rows=1;h=v=null;}
  const f=s.waveField;
  const resized=f.width!==cols||f.height!==rows||!s.waveData;
  if(resized)s.waveData=new Float32Array(cols*rows*2);
  for(let i=0;i<cols*rows;i++){s.waveData[2*i]=h?.[i]??0;s.waveData[2*i+1]=v?.[i]??0;}
  gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,f.texture);
  if(resized){
    gl.texImage2D(gl.TEXTURE_2D,0,gl.RG16F,cols,rows,0,gl.RG,gl.FLOAT,s.waveData);
    f.width=cols;f.height=rows;
  }else gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,cols,rows,gl.RG,gl.FLOAT,s.waveData);
}

export function drawInkFluid(gl,s,width,height,visibleDepth,dt,energy,working,waveH,waveV,cols,rows,surgeAge,surgeSpeed,surgeDuration,surgeLag){
  gl.bindVertexArray(s.vao);gl.disable(gl.BLEND);gl.disable(gl.SCISSOR_TEST);
  s.waveDepth=visibleDepth/height;
  uploadWave(gl,s,waveH,waveV,cols,rows);
  resize(gl,s,visibleDepth/width);
  if(s.reset){
    gl.clearColor(0,0,0,0);
    for(const t of s.targets){gl.bindFramebuffer(gl.FRAMEBUFFER,t.framebuffer);gl.clear(gl.COLOR_BUFFER_BIT);}
    s.reset=false;s.time=s.debt=0;pass(gl,s,"seed",s.density[0],{});
    s.columnValid=false;
  }
  s.energy=energy;s.feed=working?energy:0;
  s.launch[0]=surgeAge;s.launch[1]=surgeSpeed/width;s.launch[2]=surgeDuration;s.launch[3]=surgeLag;
  s.debt=Math.min(s.debt+dt,3*s.step);
  let changed=s.time===0;
  while(s.debt>=s.step-0.000001){
    s.debt-=s.step;s.time+=s.step;changed=true;
    const v=s.velocity,p=s.pressure,d=s.density;
    pass(gl,s,"curl",s.curl,{velocity:v[0]});
    pass(gl,s,"momentum",v[1],{velocity:v[0],curl:s.curl,waveField:s.waveField,density:d[0]});swap(v);
    pass(gl,s,"divergence",s.divergence,{velocity:v[0]});
    // Matched staggered divergence / gradient, anisotropic-cell weights.
    for(let i=0;i<14;i++){pass(gl,s,"pressure",p[1],{pressure:p[0],divergence:s.divergence});swap(p);}
    pass(gl,s,"project",v[1],{velocity:v[0],pressure:p[0]});swap(v);
    pass(gl,s,"advect",s.forward,{velocity:v[0],density:d[0]});
    pass(gl,s,"pigment",d[1],{velocity:v[0],density:d[0],forward:s.forward});swap(d);
  }
  if(changed||!s.columnValid){pass(gl,s,"column",s.column,{density:s.density[0]});s.columnValid=true;}
  gl.bindFramebuffer(gl.FRAMEBUFFER,null);gl.clearColor(0,0,0,0);gl.clear(gl.COLOR_BUFFER_BIT);
  pass(gl,s,"render",null,{column:s.column},gl.drawingBufferWidth,
    Math.max(1,Math.round(gl.drawingBufferHeight*visibleDepth/height)));
  gl.bindVertexArray(null);
}
