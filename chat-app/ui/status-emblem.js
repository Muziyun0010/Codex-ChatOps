export const CODEX_AVATAR_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729zm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944zm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.142.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464zM2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543-2.0201 1.1685a.0757.0757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.872zm16.5963 3.8558L13.1038 8.364 15.1192 7.2a.0757.0757 0 0 1 .071 0l4.8303 2.7913a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667zm2.0107-3.0231l-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 9.2297V6.8974a.0662.0662 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66zM8.3065 12.863l-2.02-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813zm1.0976-2.3654l2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z"/></svg>';

const PATHS = ["a", "b", "c", "d", "e"];
const TAU = 2 * Math.PI;
const MORPH_MS = 600;
const PAGE_MS = 2350;
// All contours use six cubic segments. Subdivide existing curves without
// changing their geometry, so vertices can correspond across status shapes.
function splitCurves(points) {
  if (points.length !== 20) return points;
  const result = points.slice(0, 2);
  const mid = (a,b) => [(a[0]+b[0])/2,(a[1]+b[1])/2];
  for (let i = 0; i < 3; i++) {
    const j = i*6, a=points.slice(j,j+2), b=points.slice(j+2,j+4),
      c=points.slice(j+4,j+6), d=points.slice(j+6,j+8);
    const ab=mid(a,b), bc=mid(b,c), cd=mid(c,d);
    const abc=mid(ab,bc), bcd=mid(bc,cd), m=mid(abc,bcd);
    result.push(...ab,...abc,...m,...bcd,...cd,...d);
  }
  return result;
}
const path = (points, stroke = 0, fill = 0) => ({ points:splitCurves(points), stroke, fill });
const pin = (x = 10, y = 10, stroke = 0) => path(Array.from({ length: 20 }, (_, i) => i % 2 ? y : x), stroke);
const quiet = pin();
const shape = (a, b, c = quiet, d = quiet, e = quiet) => [a, b, c, d, e];

const idle = shape(
  path([10,6, 7.79,6, 6,7.79, 6,10, 6,10, 6,10, 6,10, 6,12.21, 7.79,14, 10,14], .56),
  path([10,6, 12.21,6, 14,7.79, 14,10, 14,10, 14,10, 14,10, 14,12.21, 12.21,14, 10,14], .56),
);
const online = shape(
  path([10,3, 10,7.2, 7.2,10, 3,10, 3,10, 3,10, 3,10, 7.2,10, 10,12.8, 10,17], 1),
  path([10,3, 10,7.2, 12.8,10, 17,10, 17,10, 17,10, 17,10, 12.8,10, 10,12.8, 10,17], 1),
  pin(10, 10, 1),
);
const connecting = shape(
  path([10,4, 6.69,4, 4,6.69, 4,10, 4,10, 4,10, 4,10, 4,13.31, 6.69,16, 10,16], 1),
  path([10,4, 12.2,4, 14.1,5.2, 15.2,7, 15.2,7, 15.2,7, 15.2,7, 14.1,5.2, 12.2,4, 10,4], 1),
  pin(10, 10, .75),
);
const unread = shape(
  path([10,3, 8,5.3, 6,7.7, 4,10, 4,10, 4,10, 4,10, 6,12.3, 8,14.7, 10,17], 1),
  path([10,3, 12,5.3, 14,7.7, 16,10, 16,10, 16,10, 16,10, 14,12.3, 12,14.7, 10,17], 1),
  path([10,7.4, 10,9.1, 10,10.9, 10,12.6, 10,12.6, 10,12.6, 10,12.6, 10,10.9, 10,9.1, 10,7.4], 1),
);
const dash = shape(
  path([10,10, 8.3,10, 6.7,10, 5,10, 5,10, 5,10, 5,10, 6.7,10, 8.3,10, 10,10], .78),
  path([10,10, 11.7,10, 13.3,10, 15,10, 15,10, 15,10, 15,10, 13.3,10, 11.7,10, 10,10], .78),
);
const spine = path([9.4,5.8, 9.7,5.45, 10.3,5.45, 10.6,5.8, 10.6,8.8, 10.6,11.8, 10.6,14.8,
  10.35,15.15, 9.65,15.15, 9.4,14.8], 0, 1);

function cover(edge, stroke, fill = 0) {
  const direction = Math.sign(edge - 10);
  return path([10,5.8, 10 + 1.8 * direction,4.8, edge - 2.4 * direction,4.7, edge,5.4,
    edge,8.4, edge,11.4, edge,14.4, edge - 2.4 * direction,13.7, 10 + 1.8 * direction,13.8, 10,14.8], stroke, fill);
}

function linePath(vertices, stroke = 1, fill = 0, segments = 3) {
  const v = vertices.slice();
  while (v.length < segments + 1) v.push(v[v.length - 1]);
  const points = [...v[0]];
  for (let i = 1; i <= segments; i++) {
    const a = v[i - 1], b = v[i];
    points.push(a[0] + (b[0] - a[0]) / 3, a[1] + (b[1] - a[1]) / 3,
      a[0] + (b[0] - a[0]) * 2 / 3, a[1] + (b[1] - a[1]) * 2 / 3, ...b);
  }
  return path(points, stroke, fill);
}
function straightDetail(a,b) {
  return linePath(Array.from({length:7},(_,i)=>a.map((v,j)=>v+(b[j]-v)*i/6)),1,0,6);
}
const historyClock = shape(
  path([10,3.5,6.41,3.5,3.5,6.41,3.5,10,3.5,10,3.5,10,3.5,10,3.5,13.59,6.41,16.5,10,16.5],1),
  path([10,3.5,13.59,3.5,16.5,6.41,16.5,10,16.5,10,16.5,10,16.5,10,16.5,13.59,13.59,16.5,10,16.5],1),
  linePath([[10,6],[10,10],[13,12.2]]),
);
const previewEye = shape(
  path([10,5.2,7.2,5.2,4.6,6.7,2.2,10,2.2,10,2.2,10,2.2,10,4.6,13.3,7.2,14.8,10,14.8],1),
  path([10,5.2,12.8,5.2,15.4,6.7,17.8,10,17.8,10,17.8,10,17.8,10,15.4,13.3,12.8,14.8,10,14.8],1),
  path([10,7.9,12.8,7.9,12.8,12.1,10,12.1,7.2,12.1,7.2,7.9,10,7.9,10,7.9,10,7.9,10,7.9],0,1),
);
const archiveBox = shape(
  linePath([[10,4],[3,4],[3,8],[4.5,8],[4.5,16.5],[10,16.5]],1,0,6),
  linePath([[10,4],[17,4],[17,8],[15.5,8],[15.5,16.5],[10,16.5]],1,0,6),
  straightDetail([3,8],[17,8]),
  linePath([[8,11.5],[12,11.5]]),
);
const sendPlane = shape(
  linePath([[17,3],[3,9],[8.8,11.2],[12,17]]),
  linePath([[17,3],[15.333333,7.666667],[13.666667,12.333333],[12,17]]),
  straightDetail([8.8,11.2],[17,3]),
  linePath([[3,15.5],[5.8,12.7]],.65),
);
function sendingFrame(time, animate) {
  const phase = animate ? time / 1400 * TAU : 0;
  const drift = .65 * Math.sin(phase);
  return sendPlane.map((entry,i) => path(
    entry.points.map((value,j) => value + (j % 2 ? -drift : drift)),
    i === 3 ? .55 + .25 * Math.sin(phase) : entry.stroke, entry.fill));
}
const leftCover = cover(3.2, 1, .12);
const rightCover = cover(16.8, 1, .12);
const staticShapes = { idle, online, connecting, unread, history: historyClock, preview: previewEye,
  archived: archiveBox, inactive: dash, offline: dash, codex: shape(quiet, quiet) };

function turningPage(progress) {
  // One page travels left to right. Reset only when the page has settled and is invisible.
  const phase = Math.PI * (1 - progress);
  const topPhase = phase - .12 * Math.sin(phase) ** 2 * Math.PI;
  const top = 10 + 6.5 * Math.cos(topPhase);
  const bottom = 10 + 6.5 * Math.cos(phase);
  const lift = Math.sin(phase) ** 2;
  const topY = 5.4 - 2.9 * lift;
  const bottomY = 14.4 - 1.5 * lift;
  const bow = 1.25 * Math.sin(phase);
  const visible = Math.min(1, progress / .12, (1 - progress) / .12);
  return path([10,5.8, 10 + (top - 10) * .34 + bow * .35,4.9 - 1.9 * lift,
    top - bow * .35,topY - .85, top,topY,
    top + bow,topY + 3, bottom + bow * .75,bottomY - 3, bottom,bottomY,
    bottom - (bottom - 10) * .34, bottomY - .65,
    10 + (bottom - 10) * .34,14 - lift * .45, 10,14.8], .86 * visible, (.11 + .11 * lift) * visible);
}

const pageMotion = state => state === "working";
const spinPeriod = state => state === "connecting" ? 1150 : state === "codex" ? 2350 : 0;
const animated = state => pageMotion(state) || state === "typing" || spinPeriod(state) || state === "online" || state === "unread";
const mix = (from, to, progress) => from + (to - from) * progress;
const opacity = value => Math.min(1, Math.max(0, value));
const nearestTurn = rotation => Math.round(rotation / 360) * 360;

function targetFrame(state, time, rotation, animate) {
  const knot = state === "codex";
  const pageProgress = animate ? (time / PAGE_MS) % 1 : 0;
  const paths = pageMotion(state)
    ? shape(leftCover, rightCover, turningPage(pageProgress), spine)
    : state === "typing" ? sendingFrame(time, animate) : staticShapes[state] || idle;
  const pulse = state === "online" ? .05 * Math.sin(time / 2800 * TAU)
    : state === "unread" ? .075 * Math.sin(time / 2000 * TAU) : 0;
  return { state, paths, rotation, scale: (knot ? .58 : 1) + (animate ? pulse : 0),
    shapeOpacity: knot ? 0 : 1, knotOpacity: knot ? 1 : 0, knotScale: knot ? 1 : .58 };
}

// Parameter around the shared perimeter: left top-to-bottom, then right
// bottom-to-top. An attached stroke can travel along the live outline
// without tearing away from it during a change of shape.
function outlinePoint(left,right,u) {
  const wrap=((u%12)+12)%12;
  const side=wrap<=6?left:right;
  const s=wrap<=6?wrap:12-wrap;
  const i=Math.min(5,Math.floor(s))*6,t=s-Math.min(5,Math.floor(s)),v=1-t;
  return [0,1].map(j=>v*v*v*side[i+j]+3*v*v*t*side[i+j+2]+3*v*t*t*side[i+j+4]+t*t*t*side[i+j+6]);
}
const detailAnchors={working:[0,6],typing:[4,0],archived:[2,10]};

function springFrame(from, to, elapsed) {
  if (elapsed >= MORPH_MS) return to;
  const time = elapsed / MORPH_MS;
  // This is the original plugin's spring, including its original overshoot.
  const spring = 1 - Math.exp(-8 * time) * (Math.cos(11 * time) + 8 / 11 * Math.sin(11 * time));
  const added = state => ["typing","history","preview","archived"].includes(state);
  const newMorph = Boolean(from.newMorph || added(from.state) || added(to.state));
  const progress = newMorph ? opacity(spring) : spring;
  const blendPath = (old,entry,p) => path(
    entry.points.map((value,j) => mix(old.points[j],value,p)),
    mix(old.stroke,entry.stroke,p),mix(old.fill,entry.fill,p));
  // A new contour can contain real corners. Keep its overshoot as a
  // coherent elastic deformation instead of extrapolating sharp vertices.
  const stretch = newMorph ? Math.max(0,spring-1) : 0;
  const rounded = newMorph ? 2.5*Math.pow(Math.max(0,Math.sin(Math.PI*progress)),.8) : 0;
  const left=blendPath(from.paths[0],to.paths[0],progress);
  const right=blendPath(from.paths[1],to.paths[1],progress);
  const paths = to.paths.map((entry, i) => {
    const old = from.paths[i];
    let result=i===0?left:i===1?right:blendPath(old,entry,progress);
    if(newMorph&&i===2){
      const a=from.newMorph?null:detailAnchors[from.state],b=detailAnchors[to.state];
      if(a||b){
        const points=result.points;
        const ends=[0,36].map((index,k)=>{
          const current=points.slice(index,index+2);
          let desired=current;
          if(a&&b){
            const distance=((b[k]-a[k]+12)%12);
            const delta=distance>6?distance-12:distance;
            desired=outlinePoint(left.points,right.points,a[k]+delta*progress);
          }else if(a){
            const attached=outlinePoint(left.points,right.points,a[k]);
            desired=attached.map((v,j)=>mix(v,entry.points[index+j],progress));
          }else if(b){
            const attached=outlinePoint(left.points,right.points,b[k]);
            desired=attached.map((v,j)=>mix(old.points[index+j],v,progress));
          }
          return desired;
        });
        // Transport the interior curve in the coordinate frame of its
        // moving endpoints. Do not independently pull its control points
        // toward distant corners, which produces hooks and folded loops.
        const dx=ends[1][0]-ends[0][0],dy=ends[1][1]-ends[0][1];
        const length=Math.hypot(dx,dy);
        const residual=(source,j,u)=>{
          const x=source[36]-source[0],y=source[37]-source[1];
          const n=Math.hypot(x,y);
          const rx=source[j]-mix(source[0],source[36],u),ry=source[j+1]-mix(source[1],source[37],u);
          if(n<.001)return [rx,ry];
          if(length<.001)return [0,0];
          const cos=(x*dx+y*dy)/(n*length),sin=(x*dy-y*dx)/(n*length);
          const factor=Math.min(1.2,length/n);
          return [(rx*cos-ry*sin)*factor,(rx*sin+ry*cos)*factor];
        };
        const bent=[];
        for(let j=0;j<points.length;j+=2){
          const u=j/36,r0=residual(old.points,j,u),r1=residual(entry.points,j,u);
          const flex=1-.72*Math.sin(Math.PI*progress);
          bent.push(mix(ends[0][0],ends[1][0],u)+mix(r0[0],r1[0],progress)*flex,
            mix(ends[0][1],ends[1][1],u)+mix(r0[1],r1[1],progress)*flex);
        }
        result=path(bent,result.stroke,result.fill);
      }
    }
    if (!stretch) return result;
    return path(result.points.map((v,j)=>10+(v-10)*(j%2?1-.48*stretch:1+.72*stretch)),result.stroke,result.fill);
  });
  return { state:to.state,newMorph,rounding:rounded,paths,
    rotation:mix(from.rotation,to.rotation,spring),scale:mix(from.scale,to.scale,spring),
    shapeOpacity:mix(from.shapeOpacity,to.shapeOpacity,spring),
    knotOpacity:mix(from.knotOpacity,to.knotOpacity,spring),knotScale:mix(from.knotScale,to.knotScale,spring) };
}

function pathData(points, rounding = 0) {
  if (rounding > .001) {
    const lerp=(a,b,t)=>[mix(a[0],b[0],t),mix(a[1],b[1],t)];
    const sub=(a,b)=>[a[0]-b[0],a[1]-b[1]];
    const len=a=>Math.hypot(...a);
    const unit=(a,fallback)=>len(a)>.00001?a.map(x=>x/len(a)):fallback;
    const split=(c,t)=>{
      const a=lerp(c[0],c[1],t),b=lerp(c[1],c[2],t),d=lerp(c[2],c[3],t);
      const e=lerp(a,b,t),f=lerp(b,d,t),m=lerp(e,f,t);
      return [[c[0],a,e,m],[m,f,d,c[3]]];
    };
    const curves=[];
    for(let i=0;i+7<points.length;i+=6){
      const c=[0,2,4,6].map(j=>points.slice(i+j,i+j+2));
      const length=len(sub(c[1],c[0]))+len(sub(c[2],c[1]))+len(sub(c[3],c[2]));
      if(length>.001)curves.push({c,length,start:0,end:1});
    }
    for(let i=0;i+1<curves.length;i++){
      const a=curves[i],b=curves[i+1],corner=a.c[3];
      const inDir=unit(sub(corner,a.c[2]),unit(sub(corner,a.c[0]),[0,0]));
      const outDir=unit(sub(b.c[1],b.c[0]),unit(sub(b.c[3],b.c[0]),[0,0]));
      const dot=inDir[0]*outDir[0]+inDir[1]*outDir[1];
      const radius=rounding*Math.sqrt(Math.max(0,(1-dot)/2));
      a.end=1-Math.min(.45,radius/a.length);
      b.start=Math.min(.45,radius/b.length);
    }
    const fmt=p=>p.map(x=>x.toFixed(2)).join(" ");
    const cropped=curves.map(({c,start,end})=>{
      const left=split(c,end)[0];
      return start?split(left,start/end)[1]:left;
    });
    if(cropped.length){
      let d="M "+fmt(cropped[0][0]);
      cropped.forEach((c,i)=>{
        if(i){
          const a=cropped[i-1],corner=curves[i-1].c[3];
          const p=a[3],q=c[0];
          if(len(sub(q,p))>.001){
            // Tangent-continuous bridge: angular joins emerge only when
            // the morph settles, not halfway through the deformation.
            const incoming=unit(sub(p,a[2]),unit(sub(corner,p),[0,0]));
            const outgoing=unit(sub(c[1],q),unit(sub(q,corner),[0,0]));
            const h1=len(sub(corner,p))*.62,h2=len(sub(q,corner))*.62;
            d+=" C "+fmt([p[0]+incoming[0]*h1,p[1]+incoming[1]*h1])+" "+
              fmt([q[0]-outgoing[0]*h2,q[1]-outgoing[1]*h2])+" "+fmt(q);
          }
        }
        d+=" C "+c.slice(1).map(fmt).join(" ");
      });
      return d;
    }
  }
  const numbers = points.map(value => value.toFixed(2));
  const commands = [];
  for(let i=2;i<numbers.length;i+=6) commands.push("C "+numbers.slice(i,i+6).join(" "));
  return "M "+numbers.slice(0,2).join(" ")+" "+commands.join(" ");
}

export const STATUS_EMBLEM_SVG = `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round"><g class="emblem-shape">${connecting.map((entry, i) =>
  `<path class="m-${PATHS[i]}" d="${pathData(entry.points)}" stroke-opacity="${entry.stroke}" fill="currentColor" fill-opacity="${entry.fill}"/>`).join("")}</g><g class="emblem-knot" opacity="0" fill="currentColor" stroke="none"></g></svg>`;

const emblems = new WeakMap();
const moving = new Set();
const motionPreference = globalThis.window?.matchMedia?.("(prefers-reduced-motion: reduce)");
let animationFrame;
let lastTime;

function draw(emblem, frame) {
  const previous = emblem.current;
  emblem.current = frame;
  const rotation = `translate(10 10) rotate(${frame.rotation % 360})`;
  if (frame.shapeOpacity > 0) {
    emblem.shape.setAttribute("transform", `${rotation} scale(${frame.scale}) translate(-10 -10)`);
  }
  if (frame.shapeOpacity !== previous?.shapeOpacity) emblem.shape.setAttribute("opacity", opacity(frame.shapeOpacity));
  for (const [i, element] of emblem.paths.entries()) {
    const entry = frame.paths[i];
    if (entry === previous?.paths[i] && frame.rounding === previous?.rounding) continue;
    const { points, stroke, fill } = entry;
    element.setAttribute("d", pathData(points, frame.rounding));
    element.setAttribute("stroke-opacity", opacity(stroke));
    element.setAttribute("fill-opacity", opacity(fill));
  }
  if (!emblem.knotReady && frame.knotOpacity > 0) {
    emblem.knot.innerHTML = CODEX_AVATAR_SVG.replace("<svg ", '<svg x="-8.6" y="-8.6" width="17.2" height="17.2" ');
    emblem.knotReady = true;
  }
  if (frame.knotOpacity > 0) {
    emblem.knot.setAttribute("transform", `${rotation} scale(${frame.knotScale})`);
  }
  if (emblem.knotReady && frame.knotOpacity !== previous?.knotOpacity) {
    emblem.knot.setAttribute("opacity", opacity(frame.knotOpacity));
  }
}

function stopFrame() {
  if (animationFrame !== undefined) globalThis.cancelAnimationFrame?.(animationFrame);
  animationFrame = lastTime = undefined;
}

function scheduleFrame() {
  if (!moving.size || document.hidden || motionPreference?.matches) {
    stopFrame();
  } else if (animationFrame === undefined) {
    animationFrame = globalThis.requestAnimationFrame?.(tick);
  }
}

function tick(now) {
  animationFrame = undefined;
  if (document.hidden || motionPreference?.matches) return stopFrame();
  const delta = lastTime === undefined ? 0 : now - lastTime;
  lastTime = now;
  for (const emblem of moving) {
    if (emblem.element.isConnected === false || emblem.suspended) {
      moving.delete(emblem);
      continue;
    }
    emblem.time += delta;
    const period = spinPeriod(emblem.state);
    if (period) emblem.rotation += delta / period * 360;
    const target = targetFrame(emblem.state, emblem.time, emblem.rotation, true);
    if (emblem.from) {
      emblem.elapsed += delta;
      draw(emblem, springFrame(emblem.from, target, emblem.elapsed));
      if (emblem.elapsed >= MORPH_MS) emblem.from = undefined;
    } else {
      draw(emblem, target);
    }
    if (!emblem.from && !animated(emblem.state)) moving.delete(emblem);
  }
  scheduleFrame();
}

globalThis.document?.addEventListener?.("visibilitychange", scheduleFrame);
motionPreference?.addEventListener?.("change", () => {
  if (motionPreference.matches) {
    for (const emblem of moving) {
      emblem.from = undefined;
      emblem.rotation = nearestTurn(emblem.current.rotation);
      emblem.time = 0;
      draw(emblem, targetFrame(emblem.state, 0, emblem.rotation, false));
      if (!animated(emblem.state)) moving.delete(emblem);
    }
  }
  scheduleFrame();
});

export function setStatusEmblem(element, state, { prevState, deferWhileHidden = false } = {}) {
  if (!element) return;
  let emblem = emblems.get(element);
  if (!emblem) {
    const shape = element.querySelector?.(".emblem-shape");
    const knot = element.querySelector?.(".emblem-knot");
    const paths = PATHS.map(name => element.querySelector?.(`.m-${name}`));
    const initial = prevState ?? element.dataset?.state ?? state;
    emblem = { element, shape, knot, paths, state: initial, rotation: 0, time: 0,
      drawable: shape && knot && paths.every(Boolean) };
    emblems.set(element, emblem);
    if (emblem.drawable) draw(emblem, targetFrame(initial, 0, 0, false));
  }
  if (deferWhileHidden) {
    emblem.deferred = state;
    emblem.suspended = true;
    moving.delete(emblem);
    scheduleFrame();
    return;
  }
  emblem.suspended = false;
  emblem.deferred = undefined;
  if (element.dataset) element.dataset.state = state;
  if (!emblem.drawable) return;
  if (emblem.state !== state) {
    emblem.from = emblem.current;
    emblem.elapsed = 0;
    if (!pageMotion(emblem.state) || !pageMotion(state)) emblem.time = 0;
    emblem.rotation = spinPeriod(state) ? emblem.current.rotation : nearestTurn(emblem.current.rotation);
    emblem.state = state;
  }
  if (!globalThis.requestAnimationFrame || motionPreference?.matches) {
    emblem.from = undefined;
    emblem.rotation = nearestTurn(emblem.rotation);
    draw(emblem, targetFrame(state, 0, emblem.rotation, false));
  }
  if (emblem.from || animated(state)) moving.add(emblem);
  else moving.delete(emblem);
  scheduleFrame();
}

export function createStatusEmblem(state, extraClass, { prevState, emblem, deferWhileHidden } = {}) {
  const element = emblem || document.createElement("span");
  if (!emblem) {
    element.className = `status-emblem ${extraClass}`.trim();
    element.setAttribute("aria-hidden", "true");
    element.innerHTML = STATUS_EMBLEM_SVG;
  }
  setStatusEmblem(element, state, { prevState, deferWhileHidden });
  return element;
}

export function flushDeferredEmblem(element) {
  const state = emblems.get(element)?.deferred;
  if (state) setStatusEmblem(element, state);
}
