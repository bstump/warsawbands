// @ts-nocheck
/* Drill-chart hero: 86 marchers (the real band size) spell WARSAW, then BANDS, then form an arc.
   Ported from the approved Night Field mockup. Respects prefers-reduced-motion. */
export const Drill = (() => {
  let c, ctx, W, H, dpr, field, sprite, M = [], forms = [], fi = 0, phase, t0, raf, ro, io, onScreen = true;
  const MOVE = 3400, HOLD = 2600;
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const FONT = '"Big Shoulders Display", Impact, sans-serif';

  function region(){ return W > 900 ? { x: W*.42, y: H*.13, w: W*.53, h: H*.62 } : { x: W*.06, y: H*.12, w: W*.88, h: H*.30 }; }

  function makeSprite(){
    const s = document.createElement("canvas"); s.width = s.height = 48; const g = s.getContext("2d");
    const r = g.createRadialGradient(24,24,0,24,24,24);
    r.addColorStop(0,"rgba(255,240,220,1)"); r.addColorStop(.14,"rgba(255,160,77,1)"); r.addColorStop(.32,"rgba(255,122,26,.55)"); r.addColorStop(1,"rgba(255,122,26,0)");
    g.fillStyle = r; g.fillRect(0,0,48,48); return s;
  }

  function drawField(){
    field = document.createElement("canvas"); field.width = W*dpr; field.height = H*dpr;
    const g = field.getContext("2d"); g.scale(dpr,dpr);
    const bg = g.createLinearGradient(0,0,0,H); bg.addColorStop(0,"#0b1c14"); bg.addColorStop(1,"#050b08");
    g.fillStyle = bg; g.fillRect(0,0,W,H);
    const yards = W > 900 ? 60 : 30, start = 50 - yards/2, py = W / yards;
    for (let y = 0; y < yards; y += 5){ if ((y/5)%2){ g.fillStyle = "rgba(255,255,255,.018)"; g.fillRect(y*py,0,5*py,H); } }
    g.strokeStyle = "rgba(238,242,236,.13)"; g.lineWidth = 1.5;
    for (let y = 0; y <= yards; y += 5){ const x = Math.round(y*py)+.5; g.beginPath(); g.moveTo(x,0); g.lineTo(x,H); g.stroke(); }
    g.strokeStyle = "rgba(238,242,236,.16)"; g.lineWidth = 1;
    [H*.38, H*.62].forEach(hy => { for (let y = 0; y <= yards; y++){ const x = Math.round(y*py)+.5; g.beginPath(); g.moveTo(x,hy-4); g.lineTo(x,hy+4); g.stroke(); } });
    g.fillStyle = "rgba(238,242,236,.10)"; g.font = `800 ${Math.max(22,py*3.2)}px ${FONT}`; g.textAlign = "center"; g.textBaseline = "middle";
    for (let y = 0; y <= yards; y += 10){ const yd = start + y; if (yd % 10) continue; const n = 50 - Math.abs(50 - yd); if (n <= 0) continue; const x = y*py; g.fillText(String(n).split("").join(" "), x, H*.88); g.save(); g.translate(x, H*.10); g.rotate(Math.PI); g.fillText(String(n).split("").join(" "),0,0); g.restore(); }
    [[W*.18,-H*.2],[W*.82,-H*.2]].forEach(([lx,ly]) => { const r = g.createRadialGradient(lx,ly,0,lx,ly,H*1.1); r.addColorStop(0,"rgba(255,215,154,.16)"); r.addColorStop(1,"rgba(255,215,154,0)"); g.fillStyle = r; g.fillRect(0,0,W,H); });
  }

  /* 86 marchers, matching the real band. Letters use a 5 x 5 grid so every marcher
     lands on an even interval; whoever isn't in a letter forms the front line. */
  const MARCHERS = 86;
  const GLYPH = {
    W:["1...1","1...1","1.1.1","1.1.1",".1.1."],
    A:[".111.","1...1","11111","1...1","1...1"],
    R:["1111.","1...1","1111.","1..1.","1...1"],
    S:[".1111","1....",".111.","....1","1111."],
    B:["1111.","1...1","1111.","1...1","1111."],
    N:["1...1","11..1","1.1.1","1..11","1...1"],
    D:["1111.","1...1","1...1","1...1","1111."]
  };
  const ROWS = 7; /* 5 letter rows, a gap, the front line */
  let unit = 20;
  function setScale(longest){ const r = region(); unit = Math.min(r.w*.97/(longest*6 - 1), r.h/ROWS, 30); }
  function textPoints(str, n){
    const r = region(), cols = str.length*6 - 1;
    const ox = r.x + (r.w - cols*unit)/2, oy = r.y + (r.h - ROWS*unit)/2, pts = [];
    [...str].forEach((ch, li) => GLYPH[ch].forEach((row, gy) => [...row].forEach((v, gx) => {
      if (v === "1") pts.push([ox + (li*6 + gx + .5)*unit, oy + (gy + .5)*unit]);
    })));
    const extra = Math.max(0, n - pts.length), lx = ox + (cols - extra)/2*unit;
    for (let i = 0; i < extra; i++) pts.push([lx + (i + .5)*unit, oy + 6.5*unit]);
    return fit(pts, n);
  }
  function arcPoints(n){
    const r = region(), pts = [], rows = 4, w = [1.3, 1.1, .9, .7], tw = w.reduce((a,b) => a+b, 0);
    const per = w.map(x => Math.round(x/tw*n)); per[0] += n - per.reduce((a,b) => a+b, 0);
    for (let k = 0; k < rows; k++) for (let i = 0; i < per[k]; i++){ const t = i/(per[k]-1); const a = Math.PI*(1.15 + .7*t); const R = r.w*(.42 - k*.07); pts.push([r.x + r.w/2 + Math.cos(a)*R, r.y + r.h*.98 + Math.sin(a)*R*.95]); }
    return fit(pts, n);
  }
  function fit(pts, n){
    if (!pts.length) pts = [[W/2,H/2]];
    while (pts.length > n) pts.splice((Math.random()*pts.length)|0, 1);
    const base = pts.length, extra = n - base; for (let i = 0; i < extra; i++){ const p = pts[Math.floor((i + .5) * base / extra) % base]; pts.push([p[0] + .8, p[1] + .8]); }
    return pts;
  }
  function buildForms(){
    setScale(6);
    const n = MARCHERS;
    forms = [textPoints("WARSAW", n), textPoints("BANDS", n), arcPoints(n)];
  }

  function assign(targets){
    const t = targets.slice().sort((a,b) => a[0]-b[0] || a[1]-b[1]);
    const order = M.map((m,i) => i).sort((a,b) => M[a].x - M[b].x || M[a].y - M[b].y);
    order.forEach((mi,k) => { const m = M[mi]; m.sx = m.x; m.sy = m.y; m.tx = t[k][0]; m.ty = t[k][1]; });
  }

  function resize(){
    const b = c.getBoundingClientRect(); W = b.width; H = b.height; dpr = Math.min(2, devicePixelRatio || 1);
    c.width = W*dpr; c.height = H*dpr; ctx.setTransform(dpr,0,0,dpr,0,0);
    drawField(); buildForms();
    const n = forms[0].length;
    if (M.length !== n){ M = forms[0].map(p => ({ x: p[0], y: p[1], sx: p[0], sy: p[1], tx: p[0], ty: p[1] })); phase = "hold"; t0 = performance.now() - HOLD*.5; fi = 0; }
    else { assign(forms[fi]); M.forEach(m => { m.x = m.sx = m.tx; m.y = m.sy = m.ty; }); phase = "hold"; t0 = performance.now(); }
    if (reduce){ M.forEach(m => { m.x = m.tx; m.y = m.ty; }); }
    draw(1);
  }

  function draw(p){
    ctx.drawImage(field,0,0,W,H);
    if (phase === "move" && p < 1){
      ctx.strokeStyle = "rgba(255,160,77,.10)"; ctx.lineWidth = 1; ctx.beginPath();
      M.forEach(m => { ctx.moveTo(m.sx,m.sy); ctx.lineTo(m.tx,m.ty); }); ctx.stroke();
    }
    const s = Math.max(9, Math.min(22, unit * .95 + 4));
    M.forEach(m => ctx.drawImage(sprite, m.x - s/2, m.y - s/2, s, s));
  }

  function hud(set, ct){ const a = document.getElementById("hudSet"), b = document.getElementById("hudCt"); if (a) a.textContent = String(set).padStart(2,"0"); if (b) b.textContent = String(ct).padStart(2,"0"); }

  function frame(now){
    raf = requestAnimationFrame(frame);
    if (!onScreen) return;
    let p = 1;
    if (phase === "hold" && now - t0 > HOLD){ fi = (fi+1) % forms.length; assign(forms[fi]); phase = "move"; t0 = now; }
    if (phase === "move"){
      p = Math.min(1, (now - t0)/MOVE); const e = p < .5 ? 2*p*p : 1 - Math.pow(-2*p+2,2)/2;
      M.forEach(m => { m.x = m.sx + (m.tx-m.sx)*e; m.y = m.sy + (m.ty-m.sy)*e; });
      hud(fi+1, Math.max(1, Math.ceil(p*16)));
      if (p >= 1){ phase = "hold"; t0 = now; }
    }
    draw(p);
  }

  async function start(){
    c = document.getElementById("drill"); if (!c) return; ctx = c.getContext("2d"); sprite = sprite || makeSprite(); M = [];
    try { await Promise.race([document.fonts.load(`900 100px ${FONT}`), new Promise(r => setTimeout(r, 1500))]); } catch(e){}
    if (!document.getElementById("drill")) return;
    resize(); hud(1,16);
    ro = new ResizeObserver(() => { const b = c.getBoundingClientRect(); if (Math.abs(b.width - W) < 2 && Math.abs(b.height - H) < 2) return; cancelAnimationFrame(raf); resize(); if (!reduce) raf = requestAnimationFrame(frame); }); ro.observe(c);
    io = new IntersectionObserver(([en]) => onScreen = en.isIntersecting); io.observe(c);
    if (!reduce) raf = requestAnimationFrame(frame);
  }
  function stop(){ cancelAnimationFrame(raf); ro && ro.disconnect(); io && io.disconnect(); ro = io = null; }
  return { start, stop };
})();
