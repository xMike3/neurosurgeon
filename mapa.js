"use strict";
/* NeuroSurgeon · mapa de zonas. Los cálculos están en mapa.py y motor.py */

const $ = id => document.getElementById(id);
const nf = (v, d = 0) => new Intl.NumberFormat("es", { minimumFractionDigits: d, maximumFractionDigits: d }).format(v);
const poco = v => v < 10 ? nf(v, v < 1 ? 2 : 1) : nf(v);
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
const espera = ms => new Promise(r => setTimeout(r, ms));
const QUIETO = matchMedia("(prefers-reduced-motion: reduce)").matches;
async function api(ruta, cuerpo, metodo) {
  const r = await fetch("/api/" + ruta, cuerpo === undefined && !metodo ? {} : {
    method: metodo || "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(cuerpo ?? {}) });
  const d = await r.json().catch(() => ({ error: "el servidor respondió " + r.status }));
  if (!r.ok) throw new Error(d.error || "el servidor respondió " + r.status);
  return d;
}
function estado(t, error = false) { $("estado").textContent = t; $("estado").classList.toggle("error", error); }
function falla(e) { console.error(e); $("trab").hidden = true; estado("No se pudo: " + e.message, true); }

/** Espera a que acabe el trabajo en segundo plano, contando por dónde va. */
async function trabajo() {
  $("trab").hidden = false;
  try {
    for (;;) {
      const t = await api("trabajo");
      if (!t.activo) { if (t.error) throw new Error(t.error); return t.resultado; }
      estado(t.texto);
      await espera(350);
    }
  } finally { $("trab").hidden = true; }
}

/* ============================================================ datos */
const COLORES = ["#338ced", "#e76624", "#00a888"];   // la misma paleta que la Box (validada para daltonismo en fondo oscuro)
let G = null;            // {n_capas, d_mlp}
let Z = [];              // zonas {id, nombre, grupo, neuronas, ids:Set, ...}
let MAPAS = [], PATRONES = [], FACETAS = [], MAPEOS = [];
let sel = [null, null, null];   // zona en cada color
let elegida = null;
let FOCO = null;         // Map neurona -> intensidad, cuando se está viendo una frase o un estudio

const capaDe = n => Math.floor(n / G.d_mlp);
const perfil = z => { if (!z.perfil) { z.perfil = new Array(G.n_capas).fill(0); for (const n of z.ids) z.perfil[capaDe(n)]++; } return z.perfil; };
const comunes = (a, b) => { const o = []; for (const n of a.ids) if (b.ids.has(n)) o.push(n); return o; };
/** Coincidencias esperadas si cada zona se repartiera al azar dentro de sus capas. */
const esperado = (a, b) => perfil(a).reduce((s, n, L) => s + n * perfil(b)[L] / G.d_mlp, 0);
const activas = () => sel.map((z, k) => z && { z, k }).filter(Boolean);

function prepara(z) {
  z.id = z.grupo + "/" + z.nombre;
  z.ids = new Set(z.neuronas.map(n => n.n));
  z.por = new Map(z.neuronas.map(n => [n.n, n]));
  return z;
}
async function carga() {
  let d = await api("mapa");
  if (d.falta) {
    estado("Calculando el mapa por primera vez (unos 10 minutos)…");
    await api("mapa/calcular", {});
    await trabajo();
    d = await api("mapa");
  }
  MAPAS = d.mapas; PATRONES = d.patrones; FACETAS = d.facetas;
  G = { n_capas: MAPAS[0].n_capas, d_mlp: MAPAS[0].d_mlp };
  $("nombreModelo").textContent = "(" + MAPAS[0].modelo.split("/").pop() + ")";
  const pesos = Z.filter(z => z.grupo === "Solo pesos");
  MAPEOS = d.mapeos || [];
  Z = [...MAPAS.flatMap(m => m.zonas), ...MAPEOS.flatMap(m => m.zonas), ...d.mias, ...pesos].map(prepara);
  sel = sel.map(s => s && (Z.find(z => z.id === s.id) || null));
}

/* ============================================================ selección */
let orden = [];          // colores por antigüedad
function alterna(z) {
  FOCO = null; tokensPinta(null);
  const k = sel.indexOf(z);
  if (k >= 0) { sel[k] = null; orden = orden.filter(x => x !== k); }
  else {
    let hueco = sel.indexOf(null);
    if (hueco < 0) { hueco = orden.shift(); estado(`Quito «${sel[hueco].nombre}» para dejar sitio a «${z.nombre}»`); }
    sel[hueco] = z; orden.push(hueco);
  }
  elegida = null;
  pinta();
}

function pintaLista() {
  const grupos = [...new Set(Z.map(z => z.grupo))].sort((a, b) => ord(a) - ord(b));
  function ord(g) { const i = ["Mis zonas", "Emociones", "Temas", "Solo pesos"].indexOf(g); return i < 0 ? -1 : i; }
  const cabecera = g => {
    const mp = MAPEOS.find(m => m.nombre === g);
    if (!mp) return h("p", { class: "grupo" }, g);
    const v = mp.validacion, bien = v.ic95[0] > v.azar;
    return h("p", { class: "grupo mapeo" }, h("span", {}, g + " "), h("span", { class: bien ? "ok" : "flojo", title: `acierta ${nf(v.acierto * 100)} % (azar ${nf(v.azar * 100)} %)` }, bien ? `✓ ${nf(v.acierto * 100)} %` : `${nf(v.acierto * 100)} %`),
      h("button", { onclick: () => resumen(mp) }, "Resumen"), h("button", { "aria-label": "Borrar el mapeo " + g, onclick: () => borraMapeo(mp) }, "✕"));
  };
  $("zonas").replaceChildren(...grupos.flatMap(g => [cabecera(g),
    ...Z.filter(z => z.grupo === g).map(z => {
      const k = sel.indexOf(z);
      return h("label", { class: "zona" + (z.ids.size ? "" : " nada") },
        h("input", { type: "checkbox", checked: k >= 0, disabled: !z.ids.size, onchange: () => alterna(z) }),
        h("i", { class: "mues", style: k >= 0 ? `background:${COLORES[k]};border-color:${COLORES[k]}` : "" }),
        h("span", {}, z.nombre),
        z.ids.size && g !== "Solo pesos" ? h("button", { class: "est", "aria-label": "Estudiar " + z.nombre, onclick: e => { e.preventDefault(); estudia(z); } }, "Estudiar") : h("span", {}),
        h("span", { class: "n" }, z.ids.size ? nf(z.ids.size) : "sin zona"),
        g === "Mis zonas" || g === "Solo pesos" ? h("button", { class: "x", "aria-label": "Borrar " + z.nombre, onclick: e => { e.preventDefault(); borra(z); } }, "✕") : h("span", {}));
    })]));
}
async function borra(z) {
  try {
    if (z.grupo === "Mis zonas") await api("mapa/zona/" + encodeURIComponent(z.nombre), {}, "DELETE");
    Z = Z.filter(y => y !== z);
    const k = sel.indexOf(z); if (k >= 0) { sel[k] = null; orden = orden.filter(x => x !== k); }
    pinta();
  } catch (e) { falla(e); }
}

function pinta() {
  pintaLista(); pintaRed(); pintaLeyenda(); pintaPerfil(); pintaSolapes(); pintaFichas(); pintaNeuronas();
}
function pintaLeyenda() {
  const a = activas();
  $("leyenda").replaceChildren(...a.map(({ z, k }) => h("span", { class: "it" }, h("i", { class: "pto", style: `background:${COLORES[k]}` }), z.nombre)),
    ...(a.length > 1 ? [h("span", { class: "it" }, h("i", { class: "pto", style: "background:#fff" }), "compartidas")] : []));
}
function pintaRed() {
  const N = G.n_capas * G.d_mlp, cov = new Float32Array(N), cat = new Float32Array(N), mas = new Uint8Array(N), cam = [];
  for (const { z, k } of activas()) {
    const max = Math.max(...z.neuronas.map(n => n.cob ?? Math.abs(n.z) / 12), 0.01);
    for (const n of z.neuronas) {
      const v = FOCO ? (FOCO.get(n.n) ? 0.15 + 0.85 * FOCO.get(n.n) : 0.1) : 0.35 + 0.65 * (n.cob ?? Math.abs(n.z) / 12) / max;
      cov[n.n] = Math.max(cov[n.n], v);
      cat[n.n] = cat[n.n] ? 4 : k + 1; mas[n.n] |= 1 << k;
    }
    const tope = Math.max(1, ...(z.caminos || []).map(c => c.co));
    for (const c of (z.caminos || []).slice(0, 40)) cam.push({ de: c.de, a: c.a, k, f: c.co / tope });
  }
  vista.pinta(cov, cat, cam, mas);
  vista.elige(elegida);
}
function pintaPerfil() {
  const a = activas();
  const tope = Math.max(1, ...a.flatMap(({ z }) => perfil(z)));
  $("perfil").replaceChildren(...a.map(({ z, k }) => h("div", { class: "pf" }, h("span", {}, z.nombre),
    h("div", { class: "celdas" }, ...perfil(z).map((n, L) => h("span", { title: `capa ${L}: ${n} neuronas` },
      h("i", { style: `background:${COLORES[k]};opacity:${n ? 0.15 + 0.85 * n / tope : 0}` })))))),
    ...(a.length ? [h("div", { class: "pf ejes" }, h("span", {}, "capa"), h("div", { class: "celdas" },
      ...Array.from({ length: G.n_capas }, (_, L) => h("span", {}, L % 4 ? "" : String(L)))))] : []));
}
function pintaSolapes() {
  const a = activas(), out = [];
  for (let i = 0; i < a.length; i++) for (let j = i + 1; j < a.length; j++) {
    const c = comunes(a[i].z, a[j].z).length, e = esperado(a[i].z, a[j].z);
    out.push(h("div", { class: "par" }, h("span", {}, `${a[i].z.nombre} y ${a[j].z.nombre}`,
      h("small", {}, `por azar saldrían ${poco(e)}${c > 3 * e && c >= 3 ? `: ${nf(c / Math.max(e, 0.01))} veces más` : ": no se distingue del azar"}`)), h("b", {}, nf(c))));
  }
  $("solapes").replaceChildren(...(out.length ? out : [h("p", { class: "ayuda" }, "Elige al menos dos zonas.")]));
}
function apagadoDe(z) {
  if (z.apagado) return { propio: z.apagado.propio, fondo: z.apagado.fondo, azar: z.apagado.azar };
  const m = MAPAS.find(m => m.nombre === z.grupo);
  if (!m) return null;
  const i = m.apagado.filas.indexOf(z.nombre), A = m.apagado.delta;
  const otros = A[i].slice(0, -1).filter((_, j) => j !== i);
  return { propio: A[i][i], fondo: A[i][A[i].length - 1], azar: A[A.length - 1][i], otros: otros.reduce((s, v) => s + v, 0) / otros.length };
}
function pintaFichas() {
  $("fichas").replaceChildren(...activas().map(({ z, k }) => {
    const filas = [], avisos = [];
    const f = (t, v) => filas.push(h("dt", {}, t), h("dd", {}, v));
    if (z.grupo === "Solo pesos") {
      f("Neuronas más cableadas hacia esas palabras", nf(z.ids.size));
      const mejor = Z.filter(y => y.grupo !== "Solo pesos").map(y => [y, comunes(y, z).length, esperado(y, z)]).filter(t => t[1]).sort((a, b) => b[1] / b[2] - a[1] / a[2]).slice(0, 4);
      for (const [y, c, e] of mejor) f(`También en la zona «${y.nombre}» (azar ${poco(e)})`, nf(c));
      if (!mejor.length) avisos.push("Ninguna de estas neuronas está en las zonas por activación.");
      const tarde = [...z.ids].filter(n => capaDe(n) >= G.n_capas / 2).length;
      avisos.push(`Esto sale sin lanzar prompts. ${tarde} de ${z.ids.size} están en la segunda mitad del modelo: son las que ayudan a escribir la palabra. No demuestra que sean la zona del tema.`);
    } else if (z.acierto != null) {
      f("Neuronas significativas (p < 0,01 corregido)", nf(z.total));
      f("De ellas, solo de esta categoría", nf(z.propias));
      f("Frases del mapeo", nf(z.n_prompts));
      f("Acierta su categoría en frases no vistas", nf(z.acierto * 100) + " %");
      if (z.total === 0) avisos.push("Ninguna neurona destaca frente a las frases neutras: hacen falta más frases o más variadas.");
      if (z.total && z.propias < z.total * 0.2) avisos.push("Casi todas sus neuronas las comparte con otras categorías del mapeo.");
    } else {
      f("Neuronas (por azar saldrían)", `${nf(z.total)} (${poco(z.azar ?? 0)})`);
      f("Coincidencia mínima", z.umbral ? nf(z.umbral * 100) + " %" : "–");
      if (z.auc_fondo != null) f("Reconoce el tema frente a frases neutras", nf(z.auc_fondo, 2));
      if (z.auc_otros != null) f("Reconoce el tema frente a los otros", nf(z.auc_otros, 2));
      if (z.pesos?.length) f("De las 100 que dicen los pesos, están aquí", nf(z.pesos.filter(n => z.ids.has(n)).length));
      const a = apagadoDe(z);
      if (a) { f("Al apagarla, empeora su tema", (a.propio > 0 ? "+" : "") + nf(a.propio, 2)); f("Apagando otras al azar, empeora", (a.azar > 0 ? "+" : "") + nf(a.azar, 2)); }
      if (z.umbral == null) avisos.push("No se distingue del azar: añade más frases.");
      else if (z.total < 30) avisos.push("Zona pequeña: solo hay " + z.n_prompts + " prompts. Con más variantes sería más fiable.");
      if (a && a.propio - Math.max(a.azar, a.otros ?? a.fondo) < 0.05) avisos.push("Apagarla apenas cambia lo que el modelo escribe: responde al tema, pero no está claro que lo cause.");
      if (z.trozos?.length) avisos.push("Trozos de palabra repetidos: " + z.trozos.slice(0, 4).map(t => `«${t[0]}»`).join(", ") + ". Varía el vocabulario.");
    }
    return h("section", { class: "ficha" }, h("h2", {}, h("i", { style: `background:${COLORES[k]}` }), z.nombre), h("dl", {}, ...filas),
      ...avisos.map(t => h("p", { class: "aviso" }, t)),
      h("p", { class: "ayuda" }, z.grupo === "Solo pesos" ? "Palabras usadas:" : "Palabras que empuja la zona (orientativo):"),
      h("p", { class: "chips" }, ...(z.inferido || []).slice(0, 12).map(t => h("span", {}, t))));
  }));
}
function pintaNeuronas() {
  const a = activas(), m = new Map();
  for (const { z, k } of a) for (const n of z.neuronas) { if (!m.has(n.n)) m.set(n.n, { n, ks: [] }); m.get(n.n).ks.push(k); }
  let filas = [...m.values()].sort((x, y) => y.ks.length - x.ks.length || (y.n.cob ?? 0) - (x.n.cob ?? 0));
  const comp = filas.filter(f => f.ks.length > 1).length;
  if (a.length > 1 && comp) filas = filas.filter(f => f.ks.length > 1);
  $("tit-n").textContent = a.length > 1 && comp ? `Neuronas compartidas (${nf(comp)})` : `Neuronas (${nf(filas.length)})`;
  $("ayuda-n").textContent = "Pulsa una para verla en la red.";
  $("neuronas").replaceChildren(...filas.slice(0, 200).map(({ n, ks }) => h("tr", { "data-n": n.n, "aria-selected": String(n.n === elegida), tabindex: "0",
    onclick: () => elige(n.n), onkeydown: e => { if (e.key === "Enter") elige(n.n); } },
    h("td", {}, `${n.capa} · ${n.idx}`),
    h("td", {}, h("span", { class: "ptos", title: ks.map(k => sel[k].nombre).join(" y ") }, ...ks.map(k => h("i", { style: `background:${COLORES[k]}` })))),
    h("td", {}, (n.salta_con || []).join(" ")), h("td", {}, (n.empuja || []).join(" ")))));
}
function elige(n) {
  elegida = elegida === n ? null : n;
  for (const tr of $("neuronas").children) tr.setAttribute("aria-selected", String(+tr.dataset.n === elegida));
  vista.elige(elegida);
  pintaNeuronaEstudio();
  if (elegida != null) document.querySelector(`#neuronas tr[data-n="${n}"]`)?.scrollIntoView({ block: "nearest" });
}

/* ============================================================ frases, listas y estudio */
const TABS = { frase: ["t-frase-tab", "p-frase"], est: ["t-est", "p-est"], comp: ["t-comp", "p-comp"] };
function pestana(q) { for (const [k, [t, p]] of Object.entries(TABS)) { $(t).setAttribute("aria-selected", String(k === q)); $(p).hidden = k !== q; } }
for (const [k, [t]] of Object.entries(TABS)) $(t).onclick = () => { pestana(k); if (k === "est" && !EST) estudia(sel.find(z => z && z.grupo !== "Solo pesos") || Z.find(z => z.ids.size)); };

/** Junta los trozos del modelo en palabras: [{txt, i:[índices de token]}] */
function palabras(tokens) {
  const out = [];
  tokens.forEach((t, i) => { if (!out.length || /^\s/.test(t) || /^[^\p{L}\p{N}]+$/u.test(t)) out.push({ txt: t, i: [i] }); else { const u = out[out.length - 1]; if (/[^\p{L}\p{N}]$/u.test(u.txt)) out.push({ txt: t, i: [i] }); else { u.txt += t; u.i.push(i); } } });
  return out;
}
/** Cuántas neuronas de la zona alcanzan su pico en cada palabra. */
function porPalabra(p, ids) {
  const c = new Map();
  for (const [n, pos] of Object.entries(p.pos)) if (ids.has(+n)) c.set(pos, (c.get(pos) || 0) + 1);
  return palabras(p.tokens).map(w => ({ ...w, n: w.i.reduce((s, i) => s + (c.get(i) || 0), 0) }));
}
const rgb = k => ["57 135 229", "217 89 38", "25 158 112"][k];
function tiñe(p, z, k) {
  const ws = porPalabra(p, z.ids), mx = Math.max(1, ...ws.map(w => w.n));
  return ws.map(w => h("span", { class: "pal", title: w.n ? `${w.n} neuronas de «${z.nombre}»` : null, style: w.n ? `background:rgb(${rgb(k)} / ${(0.15 + 0.6 * w.n / mx).toFixed(2)})` : "" }, w.txt));
}
function tokensPinta(p, z, k) { $("actual").replaceChildren(...(p ? (z ? tiñe(p, z, k) : [p.texto || p.tokens.join("")]) : [])); }

/* --- una frase */
let LISTA = [];          // resultados lanzados
const clara = o => o.fraccion > o.maximo && o.z >= 3;
function filaZona(o, tope, veces) {
  return h("button", { class: "rk" + (clara(o) ? " si" : ""), title: `enciende ${nf(o.fraccion * 100, 1)} % de la zona; una frase neutra, ${nf(o.normal * 100, 1)} % (máximo ${nf(o.maximo * 100, 1)} %)`,
    onclick: () => { const z = Z.find(z => z.id === o.id); if (z) { sel = [z, null, null]; orden = [0]; pinta(); if (ULT) tokensPinta(ULT, z, 0); } } },
    h("span", {}, o.nombre), h("i", {}, h("b", { style: `width:${Math.max(0, Math.round(100 * o.z / tope))}%` })), h("span", { class: "v" }, veces));
}
const veces = o => o.normal > 0.002 ? "×" + nf(o.fraccion / o.normal, o.fraccion / o.normal < 10 ? 1 : 0) : nf(o.fraccion * 100) + " %";
let ULT = null;
function muestra(r) {
  ULT = r;
  const tope = Math.max(6, ...r.zonas.map(o => o.z)), cl = r.zonas.filter(clara);
  $("ay-frase").textContent = cl.length ? "En negrita, las zonas que superan a todas las frases neutras de referencia. El número es cuántas veces más que lo normal."
    : "Ninguna zona supera a las frases neutras: el modelo no la sitúa en ninguno de estos dominios.";
  $("rank").replaceChildren(...r.zonas.slice(0, 8).map(o => filaZona(o, tope, veces(o))));
  FOCO = new Map(r.encendidas.map(n => [n, 1]));
  if ($("m-auto").checked) { const zs = cl.slice(0, 3).map(o => Z.find(z => z.id === o.id)); sel = [zs[0] || null, zs[1] || null, zs[2] || null]; orden = zs.map((_, i) => i); elegida = null; }
  pinta(); vista.destello(r.encendidas);
  const k = sel.findIndex(Boolean);
  tokensPinta(r, k >= 0 ? sel[k] : null, k);
  estado(`Enciende ${nf(r.encendidas.length)} neuronas` + (cl.length ? `. Domina «${cl[0].nombre}»` : ". Ningún dominio claro"));
}
$("f-frase").onsubmit = async e => {
  e.preventDefault();
  const t = $("t-frase").value.trim();
  if (!t) return;
  repro.para(); pestana("frase"); estado("Leyendo la frase… (la primera vez carga el modelo)");
  try { muestra(await api("mapa/frase", { texto: t })); } catch (err) { falla(err); }
};

/* --- reproductor común a listas y estudio */
const repro = (() => {
  let items = [], i = -1, va = false, gen = 0, ver = null;
  function bot() { $("repro").hidden = !items.length; $("r-play").textContent = va ? "Pausa" : i >= items.length - 1 ? "Repetir" : "Seguir"; $("r-cuenta").textContent = items.length ? `${i + 1} de ${items.length}` : ""; }
  async function en(k) { i = Math.max(0, Math.min(items.length - 1, k)); bot(); await ver(items[i], i, items); }
  async function corre(desde) {
    const g = ++gen; va = true;
    try { for (let k = desde; k < items.length && va && g === gen; k++) { await en(k); if (k < items.length - 1) await espera(+$("r-vel").value * 1000); } }
    catch (e) { falla(e); }
    if (g === gen) { va = false; bot(); }
  }
  $("r-play").onclick = () => { if (va) { va = false; gen++; bot(); } else corre(i >= items.length - 1 ? 0 : i + 1); };
  $("r-ant").onclick = () => { va = false; gen++; en(i - 1).catch(falla); };
  $("r-sig").onclick = () => { va = false; gen++; en(i + 1).catch(falla); };
  $("r-vel").oninput = e => { $("r-velo").textContent = nf(+e.target.value, 2) + " s"; };
  $("r-velo").textContent = "1,50 s";
  return { lanza(its, fn) { items = its; ver = fn; i = -1; corre(0); }, en(k) { va = false; gen++; return en(k); }, carga(its, fn) { gen++; va = false; items = its; ver = fn; i = -1; bot(); },
    para() { gen++; va = false; items = []; bot(); } };
})();

/* --- lista de prompts */
function frasesDe(t) { return Object.values(lee(t, "lista")).flat().map(p => p.texto); }
function cuentaLista() { try { const n = frasesDe($("l-texto").value).length; $("l-cuenta").textContent = n ? `${n} frases listas.` : "Escribe o abre una lista."; return n; } catch (e) { $("l-cuenta").textContent = "No entiendo el archivo: " + e.message; return 0; } }
// Frases que NO se usaron para encontrar ninguna zona: con las mismas, acertar no probaría nada.
const EJEMPLO = `# síntoma
Se me ha caído un empaste y me molesta al masticar.
El niño ya tiene dos muelas picadas.
Me sangra la boca cuando me lavo los dientes.

# carrera
Terminó la facultad y se especializó en maxilofacial.
Hizo las prácticas poniendo ortodoncias a adolescentes.

# recambios
El laboratorio nos envió las prótesis y las fundas.
Faltan guantes, baberos y anestesia en la consulta.

# en la consulta
La caries llegó hasta el nervio y hubo que anestesiar.
Se puso la férula antes de dormir porque aprieta la mandíbula.
El blanqueamiento me dejó los incisivos muy sensibles.`;
function ejemploLista() { $("l-texto").value = EJEMPLO; cuentaLista(); }
$("lista").onclick = () => { cuentaLista(); $("d-lista").showModal(); };
$("l-texto").oninput = cuentaLista;
$("l-cerrar").onclick = () => $("d-lista").close();
$("l-ejemplo").onclick = ejemploLista;
$("l-archivo").onclick = () => $("l-file").click();
$("l-file").onchange = async e => { const f = e.target.files[0]; e.target.value = ""; if (f) { $("l-texto").value = await f.text(); cuentaLista(); } };
$("f-lista").onsubmit = e => {
  e.preventDefault();
  if (!cuentaLista()) return;
  $("d-lista").close(); pestana("frase"); LISTA = []; $("s-lista").hidden = false; pintaLista2();
  repro.lanza(frasesDe($("l-texto").value).map(texto => ({ texto, r: null })), async (it, k) => {
    if (!it.r) { estado(`Lanzando: ${it.texto}`); it.r = await api("mapa/frase", { texto: it.texto }); LISTA.push(it.r); }
    muestra(it.r); pintaLista2(k);
  });
};
function pintaLista2(actual) {
  const m = new Map();
  for (const r of LISTA) for (const o of r.zonas) { const a = m.get(o.id) || { ...o, z: 0, fraccion: 0, claras: 0 }; a.z += o.z / LISTA.length; a.fraccion += o.fraccion / LISTA.length; a.claras += clara(o); m.set(o.id, a); }
  const orden2 = [...m.values()].sort((a, b) => b.z - a.z), tope = Math.max(6, ...orden2.map(o => o.z));
  $("rank-lista").replaceChildren(...orden2.slice(0, 6).map(o => h("button", { class: "rk" + (o.claras >= LISTA.length / 2 ? " si" : ""), title: `clara en ${o.claras} de ${LISTA.length} frases`, onclick: () => { const z = Z.find(z => z.id === o.id); if (z) { FOCO = null; sel = [z, null, null]; orden = [0]; pinta(); } } },
    h("span", {}, o.nombre), h("i", {}, h("b", { style: `width:${Math.max(0, Math.round(100 * o.z / tope))}%` })), h("span", { class: "v" }, `${o.claras}/${LISTA.length}`))));
  $("registro").replaceChildren(...LISTA.map((r, k) => { const c = r.zonas.filter(clara); return h("li", {}, h("button", { "aria-current": String(k === actual), onclick: () => repro.en(k).catch(falla) },
    r.texto, h("small", {}, c.length ? c.slice(0, 3).map(o => o.nombre).join(", ") : "ningún dominio claro"))); }));
}
$("x-lista").onclick = () => {
  const q = v => `"${String(v).replace(/"/g, '""')}"`, n = v => String(v).replace(".", ",");
  const t = "\ufeff" + ["frase;zona;grupo;fraccion;normal;z;supera_neutras", ...LISTA.flatMap(r => r.zonas.map(o => [q(r.texto), q(o.nombre), o.grupo, n(o.fraccion), n(o.normal), n(o.z), clara(o) ? 1 : 0].join(";")))].join("\r\n");
  const a = h("a", { href: URL.createObjectURL(new Blob([t], { type: "text/csv" })), download: "lista_zonas.csv" }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
};

/* --- estudiar una zona */
let EST = null;          // {z, prompts}
async function estudia(z) {
  if (!z) return;
  repro.para(); pestana("est"); FOCO = null; sel = [z, null, null]; orden = [0]; elegida = null;
  $("e-zona").replaceChildren(...[...new Set(Z.map(y => y.grupo))].filter(g => g !== "Solo pesos").filter(g => Z.some(y => y.grupo === g && y.ids.size)).map(g => h("optgroup", { label: g }, ...Z.filter(y => y.grupo === g && y.ids.size).map(y => h("option", { value: y.id }, y.nombre)))));
  $("e-zona").value = z.id; $("e-prompts").replaceChildren(); $("e-pal").replaceChildren();
  pinta(); tokensPinta(null); estado(`Cargando los prompts de «${z.nombre}»…`);
  try {
    const prompts = await api("mapa/estudia", { id: z.id });
    EST = { z, prompts };
    pintaEstudio(); repro.carga(prompts, verPrompt);
    estado(`«${z.nombre}»: ${nf(z.ids.size)} neuronas, encontradas con ${prompts.length} prompts`);
  } catch (e) { falla(e); }
}
$("e-zona").onchange = e => estudia(Z.find(z => z.id === e.target.value));
$("e-play").onclick = () => { if (EST) repro.lanza(EST.prompts, verPrompt); };
function pintaEstudio(actual) {
  const { z, prompts } = EST;
  $("e-ay").textContent = `${nf(z.ids.size)} neuronas (por azar saldrían ${poco(z.azar ?? 0)}). Coinciden en al menos el ${nf((z.umbral || 0) * 100)} % de sus prompts.`;
  $("e-prompts").replaceChildren(...prompts.map((p, k) => h("li", {}, h("button", { "aria-current": String(k === actual), onclick: () => repro.en(k).catch(falla) }, ...tiñe(p, z, 0),
    h("small", {}, h("span", {}, p.faceta), h("span", {}, `enciende ${nf(100 * Object.keys(p.pos).length / z.ids.size)} % de la zona`))))));
  const c = new Map();
  for (const p of prompts) for (const w of porPalabra(p, z.ids)) { const t = w.txt.trim().toLowerCase().replace(/[^\p{L}\p{N}]+$/u, ""); if (w.n && t) c.set(t, (c.get(t) || 0) + w.n); }
  $("e-pal").replaceChildren(...[...c].sort((a, b) => b[1] - a[1]).slice(0, 18).map(([t, n]) => h("span", {}, t, h("small", {}, nf(n)))));
  pintaNeuronaEstudio();
}
/** Enseña un prompt y acumula: cada neurona brilla según en cuántos prompts ha coincidido hasta ahora. */
async function verPrompt(p, k, items) {
  const { z } = EST, ac = new Map();
  for (const q of items.slice(0, k + 1)) for (const n of Object.keys(q.pos)) ac.set(+n, (ac.get(+n) || 0) + 1 / (k + 1));
  FOCO = ac; sel = [z, null, null]; orden = [0];
  pintaRed(); vista.destello(p.encendidas); tokensPinta(p, z, 0);
  for (const [j, b] of [...$("e-prompts").querySelectorAll("button")].entries()) { b.setAttribute("aria-current", String(j === k)); if (j === k) b.scrollIntoView({ block: "nearest" }); }
  estado(`Prompt ${k + 1} de ${items.length}: enciende ${nf(Object.keys(p.pos).length)} de ${nf(z.ids.size)} neuronas de la zona`);
}
function pintaNeuronaEstudio() {
  const n = EST && elegida != null && EST.z.por.get(elegida);
  $("s-neu").hidden = !n;
  if (!n) return;
  const otras = Z.filter(y => y !== EST.z && y.grupo !== "Solo pesos" && y.ids.has(n.n)).map(y => y.nombre);
  $("e-ntit").textContent = `Neurona ${n.capa} · ${n.idx}`;
  $("e-neu").replaceChildren(h("div", {}, "Coincide en el ", h("b", {}, nf(n.cob * 100) + " %"), otras.length ? h("span", {}, " y también está en ", h("b", {}, otras.join(", "))) : " y solo está en esta zona"),
    h("div", {}, "Empuja a: ", h("b", {}, (n.empuja || []).join(" "))),
    ...EST.prompts.map(p => { const i = p.pos[n.n]; if (i == null) return null; const w = palabras(p.tokens).find(w => w.i.includes(i)); return h("div", {}, "Salta en ", h("b", {}, w.txt.trim()), ": ", p.texto); }).filter(Boolean));
}

/* ============================================================ matrices */
$("ver-matriz").onclick = () => {
  const zs = Z.filter(z => z.ids.size && z.grupo !== "Solo pesos");
  const tope = Math.log(1 + Math.max(1, ...zs.flatMap((a, i) => zs.map((b, j) => i === j ? 0 : comunes(a, b).length))));
  $("mat-sol").replaceChildren(
    h("thead", {}, h("tr", {}, h("th", {}), ...zs.map(z => h("th", {}, z.nombre)))),
    h("tbody", {}, ...zs.map((a, i) => h("tr", {}, h("th", {}, a.nombre), ...zs.map((b, j) => {
      const c = comunes(a, b).length;
      if (i === j) return h("td", { class: "dia", title: `${a.nombre}: ${c} neuronas` }, nf(c));
      const t = Math.log(1 + c) / tope;
      return h("td", { style: c ? `background:rgb(217 89 38 / ${0.12 + 0.75 * t})` : "" },
        h("button", { title: `${a.nombre} y ${b.nombre}: ${c} compartidas, por azar ${poco(esperado(a, b))}`, onclick: () => { sel = [a, b, null]; orden = [0, 1]; elegida = null; FOCO = null; $("d-mat").close(); pestana("comp"); pinta(); } }, c ? nf(c) : "·"));
    })))));
  const k = MAPAS[0].apagado.k;
  $("ay-ap").textContent = `Cada fila apaga las ${k} neuronas principales de una zona (${nf(100 * k / (G.n_capas * G.d_mlp), 2)} % de la red), buscadas en la mitad de las facetas. Cada columna es texto de un tema en la otra mitad. Es la media de ${MAPAS[0].apagado.cortes.length} repartos. El número es cuánto empeora el modelo al predecirlo (NLL por token). Si la zona fuera la causa, la diagonal destacaría.`;
  $("mat-ap").replaceChildren(...MAPAS.map(m => {
    const A = m.apagado, n = A.filas.length - 1;
    const mx = Math.max(0.05, ...A.delta.flat().map(Math.abs)), g = A.cortes.map(c => c.gana), p = A.cortes.map(c => c.propio);
    return h("div", {}, h("p", { class: "ayuda" }, `${m.nombre}: su propio tema empeora ${nf(A.media.propio, 3)} de media (entre ${nf(Math.min(...p), 3)} y ${nf(Math.max(...p), 3)} según el reparto); los demás, ${nf(A.media.otros, 3)}; apagando al azar, ${nf(A.media.azar, 3)}. En ${A.media.gana} de ${n} temas la zona que más daña es la suya (entre ${Math.min(...g)} y ${Math.max(...g)} según el reparto).`),
      h("div", { class: "tabla grandeT" }, h("table", { class: "mat" },
        h("thead", {}, h("tr", {}, h("th", {}), ...A.columnas.map(c => h("th", {}, c)))),
        h("tbody", {}, ...A.filas.map((f, i) => h("tr", {}, h("th", {}, f), ...A.delta[i].map((v, j) => {
          const t = Math.abs(v) / mx;
          return h("td", { title: `apagar ${f}, texto de ${A.columnas[j]}`, style: `background:rgb(${v >= 0 ? "217 89 38" : "57 135 229"} / ${(0.06 + 0.8 * t).toFixed(2)});${i === j ? "outline:1px solid #eceae6;outline-offset:-1px" : ""}` }, nf(v, 2));
        })))))));
  }));
  $("d-mat").showModal();
};
$("m-cerrar").onclick = () => $("d-mat").close();

/* ============================================================ importar */
const plantillaTxt = () => FACETAS.map((f, i) => `# ${f}\n${PATRONES[i].replace("{x}", "___")}\n${PATRONES[i].replace("{x}", "___")}`).join("\n\n");

function celdasCSV(t) {
  const cab = t.slice(0, t.search(/\r?\n|$/)), sep = [";", "\t", ","].sort((a, b) => cab.split(b).length - cab.split(a).length)[0];
  const filas = []; let f = [], c = "", q = false;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (q) { if (ch === '"') { if (t[i + 1] === '"') { c += '"'; i++; } else q = false; } else c += ch; }
    else if (ch === '"' && c === "") q = true;
    else if (ch === sep) { f.push(c); c = ""; }
    else if (ch === "\n") { f.push(c); filas.push(f); f = []; c = ""; }
    else if (ch !== "\r") c += ch;
  }
  if (c || f.length) { f.push(c); filas.push(f); }
  return filas;
}
/** Texto importado -> {nombre de zona: [{faceta, texto}]} */
function lee(t, nombre) {
  t = t.replace(/^﻿/, "").trim();
  const out = {}, pon = (z, faceta, texto) => {
    texto = (texto || "").trim().replace(/\s+/g, " ");
    z = (z || "").trim().replace(/[^\p{L}\p{N}_\- ]/gu, " ").replace(/\s+/g, " ").trim().slice(0, 60);
    if (texto && !texto.includes("___")) (out[z] ??= []).push({ faceta: (faceta || "").trim(), texto });
  };
  if (/^[[{]/.test(t)) {
    const d = JSON.parse(t);
    if (Array.isArray(d)) for (const p of d) typeof p === "string" ? pon(nombre, "", p) : pon(p.dominio || nombre, p.faceta, p.prompt || p.texto);
    else for (const f of d.facetas || []) for (const x of f.dominio || []) pon(nombre || d.dominio, f.nombre, (f.patron || "{x}").replace("{x}", x));
    return out;
  }
  const cab = t.split(/\r?\n/, 1)[0].toLowerCase();
  if (/(^|[;,\t"])prompt("|[;,\t]|$)/.test(cab)) {
    const [c, ...filas] = celdasCSV(t), k = n => c.findIndex(x => x.trim().toLowerCase() === n);
    const kp = k("prompt"), kf = k("faceta"), kd = k("dominio");
    for (const f of filas) pon((kd >= 0 && f[kd]) || nombre, kf >= 0 ? f[kf] : "", f[kp]);
    return out;
  }
  let faceta = "";
  for (const l of t.split(/\r?\n/)) l.trim().startsWith("#") ? faceta = l.replace(/^\s*#+\s*/, "") : pon(nombre, faceta, l);
  return out;
}
function cuenta() {
  try {
    const d = lee($("i-texto").value, $("i-nombre").value), ks = Object.keys(d), n = ks.reduce((s, k) => s + d[k].length, 0);
    $("i-cuenta").textContent = !n ? "Aún no hay frases rellenas." : `${n} frases listas` + (ks.length > 1 ? ` en ${ks.length} zonas: ${ks.join(", ")}` : "") + (ks.some(k => d[k].length < 4) ? ". Hacen falta al menos 4 por zona." : n < 12 ? ". Mejor con 12 o más." : ".");
    return d;
  } catch (e) { $("i-cuenta").textContent = "No entiendo el archivo: " + e.message; return {}; }
}
$("i-texto").oninput = $("i-nombre").oninput = cuenta;
$("importar").onclick = () => { if (!$("i-texto").value.trim()) $("i-texto").value = plantillaTxt(); cuenta(); $("d-imp").showModal(); };
$("i-cerrar").onclick = () => $("d-imp").close();
$("i-archivo").onclick = () => $("i-file").click();
async function abre(f) {
  if (!f) return;
  $("i-texto").value = await f.text();
  if (!$("i-nombre").value) $("i-nombre").value = f.name.replace(/\.[^.]+$/, "").replace(/[^\p{L}\p{N}_\- ]/gu, " ");
  if (!$("d-imp").open) $("d-imp").showModal();
  cuenta();
}
$("i-file").onchange = e => { abre(e.target.files[0]).catch(falla); e.target.value = ""; };
addEventListener("dragover", e => { e.preventDefault(); $("d-imp").classList.add("encima"); });
addEventListener("dragleave", () => $("d-imp").classList.remove("encima"));
addEventListener("drop", async e => {
  e.preventDefault(); $("d-imp").classList.remove("encima");
  const f = e.dataTransfer.files[0];
  if (f && $("d-lista").open) { $("l-texto").value = await f.text(); cuentaLista(); }
  else if (f && $("d-masivo").open) { $("m-texto").value = await f.text(); if (!$("m-nombre").value) $("m-nombre").value = limpiaCat(f.name.replace(/\.[^.]+$/, "")); actualizaMasivo(); }
  else abre(f).catch(falla);
});
$("i-plantilla").onclick = () => {
  const q = v => `"${v.replace(/"/g, '""')}"`;
  const t = "﻿dominio;faceta;prompt\r\n" + FACETAS.flatMap((f, i) => [1, 2].map(() => ["mi tema", f, PATRONES[i].replace("{x}", "___")].map(q).join(";"))).join("\r\n");
  const a = h("a", { href: URL.createObjectURL(new Blob([t], { type: "text/csv" })), download: "plantilla_prompts.csv" });
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
};
$("i-ejemplo").onclick = async () => {
  try {
    const p = await api("plantillas/dentistas");
    $("i-nombre").value = "dentistas mio";
    $("i-texto").value = p.facetas.map(f => `# ${f.nombre}\n` + f.dominio.map(x => f.patron.replace("{x}", x)).join("\n")).join("\n\n");
    cuenta();
  } catch (e) { falla(e); }
};
$("f-imp").onsubmit = async e => {
  e.preventDefault();
  const d = cuenta();
  const ks = Object.keys(d);
  if (!ks.length || ks.some(k => !k)) { $("i-cuenta").textContent = ks.length ? "Ponle nombre a la zona." : "Aún no hay frases rellenas."; return; }
  if (ks.some(k => d[k].length < 4)) return;
  $("d-imp").close();
  try {
    await api("mapa/zona", { zonas: d });
    const hechas = await trabajo();
    await carga(); pintaLista();
    for (const z of hechas) await anima(z);
    $("i-texto").value = ""; $("i-nombre").value = "";
  } catch (err) { falla(err); }
};
/** Enseña cada prompt encendiéndose y cómo se va quedando lo que coincide. */
async function anima(z) {
  const zona = Z.find(y => y.grupo === "Mis zonas" && y.nombre === z.nombre);
  const N = G.n_capas * G.d_mlp, cov = new Float32Array(N), cat = new Float32Array(N), mas = new Uint8Array(N);
  const paso = Math.max(160, Math.min(700, 12000 / z.prompts.length));
  for (let i = 0; i < z.prompts.length && !QUIETO; i++) {
    $("actual").textContent = z.prompts[i];
    estado(`${z.nombre}: prompt ${i + 1} de ${z.prompts.length}, enciende ${nf(z.encendidas[i].length)} neuronas`);
    for (const n of z.encendidas[i]) { cov[n] += 1 / z.prompts.length; cat[n] = 2; mas[n] = 7; }
    vista.pinta(cov.slice(), cat, [], mas); vista.destello(z.encendidas[i]);
    await espera(paso);
  }
  $("actual").textContent = "";
  FOCO = null;
  if (zona?.ids.size) { if (!sel.includes(zona)) alterna(zona); else pinta(); estado(`Zona «${z.nombre}»: ${nf(z.total)} neuronas (por azar, ${poco(z.azar)})`); }
  else { pinta(); estado(`«${z.nombre}»: no hay zona que se distinga del azar. Añade más frases o varíalas.`); }
}

/* ============================================================ solo pesos */
$("fpesos").onsubmit = async e => {
  e.preventDefault();
  const t = $("tpesos").value.trim();
  if (!t) return;
  try {
    await api("mapa/palabras", { texto: t });
    const r = await trabajo();
    const nombre = r.tokens.slice(0, 3).join(" ");
    Z = Z.filter(z => !(z.grupo === "Solo pesos" && z.nombre === nombre));
    const z = prepara({ nombre, grupo: "Solo pesos", neuronas: r.neuronas, caminos: [], inferido: [...new Set(r.tokens)] });
    Z.push(z); alterna(z); $("tpesos").value = "";
    estado(`Leídos los pesos: las 100 neuronas más cableadas hacia «${[...new Set(r.tokens)].join(", ")}»`);
  } catch (err) { falla(err); }
};

/* ============================================================ red en 3D: el mismo visor que la Box (red3d.js) */
const rgbHex = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255);
const red = Red3D($("lienzo"), { etiquetas: $("etiquetas"), alPulsar: c => { if (c) elige(c.n); }, alPasar: globoRed });
let DIBUJO = null;        // lo último que se pintó, para repintar al cambiar los modos
const vista = {
  construye: (l, d) => red.construye(l, d),
  /** cov [N] 0..1 fuerza en la zona; cat [N] 1..3 zona, 4 compartida; cam caminos {de, a, k, f}. */
  pinta(cov, cat, cam) { DIBUJO = { cov, cat, cam }; dibuja(); },
  /** Lo que enciende la frase actual: aro celeste y una onda. */
  destello(ids) { if (!ids?.length) return; red.enciende(ids, ids.map(() => 8)); red.pinta(ids); },
  elige(n) { if (n !== vista._n) { red.marca(n); vista._n = n; } },   // ir a ella: doble clic o «Ir a ella»
};
function dibuja() {
  if (!DIBUJO) return;
  const { cov, cat, cam } = DIBUJO, N = cov.length, tin = new Float32Array(N * 3), zon = new Float32Array(N), cols = COLORES.map(rgbHex);
  for (let n = 0; n < N; n++) {
    if (!cov[n]) continue;
    tin.set(cat[n] === 4 ? [0.97, 0.95, 0.9] : cols[Math.max(1, cat[n]) - 1], n * 3);
    if (cat[n] === 4) zon[n] = 1;                     // compartida: borde blanco
  }
  red.acumula({ frac: cov, tinte: tin, zona: zon, foco: $("m-solo").checked });
  red.caminos($("m-caminos").checked && !$("m-solo").checked ? cam.map(e => ({ de: e.de, a: e.a, f: e.f })) : []);
}
$("m-solo").onchange = dibuja;
$("m-caminos").onchange = dibuja;
$("m-angulo").onclick = () => red.encuadra();
function globoRed(c) {
  const g = $("globo");
  if (!c) { g.hidden = true; return; }
  const en = activas().filter(({ z }) => z.ids.has(c.n)), d = en.length ? en[0].z.neuronas.find(x => x.n === c.n) : null;
  g.replaceChildren(h("b", {}, `capa ${Math.floor(c.n / G.d_mlp)} · #${c.n % G.d_mlp}`),
    h("div", {}, en.length ? "en: " + en.map(({ z }) => z.nombre).join(" y ") : "no está en las zonas elegidas"),
    d?.salta_con ? h("div", {}, "salta con: " + d.salta_con.join(", ")) : null,
    d?.empuja ? h("div", {}, "empuja a: " + d.empuja.join(", ")) : null,
    h("div", { style: "color:#8d8b85;font-size:11.5px;margin-top:3px" }, "clic: estudiarla · doble clic: ir a ella"));
  g.hidden = false;
  const W = $("centro").clientWidth, H = $("centro").clientHeight;
  g.style.left = Math.min(c.x + 14, W - g.offsetWidth - 8) + "px"; g.style.top = Math.min(c.y + 14, H - g.offsetHeight - 8) + "px";
}

/* ============================================================ mapeo masivo */
let FILAS = [];          // [{texto, categoria}]
const COL_PROMPT = ["prompt", "frase", "texto", "text", "sentence"], COL_CAT = ["categoria", "categoría", "category", "label", "etiqueta", "dominio", "tema"];
function leeMasivo(t) {
  t = t.replace(/^\ufeff/, "").trim();
  if (!t) return [];
  if (/^[[{]/.test(t)) {
    const d = JSON.parse(t), arr = Array.isArray(d) ? d : d.filas || d.prompts || [];
    return arr.map(o => typeof o === "string" ? { texto: o, categoria: "" } : { texto: o.prompt ?? o.texto ?? o.text ?? "", categoria: o.categoria ?? o.category ?? o.label ?? o.etiqueta ?? "" });
  }
  const cab = t.split(/\r?\n/, 1)[0].toLowerCase();
  if (COL_PROMPT.some(c => cab.includes(c)) && /[;,\t]/.test(cab)) {
    const [c, ...filas] = celdasCSV(t), lw = c.map(x => x.trim().toLowerCase());
    const kp = lw.findIndex(x => COL_PROMPT.includes(x)), kc = lw.findIndex(x => COL_CAT.includes(x));
    if (kp < 0) throw new Error("no encuentro la columna «prompt»");
    return filas.map(f => ({ texto: (f[kp] || "").trim(), categoria: kc >= 0 ? (f[kc] || "").trim() : "" }));
  }
  let cat = ""; const out = [];
  for (const l of t.split(/\r?\n/)) { const s = l.trim(); if (!s) continue; if (s.startsWith("#")) cat = s.replace(/^#+\s*/, ""); else out.push({ texto: s, categoria: cat }); }
  return out;
}
const limpiaCat = c => (c || "").replace(/[^\p{L}\p{N}_\- ]/gu, " ").replace(/\s+/g, " ").trim().slice(0, 60);
function actualizaMasivo() {
  try { FILAS = leeMasivo($("m-texto").value).map(f => ({ texto: f.texto.replace(/\s+/g, " ").trim(), categoria: limpiaCat(f.categoria) })).filter(f => f.texto && !f.texto.includes("___")); }
  catch (e) { FILAS = []; $("m-cuenta").textContent = "No entiendo el texto: " + e.message; return; }
  pintaMasivo();
}
function pintaMasivo() {
  const cats = new Map();
  for (const f of FILAS) cats.set(f.categoria, (cats.get(f.categoria) || 0) + 1);
  const lista = [...cats].sort((a, b) => b[1] - a[1]);
  $("m-cats").replaceChildren(...(lista.length ? [h("table", {}, h("tbody", {}, ...lista.map(([c, n]) => h("tr", {},
    h("td", {}, h("input", { type: "text", value: c, "aria-label": "Nombre de la categoría", placeholder: "sin categoría", onchange: e => { const nuevo = limpiaCat(e.target.value); FILAS.forEach(f => { if (f.categoria === c) f.categoria = nuevo; }); pintaMasivo(); } })),
    h("td", { class: n < 10 || !c ? "corto" : "" }, nf(n))))))] : []));
  const sin = cats.get("") || 0, cortas = lista.filter(([c, n]) => c && n < 10).map(([c]) => c);
  $("m-cuenta").textContent = !FILAS.length ? "Aún no hay frases." :
    `${nf(FILAS.length)} frases en ${nf(lista.filter(([c]) => c).length)} categorías` + (sin ? `. ${nf(sin)} sin categoría: se ignorarán (etiquétalas a mano)` : "") +
    (cortas.length ? `. Con menos de 10 frases: ${cortas.join(", ")}` : "") + (FILAS.length < 400 ? ". Menos de un minuto de cálculo." : `. Unos ${nf(Math.round(FILAS.length / 400))} minutos de cálculo.`);
  muestra();
}
function muestra() {
  const q = $("m-busca").value.trim().toLowerCase(), m = FILAS.filter(f => !q || f.texto.toLowerCase().includes(q));
  $("m-muestra").replaceChildren(...m.slice(0, 40).map(f => h("li", {}, f.texto, " ", h("b", {}, "→ " + (f.categoria || "sin categoría")))));
  $("m-etiqueta").textContent = q ? `Etiquetar ${nf(m.length)}` : "Etiquetar";
}
$("masivo").onclick = () => { actualizaMasivo(); $("d-masivo").showModal(); };
$("m-cerrar").onclick = () => $("d-masivo").close();
$("m-texto").oninput = actualizaMasivo;
$("m-busca").oninput = muestra;
$("m-archivo").onclick = () => $("m-file").click();
$("m-file").onchange = async e => { const f = e.target.files[0]; e.target.value = ""; if (!f) return; $("m-texto").value = await f.text(); if (!$("m-nombre").value) $("m-nombre").value = limpiaCat(f.name.replace(/\.[^.]+$/, "")); actualizaMasivo(); };
$("m-etiqueta").onclick = () => {
  const q = $("m-busca").value.trim().toLowerCase(), a = limpiaCat($("m-a").value);
  if (!q || !a) { $("m-cuenta").textContent = "Escribe qué deben contener y a qué categoría pasan."; return; }
  let n = 0; FILAS.forEach(f => { if (f.texto.toLowerCase().includes(q)) { f.categoria = a; n++; } });
  $("m-texto").value = "prompt;categoria\n" + FILAS.map(f => `"${f.texto.replace(/"/g, '""')}";"${f.categoria}"`).join("\n");
  pintaMasivo(); $("m-cuenta").textContent = `${nf(n)} frases pasan a «${a}». ` + $("m-cuenta").textContent;
};
$("f-masivo").onsubmit = async e => {
  e.preventDefault();
  const nombre = limpiaCat($("m-nombre").value), filas = FILAS.filter(f => f.categoria);
  if (!nombre) { $("m-cuenta").textContent = "Ponle nombre al mapeo."; return; }
  if (new Set(filas.map(f => f.categoria)).size < 2) { $("m-cuenta").textContent = "Hacen falta al menos 2 categorías."; return; }
  $("d-masivo").close();
  try {
    await api("mapeo", { nombre, filas });
    const r = await trabajo();
    await carga(); pinta();
    const mp = MAPEOS.find(m => m.nombre === r.nombre);
    if (mp) { resumen(mp); estado(`Mapeo «${mp.nombre}»: acierta ${nf(mp.validacion.acierto * 100)} % (azar ${nf(mp.validacion.azar * 100)} %)`); }
  } catch (err) { falla(err); }
};
async function borraMapeo(mp) {
  if (!confirm(`¿Borrar el mapeo «${mp.nombre}»? No se puede deshacer.`)) return;
  try { await api("mapeo/" + encodeURIComponent(mp.nombre), {}, "DELETE"); sel = sel.map(z => z && z.grupo === mp.nombre ? null : z); await carga(); pinta(); } catch (e) { falla(e); }
}
/** Resumen de un mapeo: acierto, confusiones, cada categoría y dónde vive por capas. */
function resumen(mp) {
  const v = mp.validacion, cats = mp.categorias, zs = cats.map(c => Z.find(z => z.grupo === mp.nombre && z.nombre === c));
  $("tres").textContent = `Mapeo «${mp.nombre}»`;
  const cif = (t, x, bien) => h("div", {}, h("b", { class: bien ? "bien" : "" }, x), t);
  const conf = v.confusion, filasConf = conf.map(f => f.reduce((s, x) => s + x, 0));
  const tabla = h("table", { class: "mat" }, h("thead", {}, h("tr", {}, h("th", {}, "real \\ dice"), ...cats.map(c => h("th", {}, c)))),
    h("tbody", {}, ...conf.map((f, i) => h("tr", {}, h("th", {}, cats[i]), ...f.map((x, j) => { const p = x / Math.max(1, filasConf[i]);
      return h("td", { title: `${x} de ${filasConf[i]}`, style: `background:rgb(${i === j ? "25 158 112" : "217 89 38"} / ${(0.06 + 0.7 * p).toFixed(2)});color:#fff;font-weight:${i === j ? 700 : 400}` }, nf(p * 100) + "%"); })))));
  const capas = G.n_capas, tope = Math.max(1, ...zs.flatMap(z => z ? perfil(z) : [0]));
  const prof = h("table", { class: "mat" }, h("thead", {}, h("tr", {}, h("th", {}, "capa"), ...Array.from({ length: capas }, (_, L) => h("th", {}, L % 4 ? "" : String(L))))),
    h("tbody", {}, ...zs.map((z, i) => h("tr", {}, h("th", {}, cats[i]), ...(z ? perfil(z) : new Array(capas).fill(0)).map(n => h("td", { title: `${n} neuronas`, style: `min-width:14px;height:18px;background:rgb(217 89 38 / ${(n / tope * 0.9).toFixed(2)})` }, ""))))));
  const porCat = h("table", {}, h("thead", {}, h("tr", {}, ...["Categoría", "Frases", "Neuronas", "Solo suyas", "Acierta", "Palabras que empuja"].map(t => h("th", {}, t)))),
    h("tbody", {}, ...zs.map((z, i) => h("tr", {}, h("td", {}, cats[i]), h("td", {}, nf(z?.n_prompts ?? 0)), h("td", {}, nf(z?.total ?? 0)), h("td", {}, nf(z?.propias ?? 0)),
      h("td", {}, nf((z?.acierto ?? 0) * 100) + " %"), h("td", {}, (z?.inferido || []).slice(0, 8).join(" "))))));
  $("res-cuerpo").replaceChildren(
    h("div", { class: "cifras" }, cif("acierta la categoría de frases no vistas", nf(v.acierto * 100) + " %", v.ic95[0] > v.azar),
      cif("intervalo del 95 %", `${nf(v.ic95[0] * 100)}–${nf(v.ic95[1] * 100)} %`), cif("por azar (la categoría más grande)", nf(v.azar * 100) + " %"),
      cif("frases", nf(mp.n)), cif("modelo", mp.modelo.split("/").pop())),
    h("p", { class: "ayuda" }, v.ic95[0] > v.azar ? "El modelo separa estas categorías por dentro: con las zonas se adivina la categoría de frases que no se usaron para buscarlas." : "No se distingue claramente del azar: las categorías se parecen demasiado por dentro o faltan frases."),
    h("h3", {}, "Con qué se confunde cada categoría"), h("p", { class: "ayuda" }, "Filas: categoría real. Columnas: la que dicen las zonas. Validación en 5 pliegues."), h("div", { class: "tabla grandeT" }, tabla),
    h("h3", {}, "Cada categoría"), h("div", { class: "tabla grandeT" }, porCat),
    h("h3", {}, "Dónde vive cada una, capa a capa"), h("div", { class: "tabla grandeT" }, prof),
    h("p", { class: "ayuda" }, "Para verlas en la red, márcalas en la biblioteca. Para lanzar sus frases una a una, pulsa «Estudiar»."));
  $("d-res").showModal();
}
$("r-cerrar").onclick = () => $("d-res").close();

/* ============================================================ prompt para otra IA */
$("meta").onclick = () => Generador.abre();
// lo que se manda desde el generador (aquí o desde otra sala) abre el mapeo masivo ya relleno
window.recibeLista = texto => { $("m-texto").value = texto; actualizaMasivo(); $("d-masivo").showModal(); $("m-nombre").focus(); };

/* ============================================================ arranque */
(async () => {
  try {
    await carga();
    vista.construye(G.n_capas, G.d_mlp);
    for (const n of ["tristeza", "miedo", "ternura"]) { const z = Z.find(z => z.nombre === n && z.ids.size); if (z) alterna(z); }
    pinta(); estado("");
    setTimeout(() => red.encuadra(false), 60);
    ejemploLista();
    const pend = Generador.pendiente("quirofano");
    if (pend) window.recibeLista(pend);
  } catch (e) { falla(e); }
})();
