"use strict";
/* Box en vivo: lo que escribes o dices entra en el modelo y se ve qué se enciende. Cálculos en vivo.py y voz.py */

const $ = id => document.getElementById(id);
const nf = (v, d = 0) => new Intl.NumberFormat("es", { minimumFractionDigits: d, maximumFractionDigits: d }).format(v);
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
function estado(t, error = false) { $("estado").textContent = t; $("estado").classList.toggle("error", error); }
async function api(ruta, cuerpo, senal) {
  const r = await fetch("/api/" + ruta, cuerpo === undefined ? { signal: senal } : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(cuerpo), signal: senal });
  const d = await r.json().catch(() => ({ error: "el servidor respondió " + r.status }));
  if (!r.ok) throw new Error(d.error || "el servidor respondió " + r.status);
  return d;
}

/* ============================================================ estado */
let MODELO = null, MODELOS = [], GEO = null;
let EST = {};                     // neurona -> σ o "media"
let ULTIMO = null, Z = new Map(); // último análisis y z de cada neurona encendida
let parcial = "", generado = "";
const red = Red3D($("lienzo"), { etiquetas: $("etiquetas"), alPulsar: c => { if (c) elige(c.n); }, alPasar: globo,
  desvio: () => { const f = $("ficha"); return f && !f.hidden && innerWidth > 900 ? (f.offsetWidth + 20) / $("quirofano").clientWidth : 0; } });

/* ============================================================ análisis en directo */
let ctrl = null, temporizador = null, pendiente = false;
const textoActual = () => ($("texto").value + (parcial ? " " + parcial : "")).trim();
function programa(ms = 140) { clearTimeout(temporizador); temporizador = setTimeout(analiza, ms); }
async function analiza() {
  const t = textoActual();
  if (!t || GEN) { if (!t) pintaPalabras(null); return; }
  ctrl?.abort(); ctrl = new AbortController();
  const t0 = performance.now();
  try {
    const r = await api("vivo/analiza", { texto: t, modelo: MODELO, estimulos: EST }, ctrl.signal);
    if (!GEO || GEO.l !== r.n_capas || GEO.d !== r.d_mlp) { GEO = { l: r.n_capas, d: r.d_mlp }; red.construye(r.n_capas, r.d_mlp); paciente(); }
    ULTIMO = r; aplica(r);
    pintaPalabras(r); pintaSorpresas(r.bits_palabra, r.palabras, r.tokens, r.p95_palabra);
    autoEncuadre();
    estado(`${nf(r.encendidas.length)} neuronas fuera de lo normal · ${nf(performance.now() - t0)} ms`);
  } catch (e) { if (e.name !== "AbortError") estado("No se pudo: " + e.message, true); }
}
/** Una medida (de una frase o de un paso al generar) al cerebro y al monitor. */
function aplica(r) {
  Z = new Map(r.encendidas.map((n, k) => [n, r.z[k]]));
  red.enciende(r.encendidas, r.z); red.caminos(r.caminos);
  if (SEL != null) { clearTimeout(tFicha); tFicha = setTimeout(leeFicha, 450); }
  vitales(r); capas(r); espera(r);
  if (SEL != null) pintaSel();
}
$("texto").addEventListener("input", () => { generado = ""; programa(); });

/* ============================================================ monitor */
/*
  Cada medida se da en percentil frente a frases normales y neutras (lo calcula vivo.py).
  "alto" = por encima del 75 % del texto normal; "muy alto" = por encima del 95 %.
  En la confianza es al revés: lo raro es que sea baja.
*/
const MEDIDAS = [
  { id: "incertidumbre", nombre: "Incertidumbre", unidad: "bits", d: 1, bajoMalo: false,
    ay: "Entropía de la palabra siguiente: cuántas opciones ve. 1 bit = duda entre 2; 10 bits = entre unas 1.000. Alta = no sabe qué viene.",
    frase: (v, p) => `Duda entre unas ${nf(Math.max(1, 2 ** v))} palabras. ${comp(p, "más incierto")}`,
    aporta: "si tiene clara la palabra siguiente. Sube en frases abiertas («Me gusta…») y baja en las cerradas («Uno, dos, tres,»)." },
  { id: "confianza", nombre: "Confianza", unidad: "%", d: 0, bajoMalo: true, ver: v => v * 100,
    ay: "Probabilidad que da a su palabra favorita para seguir. Baja = está indeciso.",
    frase: (v, p) => `Su favorita tiene un ${nf(v * 100)} % de probabilidad. ${p < 25 ? `Menos segura que el ${nf(100 - p)} % del texto normal.` : "Dentro de lo normal."}`,
    aporta: "lo mismo visto desde su palabra favorita. Baja = duda. Alta = lo tiene claro (eso no quiere decir que acierte)." },
  { id: "sorpresa", nombre: "Sorpresa de tu última palabra", unidad: "bits", d: 1, bajoMalo: false,
    ay: "Lo poco que esperaba la palabra que acabas de escribir. 1 bit = la esperaba al 50 %; 10 bits = 1 entre 1.000; 20 bits = 1 entre un millón.",
    frase: (v, p) => `La esperaba ${prob(v)}. ${comp(p, "más inesperada")}`,
    aporta: "dónde el texto se sale de lo que espera: una palabra rara, una errata o un giro dan sorpresa alta." },
  { id: "perplejidad", nombre: "Perplejidad del texto", unidad: "", d: 0, bajoMalo: false,
    ay: "La medida clásica de lo raro que le resulta un texto entero: es como si en cada palabra dudara entre N opciones. Texto normal: unas pocas decenas.",
    frase: (v, p) => `Como dudar entre ${nf(v)} opciones por palabra. ${comp(p, "más raro")}`,
    aporta: "lo raro que le resulta el texto entero. Lo disparan las erratas, otro idioma o el sinsentido; al operar, si sube mucho, has estropeado algo." },
  { id: "rareza", nombre: "Actividad fuera de lo normal", unidad: "%", d: 2, bajoMalo: false,
    ay: "% de neuronas que se salen mucho de su comportamiento normal (más de 4 desviaciones típicas) en la última palabra.",
    frase: (v, p) => `${nf(v, 2)} % de las neuronas. ${comp(p, "más agitado")}`,
    aporta: "cuánto se agita el cerebro. Si sube, el texto (o una operación) activa cosas que no son las de siempre." },
];
const comp = (p, que) => p > 75 ? `${que[0].toUpperCase() + que.slice(1)} que el ${nf(Math.min(99.9, p), p > 99 ? 1 : 0)} % del texto normal.` : "Dentro de lo normal.";
const prob = bits => { const x = 2 ** bits; return x < 1.5 ? "casi seguro" : x < 20 ? `como 1 entre ${nf(x)}` : x < 1e6 ? `como 1 entre ${nf(x)}` : "como 1 entre millones"; };
function nivel(m, p) {
  if (m.bajoMalo) return p < 5 ? "muy" : p < 25 ? "alto" : "normal";
  return p > 95 ? "muy" : p > 75 ? "alto" : "normal";
}
const PILL = { normal: "normal", alto: "inusual", muy: "muy inusual" };
function vitales(r) {
  const M = r.medidas || {}, fuera = [], raro = [];
  $("medidas").replaceChildren(...MEDIDAS.filter(m => M[m.id]).map(m => {
    const { v, p } = M[m.id], n = nivel(m, p);
    if (n === "muy") fuera.push(m.nombre.toLowerCase()); else if (n === "alto") raro.push(m.nombre.toLowerCase());
    const bandas = m.bajoMalo ? [["m", 5], ["a", 20], ["n", 75]] : [["n", 75], ["a", 20], ["m", 5]];
    return h("section", { class: "med" },
      h("h2", {}, m.nombre, h("span", { class: "ay", tabindex: "0", "data-ay": m.ay }, "?")),
      h("div", { class: "fila1" }, h("p", { class: "valor" }, nf(m.ver ? m.ver(v) : v, m.d), h("small", {}, m.unidad)), h("span", { class: "pill " + n }, `${PILL[n]} · p${nf(p)}`)),
      h("div", { class: "pista", role: "img", "aria-label": `percentil ${nf(p)} frente a texto normal` }, ...bandas.map(([c, w]) => h("span", { class: c, style: `width:${w}%` })), h("i", { style: `left:${Math.min(99.5, p)}%` })),
      h("p", { class: "frase" }, m.frase(v, p)),
      m.aporta ? h("p", { class: "aporta" }, h("b", {}, "Qué te dice: "), m.aporta) : null);
  }));
  const g = $("global");
  g.classList.toggle("muy", fuera.length > 0); g.classList.toggle("alto", !fuera.length && raro.length > 0);
  $("resumen").textContent = fuera.length ? `Fuera de lo normal: ${fuera.join(", ")}.` : raro.length ? `Algo inusual: ${raro.join(", ")}.` : "Todo dentro de lo normal.";
}
/** Barras de sorpresa por palabra, con la línea del percentil 95 del texto normal. */
function pintaSorpresas(bits, pal, toks, p95) {
  const cont = $("g-sorpresa");
  if (!bits) return;
  const ult = bits.slice(-32), off = bits.length - ult.length, tope = Math.max(p95 * 1.15, ...ult);
  cont.replaceChildren(...ult.map((b, i) => { const w = pal[off + i].map(j => toks[j]).join("").trim();
    return h("span", { class: "bar" + (b > p95 ? " muy" : b > p95 * 0.6 ? " alto" : ""), style: `height:${Math.max(2, 100 * b / tope)}%`, title: `«${w}»: ${nf(b, 1)} bits` }); }),
    h("span", { class: "ref", style: `bottom:${100 * p95 / tope}%` }, h("span", {}, "p95 normal")));
}
function capas(r) {
  const c = r.capas, ref = r.capas_normal || [], tope = Math.max(0.5, ...c, ...ref);
  $("g-capas").replaceChildren(...c.map((v, L) => h("span", { class: "col", title: `capa ${L}: ${nf(v, 2)} % fuera de lo normal (típico: ${nf(ref[L] ?? 0, 2)} %)` },
    h("span", { class: "bar" + (L === r.profundidad ? " top" : ""), style: `height:${Math.max(2, 100 * v / tope)}%` }),
    ref[L] != null ? h("b", { style: `bottom:${100 * ref[L] / tope}%` }) : null)));
  $("prof").textContent = `La capa ${r.profundidad} es la más activa (izquierda: capa 0).`;
}
/* riesgo de inventar */
$("aluc").onclick = async () => {
  const t = textoActual();
  if (!t) { estado("Escribe primero el comienzo de una frase, por ejemplo «La capital de Francia es»"); return; }
  $("aluc").disabled = true; $("aluc-res").replaceChildren(h("p", { class: "ayuda" }, "Pidiéndole 12 respuestas… (la primera vez mide también la referencia, unos segundos más)"));
  try {
    const a = await api("vivo/inseguridad", { texto: t, modelo: MODELO });
    // dos señales: consenso entre las 12 respuestas y lo insegura que es su respuesta favorita
    const rango = { normal: 0, alto: 1, muy: 2 }, c = a.consenso / a.k;
    const porConsenso = c >= 0.6 ? "normal" : c >= 0.35 ? "alto" : "muy";
    const porDuda = a.p > 95 ? "muy" : a.p > 75 ? "alto" : "normal";
    const n = rango[porDuda] > rango[porConsenso] ? porDuda : porConsenso;
    const porque = n === "normal" ? `Casi siempre dice lo mismo («${a.palabra}»): responde con seguridad.`
      : porConsenso !== "normal" ? `Si se lo preguntas varias veces, cada vez dice una cosa distinta: es cuando más se inventa.`
      : "Repite la respuesta, pero duda mucho sobre cómo seguir.";
    $("aluc-res").replaceChildren(
      h("div", { class: "fila1" }, h("p", { class: "valor" }, `${a.consenso}/${a.k}`, h("small", {}, "coinciden")), h("span", { class: "pill " + n }, n === "normal" ? "riesgo bajo" : n === "alto" ? "riesgo medio" : "riesgo alto")),
      h("p", { class: "frase" }, porque),
      h("p", { class: "ayuda" }, `Palabra en la que más coinciden: «${a.palabra || "ninguna"}». Su respuesta favorita: «${a.favorita}». Inseguridad de esa respuesta: ${nf(a.ent, 1)} bits (p${nf(a.p)} del texto normal).`),
      h("details", {}, h("summary", {}, "Ver las 12 respuestas"),
        ...a.respuestas.map(x => h("div", { class: "resp" + (x.coincide ? " si" : "") }, h("span", {}, x.texto), h("span", {}, x.coincide ? "✓" : "")))),
      h("p", { class: "ayuda" }, "Indicador, no detector: mide si se contradice, no si es verdad. Puede repetir siempre lo mismo y estar mal."));
  } catch (e) { $("aluc-res").replaceChildren(h("p", { class: "ayuda" }, "No se pudo: " + e.message)); }
  $("aluc").disabled = false;
};
/* encuadre */
let tEncuadre = null;
function autoEncuadre() {
  clearTimeout(tEncuadre);
  if (!$("auto").checked) return;
  tEncuadre = setTimeout(() => { if (SEL == null && red.zoom > 0.5 && red.quietoDesde > 5000) red.encuadra(); }, 700);
}
$("angulo").onclick = () => red.encuadra();
function espera(r) {
  const visible = t => t.trim() === "" ? (t.includes("\n") ? "⏎ (salto)" : "␣ (espacio)") : t.replace(/\n/g, "⏎");
  const lista = (e, antes) => e.map(o => h("div", { class: "esp" + (antes ? " antes" : "") }, h("span", { title: o.t }, visible(o.t)),
    h("i", {}, h("b", { style: `width:${Math.round(100 * o.p)}%` })), h("span", {}, nf(100 * o.p) + "%")));
  $("espera").replaceChildren(...lista(r.espera),
    ...(r.sin ? [h("p", { class: "ayuda" }, `Sin estimular (cambio: ${nf(r.efecto, 2)} bits):`), ...lista(r.sin, true)] : []));
}
/** Palabras coloreadas por sorpresa: más rojo = menos esperada. */
function pintaPalabras(r) {
  const p = $("palabras");
  if (!r) { p.replaceChildren(); return; }
  const fr = [];
  (r.tokens || []).forEach((t, i) => { const s = (r.bits || [])[i] ?? 0, a = Math.min(1, s / 14);
    fr.push(h("span", { title: `sorpresa ${nf(s, 1)} bits`, style: a > 0.15 ? `background:rgb(255 122 144 / ${(0.08 + 0.45 * a).toFixed(2)})` : "" }, t)); });
  if (generado) fr.push(h("span", { class: "gen" }, generado));
  p.replaceChildren(...fr);
  if (parcial) p.append(h("span", { class: "parcial" }, " …"));
  p.scrollTop = p.scrollHeight;
}

/* ============================================================ cerebros */
function paciente() {
  const m = MODELOS.find(x => x.id === MODELO);
  $("paciente").textContent = m && GEO ? `${m.nombre} · ${GEO.l} capas · ${nf(GEO.l * GEO.d)} neuronas` : "";
  for (const b of $("cerebros").children) b.querySelector(".capas").textContent = b.dataset.id === MODELO && GEO ? `${GEO.l}×${nf(GEO.d)}` : "";
}
function pintaCerebros() {
  $("cerebros").replaceChildren(...MODELOS.map(m => h("button", { class: "cer", role: "radio", "aria-checked": String(m.id === MODELO), "data-id": m.id,
    onclick: () => cambia(m.id) }, h("span", {}, m.nombre), h("span", { class: "capas" }), h("small", {}, m.nota))));
}
async function cambia(id) {
  if (id === MODELO || GEN) return;
  MODELO = id; EST = {}; SEL = null; GEO = null; pintaCerebros(); pintaSel();
  estado("Cambiando de cerebro… (la primera vez lo carga y mide su línea base)");
  try { localStorage.setItem("ns-modelo", id); } catch {}
  await analiza();
}

/* ============================================================ neurona elegida y estímulos */
let SEL = null, INFO = null;
function globo(c, e) {
  const g = $("globo");
  if (!c) { g.hidden = true; return; }
  const z = Z.get(c.n), extra = [];
  if (ACUM && NACUM && ACUM[c.n]) {
    extra.push(h("div", {}, `encendida en ${ACUM[c.n]} de ${NACUM} frases`));
    const cats = Object.keys(ACUMC).filter(k => ACUMC[k].n);
    if (cats.length > 1) extra.push(h("div", { class: "gc" }, ...cats.map(k => h("span", {}, h("i", { style: `background:${colorCat(k)}` }), `${ACUMC[k].cuenta[c.n]}/${ACUMC[k].n}`))));
  }
  g.replaceChildren(h("b", {}, `capa ${Math.floor(c.n / GEO.d)} · #${c.n % GEO.d}`),
    h("div", {}, z != null ? `ahora: z = ${nf(z, 1)} (${z > 0 ? "más" : "menos"} activa de lo normal)` : "ahora: dentro de lo normal"), ...extra,
    h("div", { class: "pista" }, "clic: su ficha · doble clic: ir a ella"));
  g.hidden = false;
  const W = $("quirofano").clientWidth, H = $("quirofano").clientHeight;
  g.style.left = Math.min(c.x + 14, W - g.offsetWidth - 8) + "px"; g.style.top = Math.min(c.y + 14, H - g.offsetHeight - 8) + "px";
}
async function elige(n) {
  if (n == null) { cierraFicha(); return; }
  const nueva = n !== SEL;
  SEL = n; red.marca(n); if (nueva) INFO = null;
  pintaFicha(nueva); pintaSel();
  await leeFicha();
}
function pintaSel() {
  const cont = $("est"), act = Object.entries(EST);
  $("est-ay").hidden = act.length > 0;
  const partes = [];
  if (false) {
    const z = Z.get(SEL), v = typeof EST[SEL] === "number" ? EST[SEL] : 0;
    const val = h("output", {}, (v > 0 ? "+" : "") + nf(v) + " σ");
    const rango = h("input", { type: "range", min: "-40", max: "40", step: "1", value: String(v), "aria-label": "Estímulo en desviaciones típicas",
      oninput: e => { val.textContent = (+e.target.value > 0 ? "+" : "") + e.target.value + " σ"; },
      onchange: e => { const x = +e.target.value; if (x) EST[SEL] = x; else delete EST[SEL]; pintaSel(); analiza(); } });
    partes.push(h("p", { class: "nombre" }, `capa ${Math.floor(SEL / GEO.d)} · #${SEL % GEO.d}`),
      h("p", {}, z != null ? `Ahora: z = ${nf(z, 1)}` : "Ahora: dentro de lo normal"),
      INFO ? h("div", {}, h("p", { class: "ayuda" }, "Empuja a:"), h("p", { class: "chips" }, ...INFO.empuja.map(t => h("span", {}, t)))) : h("p", { class: "ayuda" }, "Leyendo sus pesos…"),
      h("label", {}, "Estimular ", val, rango),
      h("div", { class: "fila" }, h("button", { class: "b fino", onclick: () => { EST[SEL] = "media"; pintaSel(); analiza(); } }, "Silenciar"),
        h("button", { class: "b fino", onclick: () => { delete EST[SEL]; pintaSel(); analiza(); } }, "Soltar")));
  }
  if (act.length) {
    partes.push(h("p", { class: "ayuda" }, `${act.length} estimuladas. Cambio en la predicción: `, h("span", { class: "efecto" }, ULTIMO?.efecto != null ? nf(ULTIMO.efecto, 2) + " bits" : "…")),
      h("div", { class: "lista" }, ...act.map(([n, v]) => h("button", { title: "Quitar", onclick: () => { delete EST[n]; pintaSel(); analiza(); } },
        `capa ${Math.floor(n / GEO.d)} · #${n % GEO.d}  ${v === "media" ? "silenciada" : (v > 0 ? "+" : "") + v + "σ"}  ✕`))),
      h("button", { class: "b fino", onclick: () => { EST = {}; pintaSel(); analiza(); } }, "Quitar todos"),
      h("p", { class: "ayuda" }, "Una neurona sola casi no mueve al modelo: cada idea está repartida entre muchas. Por eso se muestra el cambio en bits."));
  }
  cont.replaceChildren(...partes);
}

/* ============================================================ dejar que siga */
/* Dejar que siga, con ritmo y con hilo temporal: cada palabra que escribe queda guardada con el estado
   del cerebro y de las constantes en ese momento. Pulsando una palabra del hilo se vuelve a ese estado. */
let GEN = null, HILO = [], VIENDO = null;
const RITMOS = { rapido: 0, normal: 500, lento: 1300 };
const espera_ = ms => new Promise(r => setTimeout(r, ms));
const vistaTok = t => t.replace(/\n/g, "⏎") || "·";
function pintaHilo() {
  const act = VIENDO ?? HILO.length - 1, p95 = HILO[0]?.r?.p95_palabra ?? 20;
  $("hilo").hidden = HILO.length < 2;
  $("hilo-pasos").replaceChildren(...HILO.map((p, k) => {
    const b = p.r.bits ?? 0, nv = k && b > p95 ? " muy" : k && b > p95 * 0.6 ? " alto" : "";
    return h("button", { class: "ph" + (k ? "" : " tx") + nv + (k === act ? " act" : ""), "aria-pressed": String(k === act),
      title: k ? `palabra ${k}: «${p.tok}» · sorpresa ${nf(b, 1)} bits` : "tu texto, antes de seguir", onclick: () => ver(k) }, k ? vistaTok(p.tok) : "tu texto");
  }));
  $("hilo-pasos").querySelector(".act")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  $("h-vivo").disabled = VIENDO == null;
}
/** Enseña el paso k del hilo: cerebro, constantes, sorpresas y el texto hasta ahí. */
function muestraPaso(k) {
  const p = HILO[k];
  if (!p) return;
  aplica(p.r);
  pintaSorpresas(p.sorp[0], p.sorp[1], p.sorp[2], HILO[0].r.p95_palabra ?? 20);
  const base = HILO[0].r, toks = HILO.slice(1, k + 1).map(x => x.tok);
  const fr = (base.tokens || []).map((t, i) => { const sb = (base.bits || [])[i] ?? 0, a = Math.min(1, sb / 14);
    return h("span", { style: a > 0.15 ? `background:rgb(255 122 144 / ${(0.08 + 0.45 * a).toFixed(2)})` : "" }, t); });
  toks.forEach((t, i) => fr.push(h("span", { class: "gen" + (i === toks.length - 1 ? " actual" : "") }, t)));
  $("palabras").replaceChildren(...fr);
}
function ver(k) {
  k = Math.max(0, Math.min(HILO.length - 1, k));
  VIENDO = k === HILO.length - 1 && !GEN ? null : k;
  muestraPaso(k); pintaHilo();
  estado(k ? `Viendo la palabra ${k} de ${HILO.length - 1} («${HILO[k].tok.trim()}»): así estaban el cerebro y las constantes al escribirla.` : "Viendo tu texto antes de que siguiera.");
}
$("h-ant").onclick = () => ver((VIENDO ?? HILO.length - 1) - 1);
$("h-sig").onclick = () => ver((VIENDO ?? HILO.length - 1) + 1);
$("h-vivo").onclick = () => { VIENDO = null; muestraPaso(HILO.length - 1); pintaHilo(); estado("En directo."); };
$("texto").addEventListener("input", () => { if (!GEN && HILO.length) { HILO = []; VIENDO = null; pintaHilo(); } });

$("pensar").onclick = async () => {
  if (GEN) { GEN.abort(); return; }
  const t = textoActual();
  if (!t) { estado("Escribe o di algo primero"); return; }
  if (!ULTIMO) await analiza();
  GEN = new AbortController(); $("pensar").textContent = "Parar"; generado = ""; ctrl?.abort();
  const gbits = [...(ULTIMO?.bits_palabra || [])], gpal = (ULTIMO?.palabras || []).map(w => [...w]), gtok = [...(ULTIMO?.tokens || [])];
  HILO = [{ tok: "", r: ULTIMO, sorp: [gbits.slice(), gpal.map(w => [...w]), gtok.slice()] }]; VIENDO = null; pintaHilo();
  const cola = []; let recibiendo = true;
  // lo que llega del servidor se guarda en el hilo y se enseña al ritmo elegido
  const muestra = (async () => {
    while ((recibiendo || cola.length) && GEN && !GEN.signal.aborted) {
      if (!cola.length) { await espera_(25); continue; }
      const p = cola.shift();
      generado += p.token;
      gbits.push(p.bits); gpal.push([gtok.length]); gtok.push(p.token);
      const r = { ...p, tokens: HILO[0].r.tokens, bits: p.bits, p95_palabra: HILO[0].r.p95_palabra };
      HILO.push({ tok: p.token, r, sorp: [gbits.slice(), gpal.map(w => [...w]), gtok.slice()] });
      if (VIENDO == null) { muestraPaso(HILO.length - 1); estado(`Escribiendo: palabra ${p.paso + 1} · ${nf(p.encendidas.length)} neuronas fuera de lo normal`); }
      pintaHilo();
      await espera_(RITMOS[$("ritmo").value] ?? 500);
    }
  })();
  try {
    const r = await fetch("/api/vivo/genera", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ texto: t, modelo: MODELO, estimulos: EST, n: 40, temperatura: 0.7 }), signal: GEN.signal });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || "el servidor respondió " + r.status);
    const rd = r.body.getReader(), dec = new TextDecoder(); let buf = "";
    for (;;) {
      const { value, done } = await rd.read(); if (done) break;
      buf += dec.decode(value, { stream: true }); let i;
      while ((i = buf.indexOf("\n")) >= 0) { const linea = buf.slice(0, i); buf = buf.slice(i + 1); if (linea) cola.push(JSON.parse(linea)); }
    }
    recibiendo = false;
    await muestra;
    estado(`Ha terminado: ${HILO.length - 1} palabras. Pulsa cualquiera del hilo para ver cómo estaba todo en ese momento.`);
  } catch (e) { recibiendo = false; if (e.name !== "AbortError") estado("No se pudo: " + e.message, true); else estado("Parado. El hilo guarda hasta donde llegó."); }
  if (generado) $("texto").value = (t + generado).replace(/\s+$/, "");
  GEN = null; generado = ""; $("pensar").textContent = "Dejar que siga";
  pintaHilo();
  if (VIENDO == null) programa(50);     // el texto completo, con todas sus medidas
};
$("borrar").onclick = () => { $("texto").value = ""; parcial = ""; generado = ""; pintaPalabras(null); $("texto").focus(); };
$("solo").onclick = e => {
  const on = !document.body.classList.contains("solo");
  document.body.classList.toggle("solo", on); e.currentTarget.setAttribute("aria-pressed", String(on));
  e.currentTarget.textContent = on ? "Ver todo" : "Solo el cerebro";
  if (on) scrollTo(0, 0);
  setTimeout(() => red.encuadra(), 120);
};

/* ============================================================ voz (Whisper en tu GPU) */
const VOZ = { ctx: null, src: null, nodo: null, stream: null, sesion: "", cola: [], hablando: false, silencio: 0, ruido: 0.004, ocupado: false, reloj: null };
const nuevaSesion = () => { VOZ.sesion = (crypto.randomUUID?.() || String(Math.random()).slice(2)).replace(/[^\w-]/g, "").slice(0, 32); };
async function micOn() {
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    estado("El micrófono necesita una conexión segura. En este ordenador abre http://127.0.0.1; en el iPad, la dirección https de Tailscale.", true); return; }
  try {
    VOZ.stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  } catch (e) { estado("No hay permiso para el micrófono: " + e.message, true); return; }
  VOZ.ctx = new (window.AudioContext || window.webkitAudioContext)();
  await VOZ.ctx.resume();
  VOZ.src = VOZ.ctx.createMediaStreamSource(VOZ.stream);
  VOZ.nodo = VOZ.ctx.createScriptProcessor(4096, 1, 1);
  const paso = VOZ.ctx.sampleRate / 16000;
  VOZ.nodo.onaudioprocess = e => {
    const x = e.inputBuffer.getChannelData(0), n = Math.floor(x.length / paso), y = new Float32Array(n);
    let rms = 0;
    for (let i = 0; i < n; i++) { let s = 0, a = Math.floor(i * paso), b = Math.floor((i + 1) * paso); for (let j = a; j < b; j++) s += x[j]; y[i] = s / Math.max(1, b - a); rms += y[i] * y[i]; }
    rms = Math.sqrt(rms / Math.max(1, n));
    const voz = rms > Math.max(0.01, VOZ.ruido * 3);
    if (!voz) VOZ.ruido = VOZ.ruido * 0.98 + rms * 0.02;
    if (voz) { VOZ.hablando = true; VOZ.silencio = 0; } else if (VOZ.hablando) VOZ.silencio += x.length / VOZ.ctx.sampleRate;
    if (VOZ.hablando) VOZ.cola.push(y);
    if (VOZ.hablando && VOZ.silencio > 0.85) envia(true);
  };
  VOZ.src.connect(VOZ.nodo); VOZ.nodo.connect(VOZ.ctx.destination);
  nuevaSesion(); VOZ.reloj = setInterval(() => { if (VOZ.hablando) envia(false); }, 900);
  $("mic").setAttribute("aria-pressed", "true"); $("mic").textContent = "Escuchando";
  estado("Escuchando. Habla con normalidad; al callar, la frase se queda escrita.");
}
function micOff() {
  clearInterval(VOZ.reloj);
  if (VOZ.hablando) envia(true);
  VOZ.nodo?.disconnect(); VOZ.src?.disconnect(); VOZ.stream?.getTracks().forEach(t => t.stop()); VOZ.ctx?.close();
  Object.assign(VOZ, { ctx: null, nodo: null, src: null, stream: null });
  $("mic").setAttribute("aria-pressed", "false"); $("mic").textContent = "Hablar";
}
async function envia(fin) {
  if (VOZ.ocupado && !fin) return;
  const partes = VOZ.cola.splice(0), n = partes.reduce((s, p) => s + p.length, 0), audio = new Float32Array(n);
  let k = 0; for (const p of partes) { audio.set(p, k); k += p.length; }
  const sesion = VOZ.sesion;
  if (fin) { VOZ.hablando = false; VOZ.silencio = 0; nuevaSesion(); }
  VOZ.ocupado = true;
  try {
    const r = await fetch(`/api/voz?s=${sesion}&fin=${fin ? 1 : 0}&idioma=es`, { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: audio.buffer });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || "el servidor respondió " + r.status);
    if (d.fin) { if (d.texto) $("texto").value = ($("texto").value.trim() + " " + d.texto).trim(); parcial = ""; }
    else parcial = d.texto;
    programa(10);
  } catch (e) { estado("Voz: " + e.message, true); }
  VOZ.ocupado = false;
}
$("mic").onclick = () => (VOZ.ctx ? micOff() : micOn());

/* ============================================================ lista de prompts */
let LISTA = null;        // {filas, res, i, va, gen}
const vel = () => +$("r-vel").value * 1000;
$("r-vel").oninput = e => { $("r-velo").textContent = nf(+e.target.value, 1) + " s"; };
function cuentaLista() {
  let f = [];
  try { f = Generador.lee($("l-texto").value); } catch (e) { $("l-cuenta").textContent = "No lo entiendo: " + e.message; return []; }
  const cats = new Set(f.map(x => x.categoria).filter(Boolean));
  $("l-cuenta").textContent = f.length ? `${f.length} frases${cats.size ? ` en ${cats.size} categorías` : ""}.` : "Aún no hay frases.";
  return f;
}
$("lista").onclick = () => { cuentaLista(); $("d-lista").showModal(); };
$("l-texto").oninput = cuentaLista;
$("l-cerrar").onclick = () => $("d-lista").close();
$("l-gen").onclick = () => { $("d-lista").close(); Generador.abre(); };
$("l-archivo").onclick = () => $("l-file").click();
$("l-file").onchange = async e => { const f = e.target.files[0]; e.target.value = ""; if (f) { $("l-texto").value = await f.text(); cuentaLista(); } };
$("l-ok").onclick = () => { const f = MODO_LISTA === "plantilla" ? cuentaPlantilla() : cuentaLista(); if (f.length) { $("d-lista").close(); lanzaLista(f); } };
window.recibeLista = texto => { $("l-texto").value = texto; const f = cuentaLista(); if (f.length) lanzaLista(f); };

function lanzaLista(filas) {
  if (GEN) GEN.abort();
  LISTA = { filas, res: new Array(filas.length), i: -1, va: false, gen: 0 };
  ACUM = GEO ? new Float32Array(GEO.l * GEO.d) : null; NACUM = 0; ACUMC = {}; SUMZ = null; quitaOperacion(false);
  const cats = [...new Set(filas.map(f => f.categoria).filter(Boolean))];
  CATCOL = Object.fromEntries(cats.map((c, i) => [c, PALETA[i % PALETA.length]]));
  LISTA.enc = new Array(filas.length);
  $("z-cat").replaceChildren(h("option", { value: "" }, "lo común a todas las frases"), ...cats.map(c => h("option", { value: c }, `lo propio de «${c}»`)));
  $("repro").hidden = false; $("s-tabla").hidden = false; $("s-zona").hidden = false;
  pintaZona();
  corre(0);
}

/* ============================================================ zona acumulada y cirugía */
let ACUM = null, NACUM = 0, ACUMC = {}, ZONA = [], SUMZ = null, CATCOL = {};
const PALETA = ["#338ced", "#e76624", "#00a888", "#d28e05", "#e24d8b", "#0aac23", "#9887ef", "#eb6263"];
const rgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255);
const colorCat = c => CATCOL[c] || "#c9c5bd";
const CONTRASTE = 0.3;     // en «lo propio de», al menos 30 puntos más que en el resto de frases
function suma(ids, cat, zs) {
  if (!GEO) return;
  const N = GEO.l * GEO.d;
  if (!ACUM || ACUM.length !== N) ACUM = new Float32Array(N);
  for (const n of ids) ACUM[n] += 1;
  NACUM++;
  if (!SUMZ || SUMZ.length !== N) SUMZ = new Float32Array(N);
  ids.forEach((n, k) => { SUMZ[n] += zs ? zs[k] : 0; });
  if (cat) {
    const c = ACUMC[cat] ??= { cuenta: new Float32Array(N), sumz: new Float32Array(N), n: 0 };
    ids.forEach((n, k) => { c.cuenta[n] += 1; c.sumz[n] += zs ? zs[k] : 0; });
    c.n++;
  }
  red.pinta(ids);
  pintaZona();
}
/** Pinta en el cerebro lo acumulado (fracción de frases) y calcula la zona según el mínimo elegido. */
function pintaZona() {
  const on = $("r-acum").checked && ACUM && NACUM > 0;
  if (!ACUM || !NACUM) { red.acumula(null); $("ley-z").hidden = false; $("ley-a").hidden = true; $("z-resumen").textContent = "Lanza una lista para ver qué se repite."; return; }
  const frac = new Float32Array(ACUM.length), min = +$("z-min").value / 100, cat = $("z-cat").value, C = ACUMC[cat];
  ZONA = [];
  if (cat && C && C.n && NACUM > C.n) {
    // lo propio de una categoría: se enciende en sus frases y bastante menos en las demás
    const resto = NACUM - C.n;
    for (let n = 0; n < ACUM.length; n++) {
      if (!C.cuenta[n]) continue;
      const dentro = C.cuenta[n] / C.n, fuera = (ACUM[n] - C.cuenta[n]) / resto, dif = dentro - fuera;
      if (dif > 0) frac[n] = dif;
      if (dentro >= min && dif >= CONTRASTE && C.n >= 2) ZONA.push(n);
    }
  } else {
    for (let n = 0; n < ACUM.length; n++) { if (ACUM[n]) { frac[n] = ACUM[n] / NACUM; if (frac[n] >= min && NACUM >= 2) ZONA.push(n); } }
  }
  ZONA.sort((a, b) => frac[b] - frac[a]);
  const precisa = OPERADA?.tipo === "precision", cats = Object.keys(ACUMC).filter(k => ACUMC[k].n);
  if (on) {
    // cada neurona: opacidad = en qué fracción de frases se encendió; color = mezcla de las categorías que
    // la encienden (más blanca cuanto más la comparten); borde blanco = la zona (o las neuronas operadas)
    const Nn = ACUM.length, fr = new Float32Array(Nn), zn = new Float32Array(Nn), cols = cats.map(k => rgb(colorCat(k)));
    const tin = cats.length ? new Float32Array(Nn * 3) : null;
    // opacidad = constancia: en qué parte de las frases (previstas) de su categoría se enciende.
    // Cada frase suma un poco: se va pintando; lo que sale en una sola frase queda como polvo tenue.
    const total = Math.max(NACUM, LISTA?.filas?.length || NACUM), plan = {};
    for (const f of LISTA?.filas || []) if (f.categoria) plan[f.categoria] = (plan[f.categoria] || 0) + 1;
    const pl = cats.map(k => Math.max(ACUMC[k].n, plan[k] || ACUMC[k].n));
    for (let n = 0; n < Nn; n++) {
      if (!ACUM[n]) continue;
      if (cats.length) { let m = 0; for (let j = 0; j < cats.length; j++) m = Math.max(m, ACUMC[cats[j]].cuenta[n] / pl[j]); fr[n] = m; }
      else fr[n] = ACUM[n] / total;
      if (!tin) continue;
      let s = 0, r = 0, g = 0, b = 0, m1 = 0, m2 = 0;
      for (let j = 0; j < cats.length; j++) {
        const w = ACUMC[cats[j]].cuenta[n] / ACUMC[cats[j]].n;
        if (!w) continue;
        r += w * cols[j][0]; g += w * cols[j][1]; b += w * cols[j][2]; s += w;
        if (w > m1) { m2 = m1; m1 = w; } else if (w > m2) m2 = w;
      }
      const k = 0.2 + 0.8 * (m1 ? (m1 - m2) / m1 : 0);          // 1 = solo una categoría; 0,2 = igual en varias
      tin[n * 3] = 0.96 + (r / s - 0.96) * k; tin[n * 3 + 1] = 0.94 + (g / s - 0.94) * k; tin[n * 3 + 2] = 0.9 + (b / s - 0.9) * k;
    }
    if (precisa || NACUM >= Math.min(6, LISTA?.filas?.length || 6)) for (const n of precisa ? OPERADA.ids : ZONA) zn[n] = 1;
    red.acumula({ frac: fr, tinte: tin, zona: zn, foco: precisa || !!(cat && C) });
  } else red.acumula(null);
  $("ley-z").hidden = on; $("ley-a").hidden = !on;
  $("ley-at").textContent = precisa ? `Neuronas exactas operadas de «${OPERADA.etiqueta}» (con borde blanco)` :
    cat && C ? `Lo propio de «${cat}»: el resto se atenúa` : `Lo acumulado en ${NACUM} ${NACUM === 1 ? "frase" : "frases"}`;
  $("ley-cats").hidden = cats.length < 2; $("ley-esc").hidden = cats.length >= 2;
  $("ley-cats").replaceChildren(...cats.map(k => h("span", {}, h("i", { style: `background:${colorCat(k)}` }), k)),
    h("span", { class: "comun" }, h("i"), "común a varias"));
  $("ley-zona").textContent = precisa ? "las operadas" : cat && C ? `lo propio de «${cat}»` : `lo común (≥ ${nf(min * 100)} %)`;
  $("z-resumen").textContent = NACUM < 2 ? "Hace falta al menos 2 frases." : cat && C ?
    `${nf(ZONA.length)} neuronas propias de «${cat}»: se encienden en al menos el ${nf(min * 100)} % de sus ${C.n} frases y ${nf(CONTRASTE * 100)} puntos más que en las demás.` :
    `${nf(ZONA.length)} neuronas se encienden en al menos el ${nf(min * 100)} % de las ${NACUM} frases. Ojo: lo común incluye lo que comparten por la forma de la frase; para un tema o emoción, elige «lo propio de…».`;
  const por = new Array(GEO.l).fill(0); ZONA.forEach(n => por[Math.floor(n / GEO.d)]++);
  const tope = Math.max(1, ...por);
  $("z-capas").replaceChildren(...por.map((v, L) => h("span", { class: "bar", style: `height:${Math.max(2, 100 * v / tope)}%`, title: `capa ${L}: ${v} neuronas de la zona` })));
  $("z-lista").replaceChildren(...ZONA.slice(0, 60).map(n => h("li", { onclick: () => elige(n) }, h("span", {}, `capa ${Math.floor(n / GEO.d)} · #${n % GEO.d}`), h("span", {}, nf(100 * frac[n]) + " %"))));
}
$("z-min").oninput = e => { $("z-mino").textContent = e.target.value + " %"; pintaZona(); };
$("z-dosis").oninput = e => { $("z-dosiso").textContent = "×" + nf(+e.target.value, 2); if (OPERADA && OPERADA.tipo !== "silencia") opera(OPERADA.tipo); };
$("r-acum").onchange = pintaZona;
$("z-cat").onchange = pintaZona;
let OPERADA = null, PATRON = null;
/** Operadores sobre la zona (ver /matematicas):
    silenciar  a'(t) = μ                    (su media en texto neutro)
    implantar  a'(t) = a(t) + k·Δ           Δ = media en las frases de la categoría − media en las demás
                                            (o − μ si es «lo común»), medida con el modelo y en σ de cada neurona.
    Es el mismo operador que la cirugía de precisión; solo cambia qué neuronas se operan. */
async function opera(tipo) {
  if (!ZONA.length) { $("z-op").textContent = "La zona está vacía: baja el mínimo o lanza más frases."; return; }
  const ids = ZONA.slice(0, 400), cat = $("z-cat").value, k = +$("z-dosis").value;
  quitaOperacion(false);
  if (tipo === "silencia") for (const n of ids) EST[n] = "media";
  else {
    const filas = LISTA.filas.filter((f, i) => LISTA.res[i]);
    const A = (cat ? filas.filter(f => f.categoria === cat) : filas).map(f => f.texto);
    const B = cat ? filas.filter(f => f.categoria !== cat).map(f => f.texto) : null;
    const clave = `${MODELO}|${cat}|${A.length}|${B?.length}|${ids.join(",")}`;
    if (PATRON?.clave !== clave) {
      $("z-op").textContent = "Midiendo el patrón Δ con las frases de la lista…";
      try { PATRON = { clave, ds: (await api("vivo/patron", { modelo: MODELO, a: A, b: B, ids })).ds }; }
      catch (e) { $("z-op").textContent = "No se pudo medir el patrón: " + e.message; return; }
    }
    for (const n of ids) EST[n] = Math.round(k * (PATRON.ds[n] || 0) * 100) / 100;
  }
  OPERADA = { tipo, n: ids.length, ids };
  $("z-op").replaceChildren("Operando: ", h("b", {}, tipo === "silencia" ? `${ids.length} neuronas llevadas a su media (μ)` : `a + ${nf(k, 2)}·Δ en ${ids.length} neuronas (Δ ${cat ? `de «${cat}» frente al resto` : "de la lista frente a lo normal"})`),
    ". Escribe o pulsa «Dejar que siga». «Lo que espera después» compara con el cerebro sin operar. Con mucha intensidad el modelo se rompe.");
  pintaZona(); pintaSel(); programa(10);
}
function quitaOperacion(reanaliza = true) {
  if (OPERADA) { for (const n of OPERADA.ids) delete EST[n]; }
  OPERADA = null; $("z-op").textContent = "";
  if (reanaliza) { pintaSel(); programa(10); }
}
$("z-silencia").onclick = () => opera("silencia");
$("z-amplifica").onclick = () => opera("amplifica");
$("z-quita").onclick = () => { EST = {}; OPERADA = null; $("z-op").textContent = ""; pintaZona(); pintaSel(); programa(10); };

/* ============================================================ plantillas dinámicas */
const VALORES = { "quién": "mi madre\nmi jefe\nun desconocido\nmi mejor amigo", "emoción": "alegría\ntristeza\nmiedo\nrabia\nvergüenza" };
function huecos() { return [...new Set([...$("pl-frase").value.matchAll(/\{([^{}]+)\}/g)].map(m => m[1].trim()).filter(Boolean))]; }
function pintaHuecos() {
  const hs = huecos(), antes = {};
  for (const t of $("pl-huecos").querySelectorAll("textarea")) antes[t.dataset.h] = t.value;
  $("pl-huecos").replaceChildren(...hs.map(x => h("div", {}, h("label", { class: "campo" }, `{${x}} · un valor por línea`),
    Object.assign(h("textarea", { "data-h": x, spellcheck: "false", oninput: cuentaPlantilla }), { value: antes[x] ?? VALORES[x] ?? "" }))));
  const sel = $("pl-cat").value;
  $("pl-cat").replaceChildren(h("option", { value: "" }, "sin categoría"), ...hs.map(x => h("option", { value: x }, `{${x}}`)));
  $("pl-cat").value = hs.includes(sel) ? sel : hs[hs.length - 1] || "";
  cuentaPlantilla();
}
function combinaciones() {
  const hs = huecos(), vals = hs.map(x => ($("pl-huecos").querySelector(`textarea[data-h="${CSS.escape(x)}"]`)?.value || "").split(/\r?\n/).map(s => s.trim()).filter(Boolean));
  if (!hs.length || vals.some(v => !v.length)) return [];
  let out = [{ texto: $("pl-frase").value, vals: {} }];
  hs.forEach((x, i) => { out = out.flatMap(o => vals[i].map(v => ({ texto: o.texto.split(`{${x}}`).join(v).replace(new RegExp(`\\{\\s*${x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\}`, "g"), v), vals: { ...o.vals, [x]: v } }))); });
  const cat = $("pl-cat").value;
  return out.slice(0, 1000).map(o => ({ texto: o.texto, categoria: cat ? o.vals[cat] : "" }));
}
function cuentaPlantilla() {
  const c = combinaciones();
  $("l-cuenta").textContent = c.length ? `${c.length} frases (todas las combinaciones)${c.length >= 1000 ? ", cortado a 1.000" : ""}. Ejemplo: «${c[0].texto}»` : "Pon al menos un valor en cada hueco.";
  return c;
}
$("pl-frase").oninput = pintaHuecos;
$("pl-cat").onchange = cuentaPlantilla;
let MODO_LISTA = "lista";
for (const [t, p, m] of [["t-lista", "p-lista", "lista"], ["t-plantilla", "p-plantilla", "plantilla"]]) $(t).onclick = () => {
  MODO_LISTA = m;
  for (const [a, b] of [["t-lista", "p-lista"], ["t-plantilla", "p-plantilla"]]) { $(a).setAttribute("aria-selected", String(a === t)); $(b).hidden = b !== p; }
  if (m === "plantilla") pintaHuecos(); else cuentaLista();
};
function botonesLista() {
  if (!LISTA) return;
  $("r-play").textContent = LISTA.va ? "Pausa" : LISTA.i >= LISTA.filas.length - 1 ? "Repetir" : "Seguir";
  $("r-cuenta").textContent = `${LISTA.i + 1} de ${LISTA.filas.length}`;
  const c = LISTA.filas[LISTA.i]?.categoria; $("r-cat").textContent = c || "sin categoría"; $("r-cat").hidden = !c;
}
async function enLista(k) {
  LISTA.i = Math.max(0, Math.min(LISTA.filas.length - 1, k)); botonesLista();
  const f = LISTA.filas[LISTA.i];
  $("texto").value = f.texto; parcial = ""; generado = "";
  rotulo(f, LISTA.i, LISTA.filas.length);
  await analiza();
  if (ULTIMO && ULTIMO.medidas) {
    if (!LISTA.res[LISTA.i] && ULTIMO.frase_ids) {
      LISTA.enc[LISTA.i] = { ids: Int32Array.from(ULTIMO.frase_ids), z: Float32Array.from(ULTIMO.frase_z || []) };
      suma(ULTIMO.frase_ids, f.categoria, ULTIMO.frase_z);
    }
    LISTA.res[LISTA.i] = { ...f, m: ULTIMO.medidas, capa: ULTIMO.profundidad };
    pintaTabla();
  }
}
async function corre(desde) {
  const g = ++LISTA.gen; LISTA.va = true; botonesLista();
  for (let k = desde; k < LISTA.filas.length && LISTA.va && g === LISTA.gen; k++) {
    await enLista(k);
    if (k < LISTA.filas.length - 1) await new Promise(r => setTimeout(r, vel()));
  }
  if (g === LISTA.gen) { LISTA.va = false; botonesLista(); estado(`Lista terminada: ${LISTA.res.filter(Boolean).length} frases medidas. La tabla de la izquierda compara las categorías.`); }
}
$("r-play").onclick = () => { if (!LISTA) return; if (LISTA.va) { LISTA.va = false; LISTA.gen++; botonesLista(); } else corre(LISTA.i >= LISTA.filas.length - 1 ? 0 : LISTA.i + 1); };
$("r-ant").onclick = () => { if (!LISTA) return; LISTA.va = false; LISTA.gen++; enLista(LISTA.i - 1); };
$("r-sig").onclick = () => { if (!LISTA) return; LISTA.va = false; LISTA.gen++; enLista(LISTA.i + 1); };
$("r-fin").onclick = () => { if (!LISTA) return; LISTA.va = false; LISTA.gen++; $("repro").hidden = true; $("r-acum").checked = false; pintaZona(); };

/** Media de cada medida por categoría; en rojo la categoría con el valor más alto. */
function pintaTabla() {
  const g = new Map();
  for (const r of LISTA.res) if (r) { const c = r.categoria || "sin categoría"; if (!g.has(c)) g.set(c, []); g.get(c).push(r); }
  const med = (xs, k) => xs.reduce((s, r) => s + r.m[k].v, 0) / xs.length;
  const mediana = (xs, k) => { const v = xs.map(r => r.m[k].v).sort((a, b) => a - b); return v[Math.floor(v.length / 2)]; };
  const moda = xs => { const c = {}; xs.forEach(r => { c[r.capa] = (c[r.capa] || 0) + 1; }); return Object.entries(c).sort((a, b) => b[1] - a[1])[0][0]; };
  const filas = [...g].map(([c, xs]) => ({ c, n: xs.length, inc: med(xs, "incertidumbre"), sor: med(xs, "sorpresa"), per: mediana(xs, "perplejidad"), act: med(xs, "rareza"), capa: moda(xs) }));
  const tope = k => Math.max(...filas.map(f => f[k]));
  const td = (f, k, d) => h("td", { class: filas.length > 1 && f[k] === tope(k) ? "max" : "" }, nf(f[k], d));
  $("t-cats").replaceChildren(...filas.map(f => h("tr", { title: `${f.c}: perplejidad mediana ${nf(f.per)}, capa más activa ${f.capa}` },
    h("td", { class: "nom" }, f.c), h("td", {}, nf(f.n)), td(f, "inc", 1), td(f, "sor", 1), td(f, "act", 2))));
}
$("t-csv").onclick = () => {
  if (!LISTA) return;
  const q = v => `"${String(v).replace(/"/g, '""')}"`, n = v => String(v).replace(".", ",");
  const t = "\ufeff" + ["prompt;categoria;incertidumbre_bits;p;confianza;p;sorpresa_bits;p;perplejidad;p;actividad_pct;p;capa_mas_activa",
    ...LISTA.res.filter(Boolean).map(r => [q(r.texto), q(r.categoria || ""), ...["incertidumbre", "confianza", "sorpresa", "perplejidad", "rareza"].flatMap(k => [n(r.m[k].v), n(r.m[k].p)]), r.capa].join(";"))].join("\r\n");
  const a = h("a", { href: URL.createObjectURL(new Blob([t], { type: "text/csv" })), download: "lista_box.csv" }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
};

/* ============================================================ arranque */
(async () => {
  try {
    const m = await api("modelos");
    MODELOS = m.modelos;
    let guardado = null; try { guardado = localStorage.getItem("ns-modelo"); } catch {}
    MODELO = MODELOS.some(x => x.id === guardado) ? guardado : MODELOS[0].id;
    pintaCerebros();
    $("texto").value = "";
    estado("Preparando el cerebro… (la primera vez tarda unos segundos)");
    const r = await api("vivo/analiza", { texto: "Hola", modelo: MODELO });
    GEO = { l: r.n_capas, d: r.d_mlp }; red.construye(r.n_capas, r.d_mlp); paciente();
    estado("Listo. Escribe o pulsa Hablar.");
    const pend = Generador.pendiente("box");
    if (pend) window.recibeLista(pend);
    else { $("texto").value = "La capital de Francia es"; programa(10); }
    $("texto").focus();
  } catch (e) { estado("No se pudo: " + e.message, true); }
})();

/* ============================================================ cirugía de precisión (precision.py) */
let PREC = null, PSEL = { dosis: 4, k: 1 }, tComp = null;
const catsLista = () => LISTA ? [...new Set(LISTA.filas.map(f => f.categoria).filter(Boolean))] : [];
const masProb = b => Math.round((2 ** Math.abs(b) - 1) * 100);     // bits -> «un X % más probable»
const menosProb = b => Math.round((1 - 2 ** -Math.abs(b)) * 100);  // bits -> «un X % menos probable»
const signo = (v, d = 2) => (v > 0 ? "+" : v < 0 ? "−" : "") + nf(Math.abs(v), d);

function abrePrecision() {
  const cats = catsLista();
  $("p-cat").replaceChildren(...cats.map(c => h("option", { value: c }, c)));
  if (cats.includes($("z-cat").value)) $("p-cat").value = $("z-cat").value;
  cuentaPrecision();
  $("d-precision").showModal();
}
function gruposPrecision() {
  const c = $("p-cat").value, filas = LISTA ? LISTA.filas : [];
  return { c, a: filas.filter(f => f.categoria === c).map(f => f.texto), b: filas.filter(f => f.categoria !== c).map(f => f.texto) };
}
function cuentaPrecision() {
  if (catsLista().length < 2) {
    $("p-n").textContent = "Primero lanza una lista con al menos dos categorías: la del comportamiento (p. ej. «pirata») y otra de contraste (p. ej. «normal»). Mejor si son pares: la misma frase con y sin el comportamiento.";
    $("p-busca").disabled = true; return;
  }
  const { c, a, b } = gruposPrecision();
  $("p-n").textContent = `${a.length} frases con «${c}» y ${b.length} sin él. La mitad de cada grupo sirve para elegir las neuronas y la otra mitad, que no se toca, para comprobarlas.` +
    (a.length < 8 || b.length < 8 ? " Con menos de 8 por lado el resultado es poco fiable: mejor 15 o más." : "");
  $("p-busca").disabled = a.length < 4 || b.length < 4;
}
async function buscaPrecision() {
  const { c, a, b } = gruposPrecision();
  $("p-busca").disabled = true; $("p-aplica").disabled = true; $("p-res").hidden = true;
  $("p-prog").textContent = "Empezando…";
  try {
    await api("vivo/precision", { modelo: MODELO, a, b, modo: $("p-modo").value, etiqueta: c, pruebas: [$("p-prueba").value] });
    for (;;) {
      const t = await api("trabajo");
      if (!t.activo) { if (t.error) throw new Error(t.error); PREC = t.resultado; break; }
      $("p-prog").textContent = t.texto;
      await new Promise(r => setTimeout(r, 400));
    }
    PSEL = { ...PREC.elegido };
    $("p-prog").textContent = `Hecho. Guardado en cirugias/${PREC.fichero}.json`;
    pintaPrecision();
    const p = PREC.pruebas[0];
    if (p) pintaComp(p.texto, p.antes, p.despues);
  } catch (e) { $("p-prog").textContent = "No se pudo: " + e.message; }
  finally { $("p-busca").disabled = false; }
}
function pintaPrecision() {
  const P = PREC, quita = P.modo === "quitar", curva = P.curvas[String(PSEL.dosis)];
  $("p-res").hidden = false; $("p-aplica").disabled = false;
  $("p-dosis").replaceChildren(...P.dosis.map(d => h("button", { role: "radio", "aria-checked": String(d === PSEL.dosis),
    onclick: () => { PSEL.dosis = d; PSEL.k = P.curvas[String(d)].codo || PSEL.k; pintaPrecision(); comparaPronto(); } }, "×" + d)));
  const filas = curva.filas;
  if (!filas.some(f => f.k === PSEL.k)) PSEL.k = curva.codo || filas[0].k;
  $("p-k").replaceChildren(...filas.map(f => h("option", { value: f.k, selected: f.k === PSEL.k }, `${nf(f.k)}${f.k === curva.codo ? " (el codo)" : ""}`)));
  const f = filas.find(x => x.k === PSEL.k), N = P.n_capas * P.d_mlp;
  const ef = f.efecto, verbo = quita ? "pierden" : "ganan";
  $("p-frase").replaceChildren(
    "Con ", h("b", {}, `${nf(f.k)} neuronas`), ` (${nf(100 * f.k / N, 2)} % del cerebro) a ×${PSEL.dosis}: las frases «${P.etiqueta}» `,
    ef > 0 ? h("b", {}, `${verbo} un ${nf(quita ? menosProb(ef) : masProb(ef))} % de probabilidad por palabra`) : h("b", {}, "no cambian"),
    ` frente a las demás (${signo(ef)} bits). Al azar: ${signo(f.azar)} ± ${nf(f.azar_sd, 2)}. Las ${nf(f.k)} de más correlación: ${signo(f.correlacion)}. `,
    "Coste: ", h("b", {}, f.dano > 0.005 ? `el texto normal, un ${nf(menosProb(f.dano))} % menos probable` : "el texto normal no empeora"),
    ` (${signo(f.dano)} bits; con las de correlación, ${signo(f.dano_correlacion)}).`);
  $("p-t1").textContent = `Efecto en «${P.etiqueta}»: cuánto ${quita ? "menos" : "más"} prefiere escribir así (bits por palabra; más es mejor)`;
  grafico($("p-g1"), filas, [
    { clave: "azar", banda: "azar_sd", nombre: "al azar", color: "var(--s0)", discontinua: true },
    { clave: "correlacion", nombre: "por correlación", color: "var(--s2)" },
    { clave: "efecto", nombre: "exactas", color: "var(--s1)" }]);
  grafico($("p-g2"), filas, [
    { clave: "dano_correlacion", nombre: "por correlación", color: "var(--s2)" },
    { clave: "dano", nombre: "exactas", color: "var(--s1)" }]);
  $("p-tabla").replaceChildren(
    h("tr", {}, ...["Neuronas", "Efecto", "Daño", "Correlación", "Daño (corr.)", "Azar", "± azar"].map(t => h("th", {}, t))),
    ...filas.map(x => h("tr", { class: x.k === PSEL.k ? "sel" : null }, ...[nf(x.k), signo(x.efecto, 3), signo(x.dano, 3), signo(x.correlacion, 3), signo(x.dano_correlacion, 3), signo(x.azar, 3), nf(x.azar_sd, 3)].map(t => h("td", {}, t)))));
  const por = new Array(P.n_capas).fill(0); P.neuronas.slice(0, PSEL.k).forEach(x => por[x.capa]++);
  const tope = Math.max(1, ...por);
  $("p-capas").replaceChildren(...por.map((v, L) => h("span", { class: "bar", style: `height:${Math.max(2, 100 * v / tope)}%`, title: `capa ${L}: ${v}` })));
  $("p-aplica").textContent = `Aplicar las ${nf(PSEL.k)} en la Box`;
}
function eligeK(k) { if (k === PSEL.k) return; PSEL.k = k; pintaPrecision(); comparaPronto(); }

/** Gráfico de líneas sobre el número de neuronas (escala log2). Un solo eje; la banda es la media ± desviación del azar. */
function grafico(caja, filas, series) {
  const W = 720, H = 210, M = { l: 50, r: 112, t: 10, b: 30 };
  const lx = filas.map(f => Math.log2(f.k)), x0 = Math.min(...lx), x1 = Math.max(...lx);
  let lo = 0, hi = 0;
  for (const se of series) for (const f of filas) { const e = se.banda ? f[se.banda] : 0; lo = Math.min(lo, f[se.clave] - e); hi = Math.max(hi, f[se.clave] + e); }
  if (hi - lo < 1e-6) hi = lo + 0.01;
  const r4 = (hi - lo) / 4, p10 = 10 ** Math.floor(Math.log10(r4)), paso = [1, 2, 2.5, 5, 10].map(m => m * p10).find(m => m >= r4);
  lo = Math.floor(lo / paso) * paso; hi = Math.ceil(hi / paso) * paso;
  const X = v => M.l + (v - x0) / (x1 - x0 || 1) * (W - M.l - M.r), Y = v => M.t + (hi - v) / (hi - lo) * (H - M.t - M.b);
  const dec = Math.min(3, (String(+paso.toFixed(4)).split(".")[1] || "").length);   // los decimales que tiene el paso
  let s = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Gráfico: ${series.map(x => x.nombre).join(", ")} según el número de neuronas">`;
  for (let v = lo; v <= hi + paso / 2; v += paso) {
    const y = Y(v), cero = Math.abs(v) < paso / 2;
    s += `<line x1="${M.l}" x2="${W - M.r}" y1="${y}" y2="${y}" stroke="${cero ? "#5a5f66" : "#23272d"}" stroke-width="1"/>`;
    s += `<text x="${M.l - 8}" y="${y + 4}" text-anchor="end" fill="#8d8b85" font-size="12" font-family="var(--mono)">${signo(cero ? 0 : v, dec)}</text>`;
  }
  filas.forEach((f, i) => { if ([1, 4, 16, 64, 256, 1024].includes(f.k) || i === filas.length - 1)
    s += `<text x="${X(Math.log2(f.k))}" y="${H - 8}" text-anchor="middle" fill="#8d8b85" font-size="12" font-family="var(--mono)">${nf(f.k)}</text>`; });
  const ksel = filas.find(f => f.k === PSEL.k);
  if (ksel) s += `<line x1="${X(Math.log2(ksel.k))}" x2="${X(Math.log2(ksel.k))}" y1="${M.t}" y2="${H - M.b}" stroke="#eeece8" stroke-opacity=".35" stroke-dasharray="3 4"/>`;
  const fin = [];
  for (const se of series) {
    if (se.banda) {
      const arr = filas.map(f => `${X(Math.log2(f.k))},${Y(f[se.clave] + f[se.banda])}`);
      const aba = filas.slice().reverse().map(f => `${X(Math.log2(f.k))},${Y(f[se.clave] - f[se.banda])}`);
      s += `<polygon points="${arr.concat(aba).join(" ")}" fill="${se.color}" fill-opacity=".16"/>`;
    }
    s += `<polyline points="${filas.map(f => `${X(Math.log2(f.k))},${Y(f[se.clave])}`).join(" ")}" fill="none" stroke="${se.color}" stroke-width="2" stroke-linejoin="round"${se.discontinua ? ' stroke-dasharray="5 4"' : ""}/>`;
    if (!se.discontinua) for (const f of filas) s += `<circle cx="${X(Math.log2(f.k))}" cy="${Y(f[se.clave])}" r="${f.k === PSEL.k ? 6 : 4}" fill="${se.color}" stroke="var(--sup)" stroke-width="2"/>`;
    const u = filas[filas.length - 1];
    fin.push({ y: Y(u[se.clave]), t: se.nombre, color: se.color });
  }
  fin.sort((a, b) => a.y - b.y);
  for (let i = 1; i < fin.length; i++) fin[i].y = Math.max(fin[i].y, fin[i - 1].y + 15);
  for (const e of fin) s += `<circle cx="${W - M.r + 12}" cy="${e.y}" r="4" fill="${e.color}"/><text x="${W - M.r + 22}" y="${e.y + 4}" fill="#b8b6b0" font-size="12.5">${e.t}</text>`;
  const ancho = (W - M.l - M.r) / Math.max(1, filas.length - 1);
  filas.forEach((f, i) => { s += `<rect data-i="${i}" x="${X(Math.log2(f.k)) - ancho / 2}" y="0" width="${ancho}" height="${H - M.b}" fill="transparent" style="cursor:pointer"/>`; });
  s += "</svg>";
  caja.innerHTML = s;
  const tip = h("div", { class: "tip", hidden: true });
  caja.append(tip);
  const svg = caja.querySelector("svg");
  const muestra = r => {
    const f = filas[+r.dataset.i], b = caja.getBoundingClientRect();
    tip.replaceChildren(h("div", {}, h("b", {}, `${nf(f.k)} neuronas`), ` · ×${PSEL.dosis}`),
      ...series.slice().reverse().map(se => h("div", {}, h("i", { style: `background:${se.color}` }), `${se.nombre}: `,
        h("span", {}, signo(f[se.clave], 3) + (se.banda ? ` ± ${nf(f[se.banda], 3)}` : "")))));
    tip.hidden = false;
    const x = (X(Math.log2(f.k)) / W) * b.width;
    tip.style.left = Math.min(b.width - tip.offsetWidth, Math.max(0, x + 12)) + "px";
    tip.style.top = "4px";
  };
  svg.querySelectorAll("rect[data-i]").forEach(r => {
    r.addEventListener("pointerenter", () => muestra(r));
    r.addEventListener("click", () => eligeK(filas[+r.dataset.i].k));
  });
  svg.addEventListener("pointerleave", () => { tip.hidden = true; });
}

function estPrecision(sel = PSEL) {
  const s = PREC.modo === "quitar" ? -1 : 1, o = {};
  for (const x of PREC.neuronas.slice(0, sel.k)) o[x.n] = Math.round(s * sel.dosis * x.ds * 1000) / 1000;
  return o;
}
function pintaComp(texto, antes, despues) {
  $("p-comp").replaceChildren(h("h3", { class: "p-tit" }, `Antes / después con ${nf(PSEL.k)} neuronas a ×${PSEL.dosis} (sin azar: siempre la palabra más probable)`),
    h("div", { class: "dos" },
      h("div", {}, h("h4", {}, "Sin operar"), h("p", {}, h("span", { class: "pre" }, texto), antes)),
      h("div", {}, h("h4", {}, "Operado"), h("p", {}, h("span", { class: "pre" }, texto), despues))));
}
function comparaPronto() {
  clearTimeout(tComp);
  $("p-comp").replaceChildren(h("p", { class: "ayuda" }, "Generando el antes / después…"));
  tComp = setTimeout(async () => {
    const sel = { ...PSEL };
    try {
      const r = await api("vivo/compara", { modelo: MODELO, texto: $("p-prueba").value, estimulos: estPrecision(sel) });
      if (sel.k === PSEL.k && sel.dosis === PSEL.dosis) pintaComp(r.texto, r.antes, r.despues);
    } catch (e) { $("p-comp").replaceChildren(h("p", { class: "ayuda" }, "No se pudo: " + e.message)); }
  }, 350);
}
function aplicaPrecision() {
  quitaOperacion(false);
  const est = estPrecision(), ids = PREC.neuronas.slice(0, PSEL.k).map(x => x.n);
  for (const n of ids) EST[n] = est[n];
  OPERADA = { tipo: "precision", n: ids.length, ids, etiqueta: PREC.etiqueta };
  $("z-op").replaceChildren("Operando: ", h("b", {}, `${nf(ids.length)} neuronas exactas de «${PREC.etiqueta}» (${PREC.modo === "quitar" ? "quitado" : "implantado"} ×${PSEL.dosis})`),
    ". En el cerebro se ven iluminadas. Escribe o pulsa «Dejar que siga»; «Quitar» lo deshace.");
  $("d-precision").close();
  $("s-zona").hidden = false;
  $("r-acum").checked = true;
  pintaZona(); pintaSel(); programa(10);
  setTimeout(() => red.encuadra(), 600);
}
$("z-precision").onclick = abrePrecision;
$("p-cat").onchange = cuentaPrecision;
$("p-busca").onclick = buscaPrecision;
$("p-k").onchange = e => eligeK(+e.target.value);
$("p-prueba").onchange = () => { if (PREC) comparaPronto(); };
$("p-cerrar").onclick = () => $("d-precision").close();
$("p-aplica").onclick = aplicaPrecision;

/* ============================================================ ficha de neurona, rótulo y globo */
let tFicha = null, pideFicha = 0, tRotulo = null;
const P5 = [[.42, .16, .66], [.86, .20, .50], [1, .42, .22], [1, .70, .24], [1, .97, .80]], F3 = [[.14, .30, .78], [.26, .62, 1], [.78, .95, 1]];
function rampa(P, t) { t = Math.max(0, Math.min(1, t)) * (P.length - 1); const i = Math.min(P.length - 2, Math.floor(t)), f = t - i; return P[i].map((v, k) => v + (P[i + 1][k] - v) * f); }
const css = c => `rgb(${c.map(v => Math.round(v * 255)).join(" ")})`;
/** El mismo color que en el cerebro: escala logarítmica 4σ … 64σ; gris si está dentro de lo normal. */
function colorZ(z) {
  if (Math.abs(z) < 4) return "#3d424a";
  const s = Math.min(1, Math.log2(Math.abs(z) / 4) / 4);
  return css(z > 0 ? rampa(P5, s) : rampa(F3, s));
}
const nivelZ = z => { const a = Math.abs(z), dir = z > 0 ? "más" : "menos";
  return a < 4 ? "dentro de lo normal" : a < 8 ? `${dir} activa de lo normal` : a < 16 ? `mucho ${dir} activa de lo normal` : `extremo: ${dir} activa que casi nunca`; };

async function leeFicha() {
  if (SEL == null || GEN) return;
  const n = SEL, id = ++pideFicha, texto = textoActual();
  try {
    const r = await api("vivo/neurona", { n, modelo: MODELO, texto, estimulos: EST });
    if (id !== pideFicha || n !== SEL) return;
    INFO = r; pintaFicha(false);
    red.conexiones([...(r.entra || []).map(e => ({ de: e.n, a: n, f: e.parte, tipo: 0 })),
      ...(r.sale || []).map(e => ({ de: n, a: e.n, f: e.parte, tipo: 1 }))]);
  } catch (e) { if (id === pideFicha) estado("No se pudo leer la neurona: " + e.message, true); }
}
let COMP_FICHA = null;
/** Aplica a la neurona n: "no" (sin operar), "silencia" (a → μ) o "suma" (a + k·σ). */
function operaNeurona(n, modo, k) {
  if (modo === "no") delete EST[n]; else if (modo === "silencia") EST[n] = "media"; else EST[n] = k || 5;
  COMP_FICHA = null; pintaSel(); analiza();
}
async function comparaFicha(n) {
  try {
    const r = await api("vivo/compara", { modelo: MODELO, texto: textoActual(), estimulos: EST });
    COMP_FICHA = { n, ...r }; pintaFicha(false);
  } catch (e) { estado("No se pudo comparar: " + e.message, true); }
}
function cierraFicha() { SEL = null; INFO = null; pideFicha++; red.marca(null); $("ficha").hidden = true; pintaSel(); }
document.addEventListener("keydown", e => { if (e.key === "Escape" && SEL != null && !document.querySelector("dialog[open]")) cierraFicha(); });

function filasConex(lista, color) {
  const tope = Math.max(...lista.map(x => x.parte), 1e-6);
  return h("div", { class: "filas" }, ...lista.map(x => h("button", {
    title: `${x.f > 0 ? "La excita" : "La frena"}: ${nf(100 * x.parte, 1)} % de todo lo que le llega por esta vía`, onclick: () => elige(x.n) },
    h("span", {}, `${x.f > 0 ? "+" : "−"} capa ${x.capa} · #${x.idx}`), h("span", { class: "zz" }, `z ${signo(x.z, 0)}`),
    h("span", { class: "barra" }, h("i", { style: `width:${100 * x.parte / tope}%;background:${x.f > 0 ? color : "#6b7079"}` })))));
}

function pintaFicha(nueva) {
  const f = $("ficha"), n = SEL;
  if (n == null || !GEO) return;
  if (nueva) red.conexiones(null);
  const L = Math.floor(n / GEO.d), i = n % GEO.d, I = INFO && INFO.n === n ? INFO : null, P = [];
  P.push(h("header", {},
    h("div", { style: "flex:1" }, h("h3", {}, `capa ${L} · #${i}`), h("p", { class: "sub" }, `Neurona ${nf(i)} del MLP de la capa ${L} (de ${GEO.l} capas). Índice ${nf(n)}.`)),
    h("button", { class: "x", "aria-label": "Cerrar la ficha", onclick: cierraFicha }, "✕")));
  const ins = [];
  if (OPERADA?.ids?.includes(n)) ins.push(h("span", { class: "op" }, OPERADA.tipo === "precision" ? `operada · puesto ${OPERADA.ids.indexOf(n) + 1} de ${OPERADA.ids.length}` : "operada con la zona"));
  if (ZONA.includes(n)) ins.push(h("span", { class: "zn" }, "en la zona"));
  if (EST[n] != null && !OPERADA?.ids?.includes(n)) ins.push(h("span", { class: "op" }, EST[n] === "media" ? "silenciada" : `estimulada ${signo(EST[n], 0)}σ`));
  if (ins.length) P.push(h("div", { class: "insignias" }, ...ins));

  /* ahora */
  P.push(h("h4", {}, "Ahora, con lo escrito"));
  if (I && I.tokens) {
    const tk = t => (t || "").trim() || "·";
    P.push(h("div", { class: "grande" }, h("b", { style: `color:${colorZ(I.z)}` }, `${signo(I.z, 1)}σ`), h("span", {}, nivelZ(I.z))));
    P.push(h("p", {}, `Valor ${nf(I.a, 3)}; lo normal en ella es ${nf(I.media, 3)} ± ${nf(I.desv, 3)}. `,
      ...(Math.abs(I.z) >= 4 ? [I.z > 0 ? "Donde más se enciende es en " : "Donde más se apaga es en ", h("b", {}, `«${tk(I.tokens[I.pico])}»`), "."] : ["Con este texto no se sale de lo normal."])));
    const tope = Math.max(8, ...I.z_tokens.map(Math.abs));
    P.push(h("div", { class: "palabras", role: "img", "aria-label": "Cuánto se sale en cada palabra" },
      ...I.z_tokens.map((v, k) => h("div", { class: "pw" + (k === I.pico ? " pico" : ""), title: `«${tk(I.tokens[k])}»: ${signo(v, 1)}σ` },
        h("i", { style: `height:${Math.max(3, 100 * Math.abs(v) / tope)}%;background:${colorZ(v)}` })))));
    P.push(h("div", { class: "tok" }, ...I.tokens.map((t, k) => h("span", { class: k === I.pico ? "pico" : null, title: t }, tk(t)))));
  } else P.push(h("p", {}, Z.get(n) != null ? `z = ${nf(Z.get(n), 1)}. Leyendo el detalle…` : "Leyendo…"));

  /* por qué está aquí: en qué frases de la lista se encendió */
  if (LISTA?.enc && NACUM) {
    P.push(h("h4", {}, "Por qué está aquí"));
    const porCat = {}, top = [];
    LISTA.enc.forEach((e, k) => {
      if (!e) return;
      const c = LISTA.filas[k].categoria || "sin categoría", pc = porCat[c] ??= { n: 0, si: 0 };
      pc.n++;
      const j = e.ids.indexOf(n);
      if (j >= 0) { pc.si++; top.push({ k, z: e.z[j] || 0 }); }
    });
    const si = top.length, vistas = Object.values(porCat).reduce((a, b) => a + b.n, 0);
    P.push(h("p", {}, si ? h("b", {}, `Se encendió en ${si} de ${vistas} frases de la lista.`) : "No se encendió en ninguna frase de la lista."));
    P.push(h("div", { class: "cats" }, ...Object.entries(porCat).map(([c, v]) => h("div", {},
      h("span", {}, c), h("span", { class: "barra" }, h("i", { style: `width:${100 * v.si / v.n}%;background:${colorCat(c)}` })), h("span", {}, `${v.si}/${v.n}`)))));
    const orden = Object.entries(porCat).map(([c, v]) => [c, v.si / v.n]).sort((a, b) => b[1] - a[1]);
    if (orden.length > 1 && si) {
      const [c1, r1] = orden[0], r2 = orden[1][1];
      P.push(h("p", {}, ...(r1 - r2 >= CONTRASTE
        ? ["Es propia de ", h("b", {}, `«${c1}»`), `: se enciende en el ${nf(100 * r1)} % de sus frases frente al ${nf(100 * r2)} % de la siguiente.`]
        : ["La comparten varias categorías: responde a algo común a todas (la forma de la frase, palabras frecuentes), no a una en concreto."])));
    }
    top.sort((a, b) => Math.abs(b.z) - Math.abs(a.z));
    if (top.length) P.push(h("div", { class: "frases" }, ...top.slice(0, 3).map(t => h("p", {}, h("span", {}, `${signo(t.z, 0)}σ `), `«${LISTA.filas[t.k].texto}»`))));
  }

  /* de dónde viene y a dónde va */
  if (I && I.entra) {
    const pal = `«${(I.tokens[I.pico] || "").trim()}»`;
    P.push(h("h4", {}, "De dónde le llega"));
    if (!I.entra.length) P.push(h("p", {}, L === 0 ? "Es de la primera capa: lee las palabras directamente y lo que mezcla la atención." :
      `En ${pal} ninguna neurona activa de las capas anteriores le escribe directamente: le llega por la atención o por muchas aportaciones pequeñas.`));
    else {
      const caps = I.entra_capas.map((v, k) => [k, Math.abs(v)]).filter(x => x[1] > 0).sort((a, b) => b[1] - a[1]).slice(0, 3).map(x => x[0]);
      P.push(h("p", {}, `De ${nf(I.entra_n)} neuronas activas antes que ella en ${pal}, estas son las que más le escriben por los pesos (arcos celestes). Le llega sobre todo de las capas ${caps.join(", ")}.`));
      P.push(filasConex(I.entra, "#7fdcff"));
    }
    P.push(h("h4", {}, "A dónde va"));
    if (I.sale.length) { P.push(h("p", {}, `Escribe en ${nf(I.sale_n)} neuronas activas de capas posteriores; las que más (arcos ámbar):`)); P.push(filasConex(I.sale, "#ffb070")); }
    else P.push(h("p", {}, "No escribe directamente en ninguna neurona activa de las capas posteriores."));
  }
  if (I) P.push(h("p", {}, "En la salida empuja a las palabras:"), h("div", { class: "chips" }, ...I.empuja.map(t => h("span", {}, t))),
    h("p", {}, "y frena:"), h("div", { class: "chips" }, ...I.frena.map(t => h("span", {}, t))));

  /* operarla: qué es, las tres opciones con su valor exacto y qué cambia */
  P.push(h("h4", {}, "Operarla"));
  P.push(h("p", {}, "Operar es cambiar el valor de esta neurona mientras el modelo calcula, en todas las palabras de tu texto. Solo en memoria: los pesos no cambian y «Sin operar» lo deja todo como estaba."));
  const modo = EST[n] == null ? "no" : EST[n] === "media" ? "silencia" : "suma", kAct = typeof EST[n] === "number" ? EST[n] : 0;
  const fmt = x => x == null ? "…" : nf(x, 3);
  const cuenta = kk => I?.a != null ? `k = ${signo(kk, 0) || "0"}  →  a′ = ${fmt(I.a)} ${kk >= 0 ? "+" : "−"} ${Math.abs(kk)} × ${fmt(I.desv)} = ${fmt(I.a + kk * I.desv)}   (z ${signo(I.z + kk, 1) || "0"})` : `k = ${kk}`;
  const out = h("output", {}, cuenta(kAct || 5));
  const opcion = (id, titulo, detalle, extra) => h("label", { class: "op-op" + (modo === id ? " si" : "") },
    h("input", { type: "radio", name: "op-neurona", checked: modo === id, onchange: () => operaNeurona(n, id, id === "suma" ? (kAct || 5) : 0) }),
    h("span", {}, h("b", {}, titulo), h("small", {}, detalle)), extra);
  P.push(h("div", { class: "op-opciones", role: "radiogroup", "aria-label": "Cómo operarla" },
    opcion("no", "Sin operar", `Su valor sale de tu texto: ahora a = ${fmt(I?.a)} (z ${signo(I?.z ?? 0, 1) || "0"}).`),
    opcion("silencia", "Silenciarla", `La llevo a su valor normal: a′ = μ = ${fmt(I?.media)}. Como si no reaccionara a tu texto. Sirve para ver si hacía falta.`),
    opcion("suma", "Sumarle k desviaciones", `a′ = a + k·σ, con σ = ${fmt(I?.desv)}. Con k > 0 la enciendes más; con k < 0 la frenas. Lo normal es estar entre −4 y +4; las muy encendidas llegan a 20–60.`,
      h("span", { class: "k" }, out, h("input", { type: "range", min: "-20", max: "20", step: "1", value: String(kAct || 5), "aria-label": "k, en desviaciones típicas",
        oninput: e => { out.textContent = cuenta(+e.target.value); }, onchange: e => operaNeurona(n, "suma", +e.target.value) })))));
  const nOp = Object.keys(EST).length;
  if (nOp && ULTIMO?.efecto != null) {
    const ef = ULTIMO.efecto, txt = ef < 0.01 ? "No cambia lo que espera escribir." : ef < 0.1 ? "Lo cambia muy poco." : ef < 1 ? "Lo cambia algo." : "Lo cambia mucho.";
    const lista = xs => h("ol", {}, ...(xs || []).slice(0, 4).map(x => h("li", {}, `${vistaTok(x.t)}  ${nf(100 * x.p)} %`)));
    P.push(h("div", { class: "resultado" },
      h("p", { class: "t" }, nOp > 1 ? `Qué cambia, con las ${nOp} neuronas que estás operando` : "Qué cambia"),
      h("p", {}, h("span", { class: "kl" }, `${nf(ef, 2)} bits`), `  ${txt} `,
        h("a", { href: "/matematicas#operadores", target: "_blank", rel: "noopener" }, "(divergencia KL)")),
      h("div", { class: "dos" }, h("div", {}, h("p", { class: "t" }, "Sin operar"), lista(ULTIMO.sin)), h("div", {}, h("p", { class: "t" }, "Operado"), lista(ULTIMO.espera))),
      h("div", { class: "fila" }, h("button", { class: "b fino", onclick: () => comparaFicha(n) }, "Ver qué escribe con y sin")),
      COMP_FICHA?.n === n ? h("div", { class: "comp" },
        h("p", {}, h("b", {}, "Sin operar: "), h("span", { class: "pre" }, COMP_FICHA.texto), COMP_FICHA.antes),
        h("p", {}, h("b", {}, "Operado: "), h("span", { class: "pre" }, COMP_FICHA.texto), COMP_FICHA.despues)) : null));
  }
  P.push(h("p", { class: "ayuda" }, "Una neurona sola casi nunca cambia lo que escribe: las ideas están repartidas entre muchas. Para moverlo de verdad, opera varias a la vez con la zona o con la cirugía de precisión."));
  P.push(h("div", { class: "fila" }, h("button", { class: "b fino", onclick: () => red.centra(n), title: "Mueve la cámara hasta esta neurona" }, "Acercar la cámara a ella")));
  P.push(h("p", { class: "ayuda" }, "Las conexiones son el camino directo por los pesos del MLP (activación × w_out · w_in) en la palabra donde más se enciende. La atención también le trae información y aquí no se ve. ",
    h("a", { href: "/matematicas#ficha", target: "_blank", rel: "noopener" }, "La fórmula")));
  const arriba = f.scrollTop;
  f.replaceChildren(...P);
  if (f.hidden || nueva) { f.hidden = false; f.scrollTop = 0; f.classList.remove("entra"); void f.offsetWidth; f.classList.add("entra"); }
  else f.scrollTop = arriba;
}

/** La frase de la lista que está pasando, encima del cerebro. */
function rotulo(fila, i, total) {
  const r = $("rotulo");
  r.replaceChildren(h("div", {}, h("span", { class: "n" }, `frase ${i + 1} de ${total}`),
    fila.categoria ? h("span", { class: "cat" }, h("i", { style: `background:${colorCat(fila.categoria)}` }), fila.categoria) : null),
    h("div", { class: "t" }, fila.texto));
  r.hidden = false; r.classList.remove("entra"); void r.offsetWidth; r.classList.add("entra");
  clearTimeout(tRotulo);
  const esconde = () => { if (LISTA?.va) tRotulo = setTimeout(esconde, 4000); else r.hidden = true; };
  tRotulo = setTimeout(esconde, 7000);
}
