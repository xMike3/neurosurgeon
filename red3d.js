"use strict";
/*
  Visor 3D de NeuroSurgeon. Cada punto es una neurona del MLP; cada disco, una capa (capa 0 a la izquierda).

  En directo: color = cuánto se sale cada neurona de SU normalidad, en escala logarítmica (4σ … 64σ+).
  Cálidos = más activa de lo normal; fríos = menos. Núcleo nítido + halo; lo lejano se atenúa.
  Al encenderse, una neurona suelta una onda.

  Acumulado (listas): cada frase pinta sus neuronas con el color de su categoría y deja una onda.
  Lo que se repite en más frases se vuelve más opaco y grande; lo común a varias categorías tiende a
  blanco. La «zona» (lo que pasa el filtro) lleva borde nítido; en modo foco el resto se apaga.
  Lo que enciende la frase actual lleva un aro celeste.

  Caminos: conexiones directas por los pesos entre neuronas activas, en arco y con pulsos en el sentido
  del cálculo. Neurona elegida: anillos animados y sus conexiones de entrada (celeste) y salida (ámbar).

  Cámara quieta: arrastrar gira; clic derecho, mayúsculas o dos dedos desplazan; rueda o pellizco
  acercan hacia el cursor; doble clic en una neurona vuela hasta ella y en el vacío vuelve al inicio.
  Teclado: flechas giran, + y - acercan, 0 vuelve.
*/
function Red3D(caja, opciones = {}) {
  const T = THREE, SPAN = 190, RAD = 34, GA = 2.399963, SEG = 14;
  const QUIETO = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const ren = new T.WebGLRenderer({ antialias: true, alpha: true });
  ren.setPixelRatio(Math.min(devicePixelRatio || 1, 2)); ren.setClearColor(0x000000, 0);
  caja.append(ren.domElement);
  const esc = new T.Scene(), cam = new T.PerspectiveCamera(38, 1, 0.5, 4000), red = new T.Group(); esc.add(red);
  const U = { uPR: { value: ren.getPixelRatio() }, uAlto: { value: 800 }, uT: { value: 0 }, uRes: { value: new T.Vector2(1, 1) },
    uDist: { value: 300 }, uAcum: { value: 0 }, uFoco: { value: 0 }, uSel: { value: 0 } };
  const COL = `
    vec3 calor(float t){ t=clamp(t,0.,1.)*4.;
      vec3 a=vec3(.42,.16,.66),b=vec3(.86,.20,.50),c=vec3(1.,.42,.22),d=vec3(1.,.70,.24),e=vec3(1.,.97,.80);
      return t<1.?mix(a,b,t):t<2.?mix(b,c,t-1.):t<3.?mix(c,d,t-2.):mix(d,e,t-3.); }
    vec3 frio(float t){ t=clamp(t,0.,1.)*2.;
      vec3 a=vec3(.14,.30,.78),b=vec3(.26,.62,1.),c=vec3(.78,.95,1.);
      return t<1.?mix(a,b,t):mix(b,c,t-1.); }
    vec3 col(float s){ return s>0.?calor(s):frio(-s); }`;

  /* ---------------------------------------------------------------- neuronas */
  const matPts = new T.ShaderMaterial({ uniforms: U, transparent: true, depthWrite: false, depthTest: false, blending: T.AdditiveBlending,
    vertexShader: `attribute vec3 base, tinte; attribute float luz, sel, acum, zona, chispa;
      uniform float uPR,uAlto,uDist,uAcum,uT;
      varying vec3 vTi; varying float vL,vS,vA,vZ,vF,vPx,vC,vK;
      void main(){
        vec4 mv=modelViewMatrix*vec4(base.x,base.y*cos(base.z),base.y*sin(base.z),1.); gl_Position=projectionMatrix*mv;
        vL=luz; vS=sel; vA=acum; vZ=zona; vTi=tinte;
        float edad=uT-chispa; vK=(chispa>0. && edad>=0. && edad<1.3)?edad/1.3:-1.;
        float dist=max(-mv.z,.5);
        vF=mix(1.,.30,smoothstep(uDist-26.,uDist+44.,dist));                  // niebla de profundidad
        float nuc=.55; float hay=0.;
        if(uAcum>.5){
          if(acum>.004||zona>.5){ nuc=.5+2.1*pow(smoothstep(.1,1.,acum),.8)+zona*.5; hay=1.; }
          if(abs(luz)>.02){ nuc=max(nuc,1.1+1.1*abs(luz)); hay=1.; }
        } else if(abs(luz)>.01){ nuc=1.5+2.6*abs(luz); hay=1.; }
        if(sel>.05){ nuc+=sel*2.4; hay=1.; }
        vC=hay>.5?.30:.85;
        if(vK>=0.){ vC=min(vC,.24); hay=1.; }
        if(sel>.9) vC=.20;                                                     // sitio para los anillos
        gl_PointSize=clamp(nuc*uAlto/dist*uPR/vC,1.5,220.);
        vPx=gl_PointSize; }`,
    fragmentShader: `${COL} uniform float uAcum,uFoco,uT,uSel; varying vec3 vTi; varying float vL,vS,vA,vZ,vF,vPx,vC,vK;
      void main(){
        vec2 q=gl_PointCoord-.5; float d=length(q)*2.; if(d>1.) discard;
        float aa=2./vPx, nuc=1.-smoothstep(vC-aa,vC+aa,d);
        vec3 c; float alfa, halo=0.;
        float apaga=(uSel>.5 && vS<.05)?.45:1.;                               // con una elegida, lo demás baja
        if(uAcum>.5){
          bool tiene=vA>.004||vZ>.5;
          float act=min(1.,abs(vL)*1.4);
          if(!tiene && act<.02 && vS<.05 && vK<0.){ gl_FragColor=vec4(vec3(.34,.36,.40)*nuc*vF,.07*nuc*vF*apaga); return; }
          c=tiene?vTi:vec3(.34,.36,.40);
          float rep=smoothstep(.1,1.,vA);                                   // lo que se repite; una sola vez = polvo
          float op=tiene?.025+.975*pow(rep,1.1):.06;
          if(vZ>.5) op=max(op,.9); else if(uFoco>.5) op*=.22;
          float borde=vZ>.5?smoothstep(vC-.09-aa,vC-.09,d)*(1.-smoothstep(vC,vC+aa,d)):0.;
          c=mix(c,vec3(1.),.6*borde);
          if(tiene) halo=pow(max(0.,1.-d),2.4)*(vZ>.5?.6:.5*rep*rep)*((uFoco>.5&&vZ<.5)?.25:1.);
          alfa=op*nuc+halo;
          if(act>.02){ float aro=smoothstep(vC+.05-aa,vC+.05,d)*(1.-smoothstep(vC+.13,vC+.13+aa,d));
            c=mix(c,vec3(.62,.95,1.),aro); alfa=max(alfa,aro*.75*act); }
        } else {
          float a=abs(vL); c=a>.01?col(vL):vec3(.34,.36,.40);
          if(a>.01) halo=pow(max(0.,1.-d),2.2)*(.25+.55*a);
          alfa=(a>.01?.78+.22*a:.09)*nuc+halo;
        }
        if(vS>.05){                                                             // elegida y sus vecinas
          float ang=atan(q.y,q.x);
          if(vS>.9){
            float r1=smoothstep(.40-aa,.40,d)*(1.-smoothstep(.47,.47+aa,d))*step(.45,fract(ang/6.2832*10.+uT*.35));
            float p=fract(uT*.6), r=.5+.48*p;
            float r2=smoothstep(r-.05,r,d)*(1.-smoothstep(r,r+.03,d))*(1.-p);
            c=mix(c,vec3(1.),max(r1,r2)*.9); alfa=max(alfa,max(r1*.95,r2*.8));
            c=mix(c,vec3(1.),.35*nuc);
          } else {
            float r1=smoothstep(.52-aa,.52,d)*(1.-smoothstep(.58,.58+aa,d));
            c=mix(c,vec3(.85,.95,1.),r1); alfa=max(alfa,r1*.7);
          }
        }
        if(vK>=0.){                                                             // onda al encenderse o al pintar
          float r=mix(vC,1.,sqrt(vK)), w=.08+.1*vK;
          float onda=smoothstep(r-w,r,d)*(1.-smoothstep(r,r+.04,d))*(1.-vK)*(1.-vK);
          vec3 cc=uAcum>.5?mix(vTi,vec3(1.),.35):col(vL)*1.2+.15;
          c=mix(c,cc,onda); alfa=max(alfa,onda);
        }
        gl_FragColor=vec4(c*(nuc*1.1+halo*.9+.25)*vF,alfa*vF*apaga); }` });

  /* ---------------------------------------------------------------- conexiones en arco */
  const matLin = new T.ShaderMaterial({ uniforms: Object.assign({ uOp: { value: 1 } }, U), transparent: true, depthWrite: false, depthTest: false,
    blending: T.AdditiveBlending, side: T.DoubleSide,
    vertexShader: `attribute vec3 p1; attribute vec2 k; attribute float f, t0, t1, tipo; uniform vec2 uRes; uniform float uDist; varying float vF,vT,vN,vTipo,vY;
      void main(){ vec4 mv0=modelViewMatrix*vec4(position,1.), mv1=modelViewMatrix*vec4(p1,1.);
        vec4 a=projectionMatrix*mv0,b=projectionMatrix*mv1;
        vec2 d=(b.xy/b.w-a.xy/a.w)*uRes; d/=max(length(d),.001); vec4 q=mix(a,b,k.x);
        float ancho=tipo>1.5?(.55+1.5*f):(.9+3.2*f);
        q.xy+=vec2(-d.y,d.x)*k.y*ancho/uRes*q.w; gl_Position=q;
        vF=f; vT=mix(t0,t1,k.x); vTipo=tipo; vY=k.y;
        vN=mix(1.,.45,smoothstep(uDist-26.,uDist+44.,-mix(mv0.z,mv1.z,k.x))); }`,
    fragmentShader: `${COL} uniform float uT,uOp; varying float vF,vT,vN,vTipo,vY;
      void main(){
        float borde=1.-smoothstep(.55,1.,abs(vY));
        float v=vTipo>1.5?.55:.8;
        float p=fract(vT*(vTipo>1.5?1.:2.)-uT*v); float pulso=smoothstep(.86,1.,p)*smoothstep(1.,.96,p);
        vec3 base=vTipo<.5?vec3(.45,.85,1.):vTipo<1.5?vec3(1.,.69,.36):calor(.4+.45*vF);
        vec3 c=mix(base,vec3(1.,.97,.9),pulso);
        float a=vTipo>1.5?(.07+.32*vF)+pulso*.55*vF:(.22+.5*vF)+pulso*.7;
        gl_FragColor=vec4(c*vN,a*vN*borde*uOp); }` });

  /* ---------------------------------------------------------------- discos de capa */
  const matDisco = new T.ShaderMaterial({ uniforms: U, transparent: true, depthWrite: false, depthTest: false, blending: T.AdditiveBlending, side: T.DoubleSide,
    vertexShader: `attribute float r, brillo; varying float vR,vB; void main(){ vR=r; vB=brillo; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
    fragmentShader: `varying float vR,vB; void main(){
        float borde=smoothstep(.93,.995,vR)*(1.-smoothstep(.995,1.,vR));
        float a=(.006+.018*vR*vR)*(1.+1.5*vB)+borde*(.05+.20*vB);
        vec3 c=mix(vec3(.55,.60,.68),vec3(1.,.74,.48),vB*.7);
        gl_FragColor=vec4(c,a); }` });

  let nL = 0, D = 0, N = 0, base, luz, meta, sel, acumV, acumM, tinte, zona, chispa, geo = null, pts = null, lin = null, linSel = null, discos = null, elegida = null;
  let brilloCapa = null, tam = { w: 1, h: 1 }, edges = [], fade = 0, fadeSel = 0, quieto = true, quietoA = true, etSel = null;
  const tira = o => { if (o) { red.remove(o); o.geometry.dispose(); } return null; };
  const xDe = L => (nL > 1 ? L / (nL - 1) - 0.5 : 0) * SPAN;

  function construye(l, d) {
    if (l === nL && d === D && geo) return;
    nL = l; D = d; N = l * d; pts = tira(pts); lin = tira(lin); linSel = tira(linSel); discos = tira(discos); edges = []; elegida = null;
    base = new Float32Array(N * 3); luz = new Float32Array(N); meta = new Float32Array(N); sel = new Float32Array(N);
    acumV = new Float32Array(N); acumM = new Float32Array(N); tinte = new Float32Array(N * 3).fill(0.8); zona = new Float32Array(N); chispa = new Float32Array(N);
    for (let L = 0, n = 0; L < l; L++) for (let i = 0; i < d; i++, n++) { base[n * 3] = xDe(L); base[n * 3 + 1] = Math.sqrt((i + 0.5) / d) * RAD; base[n * 3 + 2] = i * GA; }
    geo = new T.BufferGeometry();
    geo.setAttribute("position", new T.BufferAttribute(base, 3)); geo.setAttribute("base", new T.BufferAttribute(base, 3));
    geo.setAttribute("tinte", new T.BufferAttribute(tinte, 3).setUsage(T.DynamicDrawUsage));
    for (const [k, a] of [["luz", luz], ["sel", sel], ["acum", acumV], ["zona", zona], ["chispa", chispa]]) geo.setAttribute(k, new T.BufferAttribute(a, 1).setUsage(T.DynamicDrawUsage));
    pts = new T.Points(geo, matPts); pts.frustumCulled = false; pts.renderOrder = 2; red.add(pts);
    // un disco por capa, con borde: brilla según la actividad de esa capa
    const S = 64, pos = [], rr = [], bb = [];
    for (let L = 0; L < l; L++) for (let s = 0; s < S; s++) {
      const g0 = s / S * Math.PI * 2, g1 = (s + 1) / S * Math.PI * 2, R = RAD * 1.06;
      pos.push(xDe(L), 0, 0, xDe(L), R * Math.cos(g0), R * Math.sin(g0), xDe(L), R * Math.cos(g1), R * Math.sin(g1));
      rr.push(0, 1, 1); bb.push(0, 0, 0);
    }
    const gd = new T.BufferGeometry(); gd.setAttribute("position", new T.Float32BufferAttribute(pos, 3));
    gd.setAttribute("r", new T.Float32BufferAttribute(rr, 1)); gd.setAttribute("brillo", new T.Float32BufferAttribute(bb, 1).setUsage(T.DynamicDrawUsage));
    discos = new T.Mesh(gd, matDisco); discos.frustumCulled = false; discos.renderOrder = 0; red.add(discos);
    brilloCapa = new Float32Array(l);
    if (opciones.etiquetas) {
      opciones.etiquetas.replaceChildren();
      for (let L = 0; L < l; L += Math.max(1, Math.round(l / 6))) { const s = document.createElement("span"); s.textContent = (L ? "" : "capa ") + L; s._x = xDe(L); opciones.etiquetas.append(s); }
      etSel = document.createElement("b"); etSel.className = "et-sel"; etSel.hidden = true; opciones.etiquetas.append(etSel);
    }
    talla();
  }
  function porCapa() { const p = new Float32Array(nL); for (let n = 0; n < N; n++) if (meta[n]) p[Math.floor(n / D)] += Math.abs(meta[n]); return p; }
  function capas(valores) {        // brillo de cada disco: 0..1 según la actividad de su capa
    if (!discos) return;
    let t = 1e-6; for (const v of valores) t = Math.max(t, v);
    const a = discos.geometry.attributes.brillo, S = a.count / nL;
    for (let L = 0; L < nL; L++) { const b = Math.pow(valores[L] / t, 0.8); for (let k = 0; k < S; k++) a.array[L * S + k] = b; }
    a.needsUpdate = true;
  }
  /** |z| a 0..1 en escala logarítmica: 4σ -> 0, 8σ -> .25, 16σ -> .5, 32σ -> .75, 64σ o más -> 1 */
  const escala = z => Math.sign(z) * Math.max(0.03, Math.min(1, Math.log2(Math.max(Math.abs(z), 4) / 4) / 4));
  function enciende(ids, zs) {
    if (!geo) return;
    const ahora = U.uT.value, nuevas = [];
    for (let k = 0; k < ids.length; k++) if (meta[ids[k]] === 0) nuevas.push(ids[k]);
    meta.fill(0);
    const por = new Float32Array(nL);
    for (let k = 0; k < ids.length; k++) { meta[ids[k]] = escala(zs[k]); por[Math.floor(ids[k] / D)] += Math.abs(meta[ids[k]]); }
    if (!QUIETO && U.uAcum.value < 0.5) { for (const n of nuevas.slice(0, 1500)) chispa[n] = ahora + Math.random() * 0.25; geo.attributes.chispa.needsUpdate = true; }
    if (U.uAcum.value < 0.5) capas(por);
    quieto = false;
  }
  /** Ondas en estas neuronas (una frase que se suma a lo acumulado). */
  function pinta(ids) {
    if (!geo || QUIETO) return;
    const ahora = U.uT.value;
    for (const n of ids) chispa[n] = ahora + Math.random() * 0.35;
    geo.attributes.chispa.needsUpdate = true;
  }
  /** Acumulado: {frac: [N] 0..1 (cuánto se repite), tinte: [3N] color, zona: [N] 0/1, foco: bool}; null lo apaga.
      También vale un Float32Array con la fracción (se pinta con la escala cálida). */
  function acumula(d) {
    if (!geo) return;
    if (!d) { U.uAcum.value = 0; acumM.fill(0); acumV.fill(0); zona.fill(0); geo.attributes.acum.needsUpdate = geo.attributes.zona.needsUpdate = true; capas(porCapa()); return; }
    if (d instanceof Float32Array) d = { frac: d };
    U.uAcum.value = 1; U.uFoco.value = d.foco ? 1 : 0;
    acumM.set(d.frac);
    if (d.tinte) tinte.set(d.tinte);
    else for (let n = 0; n < N; n++) { const c = calorJS(d.frac[n]); tinte[n * 3] = c[0]; tinte[n * 3 + 1] = c[1]; tinte[n * 3 + 2] = c[2]; }
    zona.fill(0); if (d.zona) zona.set(d.zona);
    geo.attributes.tinte.needsUpdate = geo.attributes.zona.needsUpdate = true;
    const por = new Float32Array(nL);
    for (let n = 0; n < N; n++) if (d.frac[n]) por[Math.floor(n / D)] += d.frac[n] + 2 * zona[n];
    capas(por);
    quietoA = false;
  }
  function calorJS(t) {
    const P5 = [[.42, .16, .66], [.86, .20, .50], [1, .42, .22], [1, .70, .24], [1, .97, .80]];
    t = Math.max(0, Math.min(1, t)) * 4; const i = Math.min(3, Math.floor(t)), f = t - i;
    return P5[i].map((v, k) => v + (P5[i + 1][k] - v) * f);
  }
  const P = n => ({ x: base[n * 3], y: base[n * 3 + 1] * Math.cos(base[n * 3 + 2]), z: base[n * 3 + 1] * Math.sin(base[n * 3 + 2]) });

  /** Arcos (cuadrática de Bézier que se abre hacia fuera del eje). tipo: 0 entrada, 1 salida, 2 camino. */
  function arcos(lista, tipoFijo) {
    const E = lista.length, V = E * SEG * 4, mk = n => new Float32Array(n);
    const p0 = mk(V * 3), p1 = mk(V * 3), kk = mk(V * 2), ff = mk(V), t0 = mk(V), t1 = mk(V), tp = mk(V), idx = [];
    let tope = 1e-6; for (const e of lista) tope = Math.max(tope, e.f);
    let v = 0;
    lista.forEach(e => {
      const a = P(e.de), b = P(e.a), m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: (a.z + b.z) / 2 };
      const r = Math.hypot(m.y, m.z) || 1, sube = 0.35 * Math.abs(b.x - a.x) + 6;
      const c = { x: m.x, y: m.y + (m.y / r) * sube, z: m.z + (m.z / r) * sube };
      const en = t => { const u = 1 - t; return [u * u * a.x + 2 * u * t * c.x + t * t * b.x, u * u * a.y + 2 * u * t * c.y + t * t * b.y, u * u * a.z + 2 * u * t * c.z + t * t * b.z]; };
      const f = e.f / tope, tipo = tipoFijo ?? e.tipo ?? 2;
      for (let s = 0; s < SEG; s++) {
        const ta = s / SEG, tb = (s + 1) / SEG, A = en(ta), B = en(tb);
        [[0, -1], [0, 1], [1, -1], [1, 1]].forEach(([u, w], j) => {
          p0.set(A, (v + j) * 3); p1.set(B, (v + j) * 3); kk[(v + j) * 2] = u; kk[(v + j) * 2 + 1] = w; ff[v + j] = f; t0[v + j] = ta; t1[v + j] = tb; tp[v + j] = tipo; });
        idx.push(v, v + 1, v + 2, v + 2, v + 1, v + 3); v += 4;
      }
    });
    const g = new T.BufferGeometry(); g.setIndex(idx);
    g.setAttribute("position", new T.BufferAttribute(p0, 3)); g.setAttribute("p1", new T.BufferAttribute(p1, 3));
    g.setAttribute("k", new T.BufferAttribute(kk, 2)); g.setAttribute("f", new T.BufferAttribute(ff, 1));
    g.setAttribute("t0", new T.BufferAttribute(t0, 1)); g.setAttribute("t1", new T.BufferAttribute(t1, 1)); g.setAttribute("tipo", new T.BufferAttribute(tp, 1));
    const mat = matLin.clone(); mat.uniforms = Object.assign({}, U, { uOp: { value: 0 } });
    const mesh = new T.Mesh(g, mat); mesh.frustumCulled = false; mesh.renderOrder = 1; red.add(mesh);
    return mesh;
  }
  function caminos(lista) {
    if (lin) { lin.material.dispose(); lin = tira(lin); }
    edges = lista || [];
    if (!edges.length || !geo) return;
    lin = arcos(edges, 2); fade = 0;
  }
  /** Conexiones de la neurona elegida: [{de, a, f, tipo: 0 entrada | 1 salida}]. Sus vecinas llevan un aro. */
  function conexiones(lista) {
    if (!geo) return;
    if (linSel) { linSel.material.dispose(); linSel = tira(linSel); }
    for (let n = 0; n < N; n++) if (sel[n] > 0 && sel[n] < 0.9) sel[n] = 0;
    if (lista && lista.length) {
      linSel = arcos(lista); fadeSel = 0;
      for (const e of lista) { const o = e.tipo === 0 ? e.de : e.a; if (sel[o] < 0.9) sel[o] = 0.5; }
    }
    geo.attributes.sel.needsUpdate = true;
  }
  function marca(n) {
    if (!geo) return;
    if (elegida != null) sel[elegida] = 0;
    elegida = n; if (n != null) sel[n] = 1; else conexiones(null);
    U.uSel.value = n != null ? 1 : 0;
    geo.attributes.sel.needsUpdate = true; quieto = false;
  }

  /* ---------------------------------------------------------------- cámara y gestos */
  let th = 1.2, ph = 1.22, zoom = 0.84, ultimoGesto = -1e9, anim = null;
  const obj = new T.Vector3(), CERO = new T.Vector3();
  const cv = ren.domElement, dedos = new Map(); let dist0 = 0, zoom0 = 1, movido = 0, panea = false, centro0 = null, ultimoClic = { t: 0, x: 0, y: 0 };
  cv.style.touchAction = "none"; cv.tabIndex = 0; cv.setAttribute("aria-label", "Cerebro en 3D: arrastra para girar, rueda para acercar, doble clic en una neurona para ir a ella");
  const toca = () => { ultimoGesto = performance.now(); anim = null; };
  const ZMIN = 0.05, ZMAX = 2.4, limita = z => Math.max(ZMIN, Math.min(ZMAX, z));
  const A = new T.Vector3(), B = new T.Vector3(), ray = new T.Raycaster(), plano = new T.Plane();
  function radio(z = zoom) { const v = Math.tan(cam.fov * Math.PI / 360); return Math.max((SPAN / 2 + 12) / (v * cam.aspect) + RAD * 0.6, RAD * 1.6 / v) * z; }
  function coloca(c, t, p, z, o = obj) { const R = radio(z); c.position.set(o.x + R * Math.sin(p) * Math.cos(t), o.y + R * Math.cos(p), o.z + R * Math.sin(p) * Math.sin(t)); c.lookAt(o); c.updateMatrixWorld(); return R; }
  function ata() { obj.x = Math.max(-SPAN / 2 - 30, Math.min(SPAN / 2 + 30, obj.x)); obj.y = Math.max(-RAD * 1.6, Math.min(RAD * 1.6, obj.y)); obj.z = Math.max(-RAD * 1.6, Math.min(RAD * 1.6, obj.z)); }
  function bajo(x, y) {           // punto del mundo bajo el cursor, a la profundidad del objetivo
    const b = cv.getBoundingClientRect();
    ray.setFromCamera({ x: (x - b.left) / b.width * 2 - 1, y: -(y - b.top) / b.height * 2 + 1 }, cam);
    plano.setFromNormalAndCoplanarPoint(cam.getWorldDirection(B), obj);
    return ray.ray.intersectPlane(plano, new T.Vector3()) || obj.clone();
  }
  function acerca(factor, x, y) {
    const z1 = limita(zoom * factor);
    if (x != null) { const p = bajo(x, y); obj.addScaledVector(p.sub(obj), 1 - radio(z1) / radio(zoom)); }
    if (z1 > zoom && z1 > 0.7) obj.multiplyScalar(0.9);          // al alejarse vuelve poco a poco al centro
    zoom = z1; ata();
  }
  function desplaza(dx, dy) {
    const s = 2 * radio() * Math.tan(cam.fov * Math.PI / 360) / tam.h;
    obj.addScaledVector(A.setFromMatrixColumn(cam.matrixWorld, 0), -dx * s).addScaledVector(B.setFromMatrixColumn(cam.matrixWorld, 1), dy * s); ata();
  }
  const centroide = () => { const v = [...dedos.values()]; return { x: (v[0].x + v[1].x) / 2, y: (v[0].y + v[1].y) / 2 }; };
  cv.addEventListener("contextmenu", e => e.preventDefault());
  cv.addEventListener("pointerdown", e => {
    dedos.set(e.pointerId, { x: e.clientX, y: e.clientY }); cv.setPointerCapture(e.pointerId); movido = 0; toca();
    panea = e.button === 2 || e.shiftKey;
    if (dedos.size === 2) { const [a, b] = [...dedos.values()]; dist0 = Math.hypot(a.x - b.x, a.y - b.y); zoom0 = zoom; centro0 = centroide(); }
  });
  cv.addEventListener("pointermove", e => {
    const d = dedos.get(e.pointerId);
    if (!d) { opciones.alPasar?.(cerca(e), e); return; }
    toca();
    const dx = e.clientX - d.x, dy = e.clientY - d.y;
    d.x = e.clientX; d.y = e.clientY;
    if (dedos.size === 1) {
      if (panea) desplaza(dx, dy);
      else { th -= dx * 0.006; ph = Math.max(0.2, Math.min(2.94, ph - dy * 0.006)); }
      movido += Math.abs(dx) + Math.abs(dy);
    } else if (dedos.size === 2) {
      const [a, b] = [...dedos.values()], c = centroide();
      const z1 = limita(zoom0 * dist0 / Math.max(20, Math.hypot(a.x - b.x, a.y - b.y)));
      acerca(z1 / zoom, c.x, c.y);
      desplaza(c.x - centro0.x, c.y - centro0.y); centro0 = c; movido = 99;
    }
  });
  const suelta = e => {
    const era = dedos.size; dedos.delete(e.pointerId);
    if (era !== 1 || movido >= 8 || e.type !== "pointerup") return;
    const c = cerca(e), ahora = performance.now();
    const doble = ahora - ultimoClic.t < 330 && Math.hypot(e.clientX - ultimoClic.x, e.clientY - ultimoClic.y) < 24;
    ultimoClic = { t: doble ? 0 : ahora, x: e.clientX, y: e.clientY };
    if (doble) { if (c) centra(c.n); else reinicia(); }
    else opciones.alPulsar?.(c);
  };
  cv.addEventListener("pointerup", suelta); cv.addEventListener("pointercancel", suelta);
  cv.addEventListener("pointerleave", e => { if (!dedos.size) opciones.alPasar?.(null, e); });
  cv.addEventListener("wheel", e => { e.preventDefault(); toca(); acerca(Math.exp(e.deltaY * (e.ctrlKey ? 0.01 : 0.0012)), e.clientX, e.clientY); }, { passive: false });
  cv.addEventListener("keydown", e => {
    const k = e.key; let hecho = true; toca();
    if (k === "ArrowLeft") th += 0.08; else if (k === "ArrowRight") th -= 0.08;
    else if (k === "ArrowUp") ph = Math.max(0.2, ph - 0.08); else if (k === "ArrowDown") ph = Math.min(2.94, ph + 0.08);
    else if (k === "+" || k === "=") acerca(0.85); else if (k === "-") acerca(1 / 0.85);
    else if (k === "0") reinicia(); else if (k === "Escape") opciones.alPulsar?.(null); else hecho = false;
    if (hecho) e.preventDefault();
  });
  function vuela(th1, ph1, z1, o1, dur = 1100) {
    if (QUIETO) { th = th1; ph = ph1; zoom = z1; obj.copy(o1); return; }
    anim = { t0: performance.now(), dur, th0: th, ph0: ph, z0: zoom, o0: obj.clone(), th1, ph1, z1, o1: o1.clone() };
  }
  /** Vuela hasta una neurona y la deja en el centro (o a la izquierda si a la derecha hay un panel: opciones.desvio()). */
  function centra(n, z = 0.14) {
    if (!geo || n == null) return;
    const p = P(n), o = new T.Vector3(p.x, p.y, p.z), f = opciones.desvio?.() || 0;
    if (f) o.addScaledVector(A.setFromMatrixColumn(cam.matrixWorld, 0), f * radio(z) * Math.tan(cam.fov * Math.PI / 360) * cam.aspect);
    ultimoGesto = performance.now(); vuela(th, ph, z, o, 1300);
  }
  function reinicia() { ultimoGesto = performance.now(); vuela(1.2, 1.22, 0.84, CERO); }
  const activa = n => U.uAcum.value > 0.5 ? acumV[n] > 0.004 || zona[n] > 0.5 || Math.abs(luz[n]) > 0.02 : Math.abs(luz[n]) > 0.01;
  function cerca(e) {
    if (!geo) return null;
    const b = cv.getBoundingClientRect(), mx = e.clientX - b.left, my = e.clientY - b.top;
    let mejor = null, dm = e.pointerType === "touch" ? 26 : 14;
    for (let n = 0; n < N; n++) {
      if (!activa(n) && sel[n] === 0) continue;
      const p = P(n); A.set(p.x, p.y, p.z).project(cam);
      if (A.z > 1) continue;
      const d = Math.hypot((A.x + 1) / 2 * b.width - mx, (1 - A.y) / 2 * b.height - my); if (d < dm) { dm = d; mejor = n; }
    }
    return mejor == null ? null : { n: mejor, x: mx, y: my };
  }
  /** Mejor ángulo: el que deja más neuronas encendidas a la vista sin taparse y dentro del encuadre (±40° de frente). */
  function encuadra(suave = true) {
    if (!geo) return null;
    const act = [];
    for (let n = 0; n < N && act.length < 2500; n++) if (meta[n] !== 0 || (U.uAcum.value > 0.5 && (acumM[n] > 0.1 || zona[n] > 0.5))) act.push(P(n));
    if (act.length < 5) return null;
    const c = cam.clone(), GX = 96, GY = 54; let mejor = null, bordes = [];
    for (const L of [0, nL - 1]) for (let k = 0; k < 16; k++) { const g = k / 16 * Math.PI * 2; bordes.push({ x: xDe(L), y: RAD * Math.cos(g), z: RAD * Math.sin(g) }); }
    const mira = (t, p, z) => {
      coloca(c, t, p, z, CERO);
      const vistas = new Set(); let fuera = 0;
      for (const q of act) { A.set(q.x, q.y, q.z).project(c);
        if (Math.abs(A.x) > 0.94 || Math.abs(A.y) > 0.9) { fuera++; continue; }
        vistas.add(Math.floor((A.x + 1) / 2 * GX) * 1000 + Math.floor((1 - A.y) / 2 * GY)); }
      for (const q of bordes) { A.set(q.x, q.y, q.z).project(c); if (Math.abs(A.x) > 0.97 || Math.abs(A.y) > 0.95) fuera += 20; }
      return { vistas: vistas.size, fuera };
    };
    for (let t = Math.PI / 2 - 0.7; t <= Math.PI / 2 + 0.7; t += 0.07) for (const p of [1.1, 1.22, 1.34, 1.46]) {
      const m = mira(t, p, 0.84), s = m.vistas - 3 * m.fuera - Math.abs(t - Math.PI / 2) * 2;
      if (!mejor || s > mejor.s) mejor = { s, t, p };
    }
    mejor.z = 0.84;
    for (const z of [0.84, 0.94, 1.04, 1.16]) { mejor.z = z; if (!mira(mejor.t, mejor.p, z).fuera) break; }
    if (suave) vuela(mejor.t, mejor.p, mejor.z, CERO); else { th = mejor.t; ph = mejor.p; zoom = mejor.z; obj.set(0, 0, 0); }
    return mejor;
  }
  function talla() { tam = { w: caja.clientWidth || 1, h: caja.clientHeight || 1 }; ren.setSize(tam.w, tam.h); cam.aspect = tam.w / tam.h; cam.updateProjectionMatrix(); U.uRes.value.set(tam.w, tam.h); U.uAlto.value = tam.h; }
  new ResizeObserver(talla).observe(caja);

  /* ---------------------------------------------------------------- cada fotograma */
  let antes = performance.now();
  function cuadro(ahora) {
    const dt = Math.min(0.05, (ahora - antes) / 1000); antes = ahora;
    U.uT.value += QUIETO ? 0 : dt;
    if (geo && !quieto) {
      const sube = 1 - Math.exp(-dt * 12), baja = 1 - Math.exp(-dt * 2.2);
      let mueve = false;
      for (let n = 0; n < N; n++) {
        const d = meta[n] - luz[n];
        if (d === 0) continue;
        if (Math.abs(d) < 0.01) { luz[n] = meta[n]; continue; }
        luz[n] += d * (Math.abs(meta[n]) > Math.abs(luz[n]) ? sube : baja); mueve = true;
      }
      geo.attributes.luz.needsUpdate = true;
      quieto = !mueve;
    }
    if (geo && !quietoA) {                    // lo acumulado se va pintando poco a poco
      const k = QUIETO ? 1 : 1 - Math.exp(-dt * 3.2);
      let mueve = false;
      for (let n = 0; n < N; n++) {
        const d = acumM[n] - acumV[n];
        if (d === 0) continue;
        if (Math.abs(d) < 0.003) { acumV[n] = acumM[n]; continue; }
        acumV[n] += d * k; mueve = true;
      }
      geo.attributes.acum.needsUpdate = true;
      quietoA = !mueve;
    }
    if (anim) {
      const k = Math.min(1, (ahora - anim.t0) / anim.dur), e = k < 0.5 ? 4 * k * k * k : 1 - (-2 * k + 2) ** 3 / 2;
      th = anim.th0 + (anim.th1 - anim.th0) * e; ph = anim.ph0 + (anim.ph1 - anim.ph0) * e;
      zoom = Math.exp(Math.log(anim.z0) + (Math.log(anim.z1) - Math.log(anim.z0)) * e);
      obj.lerpVectors(anim.o0, anim.o1, e);
      if (k >= 1) anim = null;
    }
    if (lin) { fade = Math.min(1, fade + dt * 3); lin.material.uniforms.uOp.value = fade * (elegida != null ? 0.3 : 1); }
    if (linSel) { fadeSel = Math.min(1, fadeSel + dt * 2.5); linSel.material.uniforms.uOp.value = fadeSel; }
    U.uDist.value = coloca(cam, th, ph, zoom);
    ren.render(esc, cam);
    if (opciones.etiquetas) {
      for (const s of opciones.etiquetas.children) {
        if (s === etSel) continue;
        A.set(s._x, -RAD * 1.3, 0).project(cam); s.style.left = (A.x + 1) / 2 * tam.w + "px"; s.style.top = (1 - A.y) / 2 * tam.h + "px";
        s.style.opacity = A.z > 1 ? 0 : 1;
      }
      if (etSel) {
        if (elegida == null) etSel.hidden = true;
        else { const p = P(elegida); A.set(p.x, p.y, p.z).project(cam);
          etSel.hidden = A.z > 1; etSel.textContent = `capa ${Math.floor(elegida / D)} · #${elegida % D}`;
          etSel.style.left = (A.x + 1) / 2 * tam.w + "px"; etSel.style.top = (1 - A.y) / 2 * tam.h + "px"; }
      }
    }
    requestAnimationFrame(cuadro);
  }
  talla(); requestAnimationFrame(cuadro);
  return { construye, enciende, acumula, pinta, caminos, conexiones, marca, centra, reinicia, encuadra,
    get n() { return N; }, get quietoDesde() { return performance.now() - ultimoGesto; }, get zoom() { return zoom; } };
}
