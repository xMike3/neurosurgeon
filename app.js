"use strict";
/* NeuroSurgeon · intersecciones. Interfaz; los cálculos están en motor.py */

const $ = id => document.getElementById(id);
const nf = (v, d = 0) => new Intl.NumberFormat("es", { minimumFractionDigits: d, maximumFractionDigits: d }).format(v);
const pct = v => nf(v * 100) + " %";
function h(tag, attrs = {}, ...hijos) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (k === "style") e.style.cssText = v;
    else if (v === true) e.setAttribute(k, "");
    else if (v !== false && v != null) e.setAttribute(k, v);
  }
  e.append(...hijos.filter(x => x != null));
  return e;
}
const lineas = t => t.split("\n").map(s => s.trim()).filter(Boolean);
const espera = ms => new Promise(r => setTimeout(r, ms));
const QUIETO = matchMedia("(prefers-reduced-motion: reduce)").matches;

async function api(ruta, cuerpo) {
  const r = await fetch("/api/" + ruta, cuerpo === undefined ? {} : {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(cuerpo) });
  const d = await r.json().catch(() => ({ error: "el servidor respondió " + r.status }));
  if (!r.ok) throw new Error(d.error || "el servidor respondió " + r.status);
  return d;
}
function estado(txt, error = false) {
  $("estado").textContent = txt;
  $("estado").classList.toggle("error", error);
}

/* ============================================================ estado */
let P = null;                // plantilla
let S = null;                // sesión {id, modelo, n_capas, d_mlp}
let firma = "";              // modelo + controles con los que se calibró
let log = [];                // {i, clave, faceta, patron, x, enc, tokens, hueco, fuera}
let cola = [];               // prompts por inyectar
let gen = 0;                 // invalida bucles antiguos
let corriendo = false, ocupado = false;
let AZ = null, AN = null, VA = null;
let umbral = 0.3, elegida = null;
let caminos = [];

/* ============================================================ plantilla */
const VACIA = () => ({ nombre: "", patron: "{x}", dominio: [], control: [] });

function pintaPlantilla() {
  $("dominio").value = P.dominio || "";
  $("pr-dentro").value = (P.pruebas?.dentro || []).join("\n");
  $("pr-fuera").value = (P.pruebas?.fuera || []).join("\n");
  const cont = $("facetas");
  cont.replaceChildren();
  P.facetas.forEach((f, k) => {
    const malo = h("p", { class: "malo", hidden: f.patron.includes("{x}") }, "Falta el hueco {x} en la frase.");
    const ncon = h("span", {}, String(f.control.length));
    cont.append(h("div", { class: "fac" },
      h("div", { class: "cab" },
        h("input", { type: "text", value: f.nombre, "aria-label": "Nombre de la faceta", placeholder: "faceta", oninput: e => { f.nombre = e.target.value; pintaFacetas(); } }),
        h("button", { class: "b quitar", "aria-label": "Quitar la faceta " + f.nombre, onclick: () => { P.facetas.splice(k, 1); pintaPlantilla(); } }, "✕")),
      h("div", {},
        h("label", { for: "pa" + k }, "Frase"),
        area("pa" + k, "patron", f.patron, v => { f.patron = v.replace(/\n/g, " "); malo.hidden = f.patron.includes("{x}"); }), malo),
      h("div", {},
        h("label", { for: "do" + k }, "Tu dominio, una variante por línea"),
        area("do" + k, "dom", f.dominio.join("\n"), v => { f.dominio = lineas(v); })),
      h("details", {},
        h("summary", {}, "Controles (", ncon, ")"),
        area("co" + k, "con", f.control.join("\n"), v => { f.control = lineas(v); ncon.textContent = f.control.length; }, "Controles de la faceta " + f.nombre))));
  });
  pintaFacetas();
  resumen();
}
function area(id, clase, valor, cambia, etiqueta) {
  const t = h("textarea", { id, class: clase, spellcheck: "false", "aria-label": etiqueta, oninput: e => { cambia(e.target.value); resumen(); } });
  t.value = valor;
  return t;
}
function pintaFacetas() {
  const antes = $("rfac").value;
  const nombres = [...new Set(P.facetas.map(f => f.nombre).filter(Boolean)), "frase suelta"];
  $("rfac").replaceChildren(...nombres.map(n => h("option", {}, n)));
  $("rfac").value = nombres.includes(antes) ? antes : "frase suelta";
}
const promptsDe = campo => P.facetas.flatMap(f => f.patron.includes("{x}")
  ? f[campo].map(x => ({ patron: f.patron, x, faceta: f.nombre || "sin nombre" })) : []);
const clave = p => JSON.stringify([p.faceta, p.patron, p.x]);

function resumen() {
  if (corriendo || ocupado || log.length) return;
  const d = promptsDe("dominio").length, c = promptsDe("control").length;
  estado(d ? `${d} prompts del dominio y ${c} controles listos` : "Rellena tu dominio en la plantilla");
}

async function cargaListaPlantillas(sel) {
  const l = await api("plantillas");
  const bonito = n => n === "_base_es" ? "En blanco (español)" : n === "_base_en" ? "En blanco (inglés)" : n;
  $("plantilla").replaceChildren(...l.map(n => h("option", { value: n }, bonito(n))));
  if (sel && l.includes(sel)) $("plantilla").value = sel;
}
async function cargaPlantilla(n) {
  P = await api("plantillas/" + encodeURIComponent(n));
  pintaPlantilla();
}
$("plantilla").onchange = e => { reinicia().then(() => cargaPlantilla(e.target.value)).catch(falla); };
$("dominio").oninput = e => { P.dominio = e.target.value; };
$("pr-dentro").oninput = e => { P.pruebas = { ...P.pruebas, dentro: lineas(e.target.value) }; };
$("pr-fuera").oninput = e => { P.pruebas = { ...P.pruebas, fuera: lineas(e.target.value) }; };
$("mas-faceta").onclick = () => { P.facetas.push({ ...VACIA(), nombre: "faceta " + (P.facetas.length + 1) }); pintaPlantilla(); $("do" + (P.facetas.length - 1)).focus(); };
$("mas-libre").onclick = async () => {
  // frases enteras: los controles son las frases de control de la plantilla base del idioma
  const base = await api("plantillas/_base_" + (P.idioma === "en" ? "en" : "es"));
  const con = base.facetas.flatMap((f, k) => f.control.filter((_, j) => (j + k) % 3 === 0).map(x => f.patron.replace("{x}", x)));
  P.facetas.push({ nombre: "frases libres", patron: "{x}", dominio: [], control: con });
  pintaPlantilla(); $("do" + (P.facetas.length - 1)).focus();
};
$("guardar").onclick = async () => {
  try {
    const n = ($("dominio").value || "").trim();
    if (!n) throw new Error("ponle nombre al dominio antes de guardar");
    await api("plantillas/" + encodeURIComponent(n), P);
    await cargaListaPlantillas(n);
    estado(`Guardada en plantillas/${n}.json`);
  } catch (e) { falla(e); }
};

/* pestañas */
for (const [t, p] of [["t-plan", "p-plan"], ["t-reg", "p-reg"]]) $(t).onclick = () => {
  for (const [a, b] of [["t-plan", "p-plan"], ["t-reg", "p-reg"]]) {
    $(a).setAttribute("aria-selected", String(a === t)); $(b).hidden = b !== p;
  }
};

/* ============================================================ sesión e inyección */
function falla(e) { console.error(e); estado("No se pudo: " + e.message, true); corriendo = false; ocupado = false; botones(); }
const firmaAhora = () => $("modelo").value + "|" + JSON.stringify(promptsDe("control"));
const fueraIds = () => log.filter(l => l.fuera).map(l => l.i);
function plan() {
  const o = {};
  for (const l of log) if (!l.fuera) o[l.faceta] = (o[l.faceta] || 0) + 1;
  for (const c of cola) o[c.faceta] = (o[c.faceta] || 0) + 1;
  return o;
}

async function abreSesion() {
  const g = ++gen;
  ocupado = true; botones();
  estado("Cargando " + $("modelo").selectedOptions[0].textContent + "… (la primera vez descarga los pesos)");
  $("barra").removeAttribute("value");
  const s = await api("sesion", { modelo: $("modelo").value });
  if (g !== gen) return false;
  S = s; firma = ""; log = []; cola = []; caminos = []; AZ = AN = VA = null; elegida = null;
  vista.construye(S.n_capas, S.d_mlp);
  $("barra").value = 0; $("actual").replaceChildren();
  $("res").hidden = true; $("vacio").hidden = false;
  pintaRegistro(); refresca();
  ocupado = false; botones(); resumen();
  return true;
}
const reinicia = () => { corriendo = false; return abreSesion(); };

/** Prepara la cola: calibra si hace falta y deja solo los prompts nuevos. */
async function prepara() {
  const dom = promptsDe("dominio"), con = promptsDe("control");
  if (!dom.length && !log.length) throw new Error("no hay prompts: rellena «Tu dominio» en alguna faceta");
  if (con.length < 20) throw new Error(`hacen falta al menos 20 controles y hay ${con.length}`);
  if (!S || S.modelo !== $("modelo").value || (firma && firma !== firmaAhora())) {
    if (!await abreSesion()) return false;
  }
  if (!firma) {
    ocupado = true; botones();
    const g = gen, f = firmaAhora();
    for (let k = 0; k < con.length; k += 8) {
      await api(`sesion/${S.id}/controles`, { items: con.slice(k, k + 8) });
      if (g !== gen) return false;
      $("barra").value = Math.min(1, (k + 8) / con.length);
      estado(`Calibrando con ${Math.min(k + 8, con.length)} de ${con.length} controles`);
    }
    firma = f; ocupado = false; botones();
  }
  const enLog = new Map(log.map(l => [l.clave, l]));
  const ahora = new Set(dom.map(clave));
  for (const l of log) if (l.deLista) l.fuera = l.fuera || !ahora.has(l.clave);   // borrados de la plantilla
  cola = dom.filter(p => !enLog.has(clave(p)));
  return true;
}

async function inyecta(p, deLista = true) {
  const g = gen;
  const r = await api(`sesion/${S.id}/inyectar`, { ...p, fuera: fueraIds(), plan: plan() });
  if (g !== gen) return;
  log.push({ i: r.i, clave: clave(p), ...p, enc: r.encendidas, tokens: r.tokens, hueco: r.hueco, fuera: false, deLista });
  caminos = r.caminos; AN = null;
  const ini = p.patron.indexOf("{x}");
  $("actual").replaceChildren(h("small", {}, p.faceta),
    ini < 0 ? p.patron : p.patron.slice(0, ini), h("mark", {}, p.x), ini < 0 ? "" : p.patron.slice(ini + 3));
  pintaRegistro(); refresca(); vista.destello(r.encendidas);
  const total = log.length + cola.length;
  $("barra").value = log.length / total;
  estado(`${log.length} de ${total} · enciende ${nf(r.encendidas.length)} neuronas`);
}

async function corre() {
  if (corriendo) { corriendo = false; botones(); return; }
  try {
    if (!cola.length && !await prepara()) return;
    if (!cola.length) { await remata(); return; }
    corriendo = true; botones();
    const g = gen;
    while (cola.length && corriendo && g === gen) {
      await inyecta(cola.shift());
      if (cola.length) await espera(+$("vel").value * 1000);
    }
    if (g !== gen) return;
    const fin = !cola.length;
    corriendo = false; botones();
    if (fin) await remata();
  } catch (e) { falla(e); }
}
async function paso() {
  try {
    if (!cola.length && !await prepara()) return;
    if (cola.length) { ocupado = true; botones(); await inyecta(cola.shift()); ocupado = false; botones(); }
    if (!cola.length) await remata();
  } catch (e) { falla(e); }
}

/** Azar, umbral automático, zona, caminos y validación. */
async function remata() {
  const act = log.filter(l => !l.fuera);
  if (act.length < 2) { estado("Hacen falta al menos 2 prompts para buscar la intersección"); return; }
  const g = gen;
  ocupado = true; botones(); estado("Comparando con el azar (100 barajados)…");
  AZ = await api(`sesion/${S.id}/azar`, { fuera: fueraIds() });
  if (g !== gen) return;
  umbral = AZ.umbral_auto ?? 0.3;
  await analiza();
  VA = await api(`sesion/${S.id}/validar`, { fuera: fueraIds() }).catch(e => ({ error: e.message }));
  if (g !== gen) return;
  ocupado = false; botones(); pintaResultados(); estado(`${act.length} prompts en la intersección`);
}
async function analiza() {
  const g = gen;
  const r = await api(`sesion/${S.id}/analizar`, { umbral, fuera: fueraIds() });
  if (g !== gen) return;
  AN = r; caminos = AN.caminos;
  if (elegida != null && !AN.neuronas.some(n => n.n === elegida)) elegida = null;
  refresca(); pintaResultados();
}

function botones() {
  $("play").textContent = corriendo ? "Pausa" : log.length && cola.length ? "Continuar" : log.length ? "Inyectar lo nuevo" : "Inyectar lista";
  $("play").disabled = ocupado;
  for (const b of ["paso", "auto", "bateria"]) $(b).disabled = ocupado || corriendo;
  $("reset").disabled = ocupado;
}
$("play").onclick = corre;
$("paso").onclick = paso;
$("reset").onclick = () => reinicia().catch(falla);
$("modelo").onchange = () => { avisaIdioma(); reinicia().catch(falla); };
$("vel").oninput = e => { $("velo").textContent = nf(+e.target.value, 2) + " s"; };
$("rapido").onsubmit = async e => {
  e.preventDefault();
  const x = $("rtxt").value.trim();
  if (!x || ocupado || corriendo) return;
  try {
    const pend = cola;
    if (!firma && !await prepara()) return;
    if (!log.length && cola.length) cola = pend;      // calibrado sin lanzar la lista
    ocupado = true; botones();
    await inyecta({ patron: "{x}", x, faceta: $("rfac").value }, false);
    ocupado = false; botones(); $("rtxt").value = "";
    if (!cola.length) await remata();
  } catch (err) { falla(err); }
};

/* cobertura acumulada, calculada aquí para poder quitar y poner prompts al instante */
function refresca() {
  if (!S) return;
  const pl = plan(), F = Object.keys(pl).length || 1;
  const cov = new Float32Array(S.n_capas * S.d_mlp);
  let max = 0;
  for (const l of log) if (!l.fuera) {
    const w = 1 / (F * pl[l.faceta]);
    for (const n of l.enc) { cov[n] += w; if (cov[n] > max) max = cov[n]; }
  }
  $("lmax").textContent = max ? pct(max) : "máx.";
  vista.datos(cov, max, AN ? umbral : Math.max(0.15, max * 0.5), caminos, log.filter(l => !l.fuera).length);
  vista.elige(elegida);
}

function pintaRegistro() {
  $("nreg").textContent = log.length ? `(${log.length})` : "";
  $("registro").replaceChildren(...log.map(l => h("li", { class: l.fuera ? "fuera" : "" },
    h("input", { type: "checkbox", checked: !l.fuera, "aria-label": "Incluir: " + l.x, onchange: async e => {
      l.fuera = !e.target.checked;
      pintaRegistro(); refresca();
      if (cola.length || corriendo || ocupado) return;
      try { await remata(); } catch (err) { falla(err); }
    } }),
    h("span", {}, h("small", {}, l.faceta), l.patron.replace("{x}", l.x)),
    h("span", { class: "num" }, nf(l.enc.length)))));
}

/* ============================================================ resultados */
function avisaIdioma() {
  const m = $("modelo").value, es = P?.idioma === "es";
  return es && m.includes("gpt2") ? "Plantilla en español con un modelo GPT-2, que casi no ha visto español: la señal será muy débil. Usa Qwen o la plantilla en inglés." : "";
}
function pintaResultados() {
  if (!AZ || !AN) return;
  $("vacio").hidden = true; $("res").hidden = false;
  $("zn").textContent = nf(AN.total);
  const k = AZ.rejilla.findIndex(t => Math.abs(t - umbral) < 0.01);
  const a = AZ.media[k] ?? 0;
  $("zazar").textContent = AN.total
    ? `Por azar saldrían ${a < 1 ? nf(a, 2) : nf(a)}: ${a / AN.total <= 0.1 ? "muy por encima del azar" : "demasiado parecido al azar"} (${nf(Math.min(100, 100 * a / AN.total), a / AN.total < 0.1 ? 1 : 0)} % de falsas esperadas).`
    : "Ninguna neurona llega a esta coincidencia.";
  $("umbral").value = umbral;
  $("umbral").setAttribute("aria-valuetext", pct(umbral));
  $("umbralo").textContent = pct(umbral);
  pintaCurva();

  const av = [];
  if (avisaIdioma()) av.push(avisaIdioma());
  if (AZ.umbral_auto == null) av.push("No hay intersección que se distinga del azar. Prueba con más variantes por faceta o con un modelo mayor.");
  if (AN.trozos.length) av.push("Trozos de palabra repetidos en tu dominio: " + AN.trozos.slice(0, 5).map(([w, v]) => `«${w}» (${pct(v)})`).join(", ") + ". Parte de la zona puede responder al trozo y no al concepto. Varía el vocabulario.");
  const lex = AN.neuronas.filter(n => n.lexica).length;
  if (lex > AN.neuronas.length * 0.3) av.push(`${lex} de ${AN.neuronas.length} neuronas saltan casi siempre con el mismo trozo de palabra.`);
  if (AN.total > AN.mostradas) av.push(`Se muestran las ${AN.mostradas} neuronas con más coincidencia de ${nf(AN.total)}.`);
  $("avisos").replaceChildren(...av.map(t => h("p", {}, t)));

  $("inferido").replaceChildren(...AN.dominio_inferido.map(t => h("span", {}, t)));
  $("val").replaceChildren(...(!VA ? [] : VA.error ? [h("p", { class: "ayuda" }, VA.error)] : [
    med("Media", VA.auc, nf(VA.auc, 2)),
    ...VA.facetas.map(f => med(f.faceta, f.auc, nf(f.auc, 2), true))]));

  const L = n => `${Math.floor(n / S.d_mlp)} #${n % S.d_mlp}`;
  $("nc").textContent = `(${AN.caminos.length})`;
  $("caminos").replaceChildren(...AN.caminos.slice(0, 80).map(c => h("li", {},
    h("button", { title: `fuerza z = ${nf(c.z, 1)}`, onclick: () => elige(c.de) },
      h("span", {}, `${L(c.de)} → ${L(c.a)}`), h("span", {}, `${c.co}/${log.filter(l => !l.fuera).length}`)))));
  if (!AN.caminos.length) $("caminos").append(h("li", { class: "ayuda" }, "Ningún camino supera el azar con esta zona."));

  $("nn").textContent = `(${nf(AN.mostradas)})`;
  $("neuronas").replaceChildren(...AN.neuronas.map(n => h("tr", { "data-n": n.n, "aria-selected": String(n.n === elegida), tabindex: "0",
    onclick: () => elige(n.n), onkeydown: e => { if (e.key === "Enter") elige(n.n); } },
    h("td", {}, `${n.capa} · ${n.idx}`, n.lexica ? h("em", {}, "léxica") : null), h("td", {}, pct(n.cob)),
    h("td", {}, n.salta_con.join(" ")), h("td", {}, n.empuja.join(" ")))));
}
const med = (txt, v, num, gris) => h("div", { class: "med" + (gris ? " gris" : "") }, h("span", {}, txt),
  h("i", {}, h("b", { style: `width:${Math.round(v * 100)}%` })), h("span", {}, num));

function elige(n) {
  elegida = elegida === n ? null : n;
  for (const tr of $("neuronas").children) tr.setAttribute("aria-selected", String(+tr.dataset.n === elegida));
  vista.elige(elegida);
}

/* curva real / azar (escala logarítmica) */
function pintaCurva() {
  const W = 340, H = 150, m = { l: 36, r: 44, t: 8, b: 24 };
  const R = AZ.rejilla, tope = Math.max(10, ...AZ.reales);
  const x = t => m.l + (t - R[0]) / (R[R.length - 1] - R[0]) * (W - m.l - m.r);
  const y = v => m.t + (1 - Math.log10(1 + v) / Math.log10(1 + tope)) * (H - m.t - m.b);
  const linea = vs => vs.map((v, k) => (k ? "L" : "M") + x(R[k]).toFixed(1) + " " + y(v).toFixed(1)).join("");
  const ns = "http://www.w3.org/2000/svg";
  const s = (t, o, txt) => { const e = document.createElementNS(ns, t); for (const k in o) e.setAttribute(k, o[k]); if (txt) e.textContent = txt; return e; };
  const svg = s("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": "Neuronas por encima de cada coincidencia mínima: reales frente a azar" });
  for (let v = 1; v <= tope; v *= 10) svg.append(
    s("line", { x1: m.l, x2: W - m.r, y1: y(v), y2: y(v), stroke: "#24282d" }),
    s("text", { x: m.l - 6, y: y(v) + 4, "text-anchor": "end" }, nf(v)));
  for (const t of [0.1, 0.5, 1]) svg.append(s("text", { x: x(t), y: H - 6, "text-anchor": t === 0.1 ? "start" : "middle" }, pct(t)));
  svg.append(s("line", { x1: x(umbral), x2: x(umbral), y1: m.t, y2: H - m.b, stroke: "#eceae6", "stroke-dasharray": "2 3" }));
  svg.append(s("path", { d: linea(AZ.media), fill: "none", stroke: "#908e88", "stroke-width": 2, "stroke-linejoin": "round" }));
  svg.append(s("path", { d: linea(AZ.reales), fill: "none", stroke: "#f0743a", "stroke-width": 2, "stroke-linejoin": "round" }));
  // etiquetas directas donde las dos curvas están más separadas
  let kk = 0, sep = -1; R.forEach((t, k) => { const d = y(AZ.media[k]) - y(AZ.reales[k]); if (d > sep) { sep = d; kk = k; } });
  svg.append(s("text", { x: x(R[kk]) + 6, y: y(AZ.reales[kk]) - 5, style: "fill:#eceae6" }, "real"),
    s("text", { x: x(R[kk]) - 10, y: y(AZ.media[kk]) - 12, "text-anchor": "end" }, "azar"));
  const tip = h("div", { class: "tip", hidden: true });
  const guia = s("line", { y1: m.t, y2: H - m.b, stroke: "#908e88", visibility: "hidden" });
  svg.append(guia);
  svg.addEventListener("pointermove", e => {
    const b = svg.getBoundingClientRect(), px = (e.clientX - b.left) / b.width * W;
    let k = 0; R.forEach((t, j) => { if (Math.abs(x(t) - px) < Math.abs(x(R[k]) - px)) k = j; });
    guia.setAttribute("x1", x(R[k])); guia.setAttribute("x2", x(R[k])); guia.setAttribute("visibility", "visible");
    tip.hidden = false;
    tip.textContent = `≥ ${pct(R[k])}: ${nf(AZ.reales[k])} reales, ${nf(AZ.media[k], AZ.media[k] < 1 ? 2 : 0)} por azar`;
    tip.style.left = Math.max(0, Math.min(b.width - tip.offsetWidth, x(R[k]) / W * b.width - tip.offsetWidth / 2)) + "px";
  });
  svg.addEventListener("pointerleave", () => { tip.hidden = true; guia.setAttribute("visibility", "hidden"); });
  $("curva").replaceChildren(svg, tip);
}
let tUmbral;
$("umbral").oninput = e => {
  umbral = Math.round(+e.target.value * 100) / 100;
  $("umbralo").textContent = pct(umbral); e.target.setAttribute("aria-valuetext", pct(umbral));
  clearTimeout(tUmbral); tUmbral = setTimeout(() => analiza().catch(falla), 160);
};
$("auto").onclick = () => { umbral = AZ?.umbral_auto ?? 0.3; analiza().catch(falla); };

/* probar frases */
const zonaIds = () => AN.neuronas.map(n => n.n);
$("probar").onsubmit = async e => {
  e.preventDefault();
  const t = $("ptxt").value.trim();
  if (!t || !AN) return;
  try {
    const r = await api(`sesion/${S.id}/probar`, { prompt: t, zona: zonaIds() });
    vista.destello(r.encendidas);
    $("pres").replaceChildren(h("h3", {}, "Parte de la zona que enciende"), med(t, r.fraccion, pct(r.fraccion)));
  } catch (err) { falla(err); }
};
$("bateria").onclick = async () => {
  if (!AN) return;
  const pr = P.pruebas || {};
  const out = [];
  try {
    for (const [campo, tit] of [["dentro", "Del dominio"], ["fuera", "De fuera"]]) {
      if (!(pr[campo] || []).length) continue;
      out.push(h("h3", {}, tit));
      for (const t of pr[campo]) {
        const r = await api(`sesion/${S.id}/probar`, { prompt: t, zona: zonaIds() });
        out.push(med(t, r.fraccion, pct(r.fraccion), campo === "fuera"));
      }
    }
    $("pres").replaceChildren(...(out.length ? out : [h("p", { class: "ayuda" }, "La plantilla no tiene frases de prueba.")]));
  } catch (err) { falla(err); }
};

/* exportar */
function baja(nombre, datos, tipo) {
  const a = h("a", { href: tipo ? URL.createObjectURL(new Blob([datos], { type: tipo })) : datos, download: nombre });
  a.click(); if (tipo) setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
const fichero = ext => `${(P.dominio || "dominio").replace(/[^\w-]+/g, "_")}_${S.modelo.split("/").pop()}.${ext}`;
$("x-csv").onclick = () => {
  const q = v => `"${String(v).replace(/"/g, '""')}"`;
  baja(fichero("csv"), "﻿" + [["capa", "neurona", "cobertura", "delta", "lexica", "salta_con", "empuja"].join(";"),
    ...AN.neuronas.map(n => [n.capa, n.idx, n.cob, n.delta, n.lexica, q(n.salta_con.join(" ")), q(n.empuja.join(" "))].join(";"))].join("\n"), "text/csv");
};
$("x-json").onclick = () => baja(fichero("json"), JSON.stringify({ modelo: S.modelo, umbral, plantilla: P, azar: AZ, zona: AN, validacion: VA,
  prompts: log.map(({ faceta, patron, x, fuera, enc }) => ({ faceta, prompt: patron.replace("{x}", x), incluido: !fuera, encendidas: enc.length })) }, null, 1), "application/json");
$("x-png").onclick = () => baja(fichero("png"), vista.png());

/* ============================================================ red en 3D */
const vista = (() => {
  if (!window.THREE) { $("estado").textContent = "Falta three.min.js"; return { construye() {}, datos() {}, destello() {}, elige() {}, png() {} }; }
  const T = THREE, caja = $("lienzo"), SPAN = 190, RAD = 34, GA = 2.399963;
  const ren = new T.WebGLRenderer({ antialias: true });
  ren.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
  ren.setClearColor(0x0c0d0f, 1);
  caja.append(ren.domElement);
  const esc = new T.Scene(), cam = new T.PerspectiveCamera(42, 1, 1, 3000), red = new T.Group();
  esc.add(red);

  const RAMPA = `vec3 rampa(float t){
    vec3 a=vec3(.290,.141,.075),b=vec3(.561,.247,.106),c=vec3(.886,.384,.169),d=vec3(1.,.604,.388),e=vec3(1.,.902,.816);
    t=clamp(t,0.,1.)*4.; return t<1.?mix(a,b,t):t<2.?mix(b,c,t-1.):t<3.?mix(c,d,t-2.):mix(d,e,t-3.);}`;
  const U = { uMax: { value: 0.4 }, uCentro: { value: 1 }, uSolo: { value: 0 }, uUmb: { value: 0.3 }, uPR: { value: ren.getPixelRatio() },
    uAlto: { value: 800 }, uT: { value: 0 }, uRes: { value: new T.Vector2(1, 1) } };
  const matPts = new T.ShaderMaterial({ uniforms: U, transparent: true, depthWrite: false, depthTest: false, blending: T.AdditiveBlending,
    vertexShader: `attribute vec3 base; attribute float cov; attribute float luz;
      uniform float uMax,uCentro,uSolo,uUmb,uPR,uAlto; varying float vT,vL,vA;
      void main(){ float t=clamp(cov/uMax,0.,1.);
        float r=base.y*(1.-uCentro*.93*pow(t,.6));
        vec4 mv=modelViewMatrix*vec4(base.x,r*cos(base.z),r*sin(base.z),1.);
        gl_Position=projectionMatrix*mv; vT=t; vL=luz;
        float zona=step(uUmb-.0001,cov);
        vA=(cov>0.?.10+.9*t*t:.07)*mix(1.,zona,uSolo);
        float px=(cov>0.?.55+2.7*t*t:.42)+luz*.8;
        gl_PointSize=max(1.,px*uAlto/-mv.z)*uPR; }`,
    fragmentShader: `${RAMPA} varying float vT,vL,vA; void main(){
        float d=length(gl_PointCoord-.5)*2.; if(d>1.) discard; float s=1.-smoothstep(.35,1.,d);
        vec3 c=vT>0.?rampa(vT):vec3(.42,.44,.48); c=mix(c,vec3(.29,.59,.94),vL*(1.-.6*vT));
        gl_FragColor=vec4(c,max(vA,vL*.55)*s); }` });
  const matLin = new T.ShaderMaterial({ uniforms: U, transparent: true, depthWrite: false, depthTest: false, blending: T.AdditiveBlending, side: T.DoubleSide,
    vertexShader: `attribute vec3 p1; attribute vec2 k; attribute float f,w; uniform vec2 uRes; varying float vF,vK;
      void main(){ vec4 a=projectionMatrix*modelViewMatrix*vec4(position,1.),b=projectionMatrix*modelViewMatrix*vec4(p1,1.);
        vec2 d=(b.xy/b.w-a.xy/a.w)*uRes; d=d/max(length(d),.001); vec4 c=mix(a,b,k.x);
        c.xy+=vec2(-d.y,d.x)*k.y*w/uRes*c.w; gl_Position=c; vF=f; vK=k.x; }`,
    fragmentShader: `${RAMPA} varying float vF,vK; void main(){ if(vF<0.) discard; gl_FragColor=vec4(rampa(.25+.75*vF),.12+.6*vF*vF); }` });
  const matPul = new T.ShaderMaterial({ uniforms: U, transparent: true, depthWrite: false, depthTest: false, blending: T.AdditiveBlending,
    vertexShader: `attribute vec3 p1; attribute float f,fase; uniform float uT,uPR,uAlto; varying float vF;
      void main(){ vec4 mv=modelViewMatrix*vec4(mix(position,p1,fract(uT*.35+fase)),1.); gl_Position=projectionMatrix*mv; vF=f;
        gl_PointSize=(f<0.?0.:.8+1.1*f)*uAlto/-mv.z*uPR; }`,
    fragmentShader: `${RAMPA} varying float vF; void main(){ float d=length(gl_PointCoord-.5)*2.; if(d>1.||vF<0.) discard;
        gl_FragColor=vec4(rampa(.5+.5*vF),(1.-smoothstep(.2,1.,d))*(.35+.65*vF)); }` });

  let nL = 0, D = 0, N = 0, base, meta, cov, luz, geo, pts = null, lin = null, pul = null, anillos = null, halo = null;
  let edges = [], nProm = 1, uMeta = 0.4, quieta = true, sel = null, tam = { w: 1, h: 1 };

  function tira(o) { if (o) { red.remove(o); o.geometry.dispose(); } return null; }
  function construye(l, d) {
    nL = l; D = d; N = l * d;
    pts = tira(pts); lin = tira(lin); pul = tira(pul); anillos = tira(anillos); halo = tira(halo); edges = []; sel = null;
    base = new Float32Array(N * 3); meta = new Float32Array(N); cov = new Float32Array(N); luz = new Float32Array(N);
    for (let L = 0, n = 0; L < l; L++) {
      const x = (l > 1 ? L / (l - 1) - 0.5 : 0) * SPAN;
      for (let i = 0; i < d; i++, n++) { base[n * 3] = x; base[n * 3 + 1] = Math.sqrt((i + 0.5) / d) * RAD; base[n * 3 + 2] = i * GA; }
    }
    geo = new T.BufferGeometry();
    geo.setAttribute("position", new T.BufferAttribute(base, 3));
    geo.setAttribute("base", new T.BufferAttribute(base, 3));
    geo.setAttribute("cov", new T.BufferAttribute(cov, 1).setUsage(T.DynamicDrawUsage));
    geo.setAttribute("luz", new T.BufferAttribute(luz, 1).setUsage(T.DynamicDrawUsage));
    pts = new T.Points(geo, matPts); pts.frustumCulled = false; red.add(pts);
    const a = [];
    for (let L = 0; L < l; L++) for (let s = 0; s < 64; s++) for (const q of [s, s + 1]) {
      const g = q / 64 * Math.PI * 2; a.push((l > 1 ? L / (l - 1) - 0.5 : 0) * SPAN, RAD * 1.03 * Math.cos(g), RAD * 1.03 * Math.sin(g)); }
    const ga = new T.BufferGeometry(); ga.setAttribute("position", new T.Float32BufferAttribute(a, 3));
    anillos = new T.LineSegments(ga, new T.LineBasicMaterial({ color: 0x9aa0a8, transparent: true, opacity: 0.1, depthWrite: false }));
    red.add(anillos);
    const et = $("etiquetas"); et.replaceChildren();
    const cada = Math.max(1, Math.round(l / 6));
    for (let L = 0; L < l; L += cada) { const s = h("span", {}, (L === 0 ? "capa " : "") + L); s._x = (l > 1 ? L / (l - 1) - 0.5 : 0) * SPAN; et.append(s); }
    talla();
  }
  function pos(n, out) {
    const t = Math.min(1, cov[n] / U.uMax.value), r = base[n * 3 + 1] * (1 - U.uCentro.value * 0.93 * Math.pow(t, 0.6)), a = base[n * 3 + 2];
    return out.set(base[n * 3], r * Math.cos(a), r * Math.sin(a));
  }
  function datos(c, max, umb, cam2, prompts) {
    if (!geo) return;
    meta = c; uMeta = Math.max(0.4, max); U.uUmb.value = umb; nProm = Math.max(1, prompts); quieta = false;
    edges = cam2 || [];
    lin = tira(lin); pul = tira(pul);
    if (!edges.length) return;
    const E = edges.length, tope = Math.max(...edges.map(e => e.co));
    const mk = n => new Float32Array(n);
    const g = new T.BufferGeometry(), idx = [];
    const k = mk(E * 8), w = mk(E * 4);
    edges.forEach((e, i) => {
      e.f = e.co / tope;
      [[0, -1], [0, 1], [1, -1], [1, 1]].forEach(([u, v], j) => { k[i * 8 + j * 2] = u; k[i * 8 + j * 2 + 1] = v; w[i * 4 + j] = 1 + 2.6 * e.f * e.f; });
      idx.push(i * 4, i * 4 + 1, i * 4 + 2, i * 4 + 2, i * 4 + 1, i * 4 + 3);
    });
    g.setIndex(idx);
    g.setAttribute("position", new T.BufferAttribute(mk(E * 12), 3)); g.setAttribute("p1", new T.BufferAttribute(mk(E * 12), 3));
    g.setAttribute("k", new T.BufferAttribute(k, 2)); g.setAttribute("w", new T.BufferAttribute(w, 1));
    g.setAttribute("f", new T.BufferAttribute(mk(E * 4), 1));
    lin = new T.Mesh(g, matLin); lin.frustumCulled = false; red.add(lin);
    const gp = new T.BufferGeometry(), fase = mk(E); for (let i = 0; i < E; i++) fase[i] = (i * 0.618) % 1;
    gp.setAttribute("position", new T.BufferAttribute(mk(E * 3), 3)); gp.setAttribute("p1", new T.BufferAttribute(mk(E * 3), 3));
    gp.setAttribute("f", new T.BufferAttribute(mk(E), 1)); gp.setAttribute("fase", new T.BufferAttribute(fase, 1));
    pul = new T.Points(gp, matPul); pul.frustumCulled = false; red.add(pul);
    colocaCaminos();
  }
  const A = new T.Vector3(), B = new T.Vector3();
  function colocaCaminos() {
    if (!lin) return;
    const g = lin.geometry.attributes, p = pul.geometry.attributes;
    edges.forEach((e, i) => {
      pos(e.de, A); pos(e.a, B);
      const f = sel == null || e.de === sel || e.a === sel ? e.f : -1;
      for (let j = 0; j < 4; j++) { A.toArray(g.position.array, (i * 4 + j) * 3); B.toArray(g.p1.array, (i * 4 + j) * 3); g.f.array[i * 4 + j] = f; }
      A.toArray(p.position.array, i * 3); B.toArray(p.p1.array, i * 3); p.f.array[i] = f;
    });
    for (const x of [g.position, g.p1, g.f, p.position, p.p1, p.f]) x.needsUpdate = true;
    lin.visible = $("m-caminos").checked; pul.visible = lin.visible && !QUIETO;
  }
  function destello(ids) { if (!geo) return; for (const n of ids) luz[n] = 1; quieta = false; }
  function elige(n) { sel = n; quieta = false; }

  /* cámara: la red siempre de lado, con un vaivén suave */
  let th = 1.35, ph = 1.28, zoom = 1, vaiven = 0, drag = false, lx = 0, ly = 0;
  const cv = ren.domElement;
  cv.addEventListener("pointerdown", e => { drag = true; lx = e.clientX; ly = e.clientY; cv.setPointerCapture(e.pointerId); $("globo").hidden = true; });
  cv.addEventListener("pointermove", e => {
    if (drag) { th -= (e.clientX - lx) * 0.006; ph = Math.max(0.2, Math.min(2.94, ph - (e.clientY - ly) * 0.006)); lx = e.clientX; ly = e.clientY; }
    else globo(e);
  });
  cv.addEventListener("pointerup", () => { drag = false; });
  cv.addEventListener("pointerleave", () => { $("globo").hidden = true; });
  cv.addEventListener("wheel", e => { e.preventDefault(); zoom = Math.max(0.35, Math.min(2.2, zoom * Math.exp(e.deltaY * 0.0011))); }, { passive: false });
  cv.addEventListener("dblclick", () => { th = 1.35; ph = 1.28; zoom = 1; });
  function cerca(e) {
    if (!AN || !geo) return null;
    const b = cv.getBoundingClientRect(), mx = e.clientX - b.left, my = e.clientY - b.top;
    let mejor = null, dm = 13;
    for (const n of AN.neuronas) {
      pos(n.n, A).project(cam);
      const d = Math.hypot((A.x + 1) / 2 * b.width - mx, (1 - A.y) / 2 * b.height - my);
      if (d < dm) { dm = d; mejor = n; }
    }
    return mejor && { n: mejor, mx, my };
  }
  function globo(e) {
    const c = cerca(e), g = $("globo");
    cv.style.cursor = c ? "pointer" : "";
    if (!c) { g.hidden = true; return; }
    g.replaceChildren(h("b", {}, `capa ${c.n.capa} · #${c.n.idx}`), h("div", {}, "coincide " + pct(c.n.cob)),
      h("div", {}, "salta con: " + c.n.salta_con.join(", ")), h("div", {}, "empuja a: " + c.n.empuja.join(", ")));
    g.hidden = false;
    g.style.left = Math.min(c.mx + 14, tam.w - g.offsetWidth - 8) + "px"; g.style.top = Math.min(c.my + 14, tam.h - g.offsetHeight - 8) + "px";
  }
  cv.addEventListener("click", e => { const c = cerca(e); if (c) window.eligeNeurona(c.n.n); });

  function talla() {
    tam = { w: caja.clientWidth || 1, h: caja.clientHeight || 1 };
    ren.setSize(tam.w, tam.h); cam.aspect = tam.w / tam.h; cam.updateProjectionMatrix();
    U.uRes.value.set(tam.w, tam.h); U.uAlto.value = tam.h;
  }
  new ResizeObserver(talla).observe(caja);
  function camara() {
    const v = Math.tan(cam.fov * Math.PI / 360), R = Math.max((SPAN / 2 + 14) / (v * cam.aspect) + RAD * 0.6, RAD * 1.9 / v) * zoom;
    const t = th + Math.sin(vaiven) * 0.28;
    cam.position.set(R * Math.sin(ph) * Math.cos(t), R * Math.cos(ph) + 2, R * Math.sin(ph) * Math.sin(t));
    cam.lookAt(0, -6 * zoom, 0); cam.updateMatrixWorld();
  }
  let antes = performance.now();
  function cuadro(ahora) {
    const dt = Math.min(0.05, (ahora - antes) / 1000); antes = ahora;
    if ($("m-girar").checked && !drag && !QUIETO) vaiven += dt * 0.22;
    U.uT.value += dt;
    const objC = $("m-centro").checked ? 1 : 0;
    U.uSolo.value = $("m-solo").checked ? 1 : 0;
    if (geo && (!quieta || Math.abs(U.uCentro.value - objC) > 0.002)) {
      const q = QUIETO ? 1 : 1 - Math.exp(-dt * 5), f = Math.exp(-dt * 1.5);
      let mueve = 0;
      for (let n = 0; n < N; n++) {
        const d = meta[n] - cov[n];
        if (d !== 0) { if (d < 0.0005 && d > -0.0005) cov[n] = meta[n]; else { cov[n] += d * q; mueve = 1; } }
        if (luz[n] > 0) { luz[n] = luz[n] < 0.02 ? 0 : luz[n] * f; mueve = 1; }
      }
      U.uCentro.value += (objC - U.uCentro.value) * q;
      U.uMax.value += (uMeta - U.uMax.value) * q;
      geo.attributes.cov.needsUpdate = true; geo.attributes.luz.needsUpdate = true;
      colocaCaminos();
      quieta = !mueve && Math.abs(U.uMax.value - uMeta) < 0.002;
    }
    if (lin) { lin.visible = $("m-caminos").checked; pul.visible = lin.visible && !QUIETO; }
    if (sel != null && geo) {
      if (!halo) { const g = new T.BufferGeometry(); g.setAttribute("position", new T.Float32BufferAttribute([0, 0, 0], 3));
        halo = new T.Points(g, new T.PointsMaterial({ size: 22 * U.uPR.value, sizeAttenuation: false, map: aro(), transparent: true, depthTest: false })); halo.frustumCulled = false; red.add(halo); }
      pos(sel, A).toArray(halo.geometry.attributes.position.array); halo.geometry.attributes.position.needsUpdate = true; halo.visible = true;
    } else if (halo) halo.visible = false;
    camara();
    ren.render(esc, cam);
    for (const s of $("etiquetas").children) {
      A.set(s._x, -RAD * 1.2, 0).project(cam);
      s.style.left = (A.x + 1) / 2 * tam.w + "px"; s.style.top = (1 - A.y) / 2 * tam.h + "px";
    }
    requestAnimationFrame(cuadro);
  }
  function aro() { const c = document.createElement("canvas"); c.width = c.height = 64; const g = c.getContext("2d");
    g.strokeStyle = "#fff"; g.lineWidth = 5; g.beginPath(); g.arc(32, 32, 26, 0, 7); g.stroke(); return new T.CanvasTexture(c); }
  talla(); requestAnimationFrame(cuadro);
  return { construye, datos, destello, elige, png() { camara(); ren.render(esc, cam); return cv.toDataURL("image/png"); } };
})();
window.eligeNeurona = n => { elige(n); document.querySelector(`#neuronas tr[data-n="${n}"]`)?.scrollIntoView({ block: "nearest" }); };

/* ============================================================ arranque */
(async () => {
  $("vel").dispatchEvent(new Event("input"));
  try {
    const m = await api("modelos");
    $("modelo").replaceChildren(...m.modelos.map(x => h("option", { value: x.id }, `${x.nombre} (${x.nota})`)));
    $("disp").textContent = m.gpu ? "En tu " + m.gpu : "En CPU: irá más lento";
    await cargaListaPlantillas("dentistas");
    await cargaPlantilla($("plantilla").value);
    await abreSesion();
  } catch (e) { falla(e); }
})();
