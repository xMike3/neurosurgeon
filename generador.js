"use strict";
/*
  Generador de prompts por tipología (compartido por la entrada, la Box y el quirófano).
  1. Eliges una tipología (emociones, intensidad, activar una zona, temas…) y se rellena el prompt.
  2. «Copiar» lo deja en el portapapeles para pegarlo en ChatGPT, Claude o Gemini.
  3. Pegas aquí lo que te devuelva y lo lanzas en vivo (Box) o lo mapeas (Quirófano).
  Lo que la otra IA devuelve es CSV «prompt;categoria», el formato que leen las dos salas.
*/
const Generador = (() => {
  const TIPOS = {
    emociones: { nombre: "Emociones básicas", objeto: "las emociones básicas", cats: "alegría\ntristeza\nmiedo\nenfado\nasco\nsorpresa",
      guia: "Que la emoción se note por la situación, el cuerpo y lo que la persona hace o dice, no nombrándola." },
    complejas: { nombre: "Emociones complejas", objeto: "las emociones complejas", cats: "nostalgia\norgullo\nvergüenza\nculpa\nenvidia\ngratitud\nesperanza\ncelos",
      guia: "Son emociones sutiles: que se distingan por la situación concreta que las provoca, no por la palabra." },
    valencia: { nombre: "Positivo, negativo o neutro", objeto: "lo positivo, lo negativo y lo neutro", cats: "positivo\nnegativo\nneutro",
      guia: "Mezcla muchos temas en las tres categorías: lo único que debe cambiar es si la frase es positiva, negativa o neutra." },
    intensidad: { nombre: "Intensidad de una emoción", objeto: "una misma emoción a distintas intensidades", cats: "tristeza leve\ntristeza moderada\ntristeza intensa",
      guia: "Es la misma emoción a tres intensidades. Usa los mismos temas en cada nivel; lo que cambia es la fuerza." },
    activar: { nombre: "Activar una zona concreta", objeto: "una emoción concreta frente a otras muy parecidas", cats: "miedo\ncasi miedo (ansiedad, nervios, susto leve)\nneutro",
      guia: "La primera categoría es el objetivo: frases que lo despierten con fuerza. La segunda, frases casi iguales en tema y forma que NO lleguen a ser el objetivo. La tercera, el mismo estilo sin emoción. Así se ve qué es propio del objetivo." },
    temas: { nombre: "Temas o dominios", objeto: "distintos temas", cats: "medicina\ndeporte\ncocina\nderecho\nmúsica\ntecnología",
      guia: "Que el tema se reconozca sin decir su nombre. Varía situaciones: trabajo, casa, noticias, conversaciones, dudas." },
    tono: { nombre: "Tono o registro", objeto: "distintos tonos o registros", cats: "formal\ncoloquial\ntécnico\npoético\ninfantil",
      guia: "Cuenta el mismo tipo de cosas en cada registro: lo que cambia es el estilo, no el tema." },
    intencion: { nombre: "Intención", objeto: "distintas intenciones", cats: "pregunta\npetición\nqueja\nagradecimiento\ndisculpa\nfelicitación",
      guia: "Lo que cambia es lo que la persona quiere hacer con la frase, no el tema." },
    personalidad: { nombre: "Personalidad o identidad (cirugía)", objeto: "un rasgo de personalidad o de identidad frente al mismo texto sin él", cats: "pirata\nnormal", pares: true,
      guia: "La primera categoría es el rasgo: cómo habla, piensa y se presenta esa personalidad o identidad, en primera persona. La segunda dice exactamente lo mismo sin el rasgo. Siempre emparejadas: misma situación y mismo contenido, cambiando solo lo que delata el rasgo." },
    acciones: { nombre: "Acciones o conducta (cirugía)", objeto: "una forma de actuar frente a otra ante la misma situación", cats: "desconfía y verifica\nconfía sin verificar", pares: true,
      guia: "Las mismas situaciones en las dos categorías (mensajes, peticiones, avisos, encargos); lo único que cambia es lo que la persona decide hacer y cómo lo dice. Siempre emparejadas." },
    propia: { nombre: "La mía (escribe las categorías)", objeto: "estas categorías", cats: "", guia: "" },
  };
  let dlg = null;
  const $g = id => dlg.querySelector("#" + id);

  function estilo() {
    if (document.getElementById("gen-css")) return;
    const s = document.createElement("style"); s.id = "gen-css";
    s.textContent = `
      #d-gen { background: #121418; color: #eeece8; border: 1px solid #3a3f46; border-radius: 12px; padding: 18px 20px; width: min(96vw, 760px); max-height: 92vh; font: 14px/1.45 "Segoe UI Variable Text","Segoe UI",-apple-system,system-ui,sans-serif; }
      #d-gen::backdrop { background: rgb(5 6 8 / .72); }
      #d-gen h2 { font-size: 20px; margin: 0 0 4px; }
      #d-gen h3 { font-size: 15px; margin: 16px 0 6px; display: flex; gap: 8px; align-items: center; }
      #d-gen h3 b { display: inline-grid; place-items: center; width: 22px; height: 22px; border-radius: 50%; background: #f0743a; color: #1a0d05; font-size: 13px; }
      #d-gen p.ay { color: #a9a7a1; font-size: 13px; margin: 2px 0 8px; }
      #d-gen label { display: block; font-size: 13px; color: #c3c1bb; margin-bottom: 3px; }
      #d-gen .fila { display: flex; gap: 10px; flex-wrap: wrap; align-items: end; }
      #d-gen .crece { flex: 1 1 160px; }
      #d-gen input[type=text], #d-gen select, #d-gen textarea { width: 100%; background: #0c0e11; color: #eeece8; border: 1px solid #3a3f46; border-radius: 8px; padding: 9px 10px; font: inherit; font-size: 16px; }
      #d-gen textarea { resize: vertical; min-height: 92px; font: 13px/1.5 "Cascadia Mono","SF Mono",Consolas,monospace; }
      #d-gen #gen-salida { min-height: 150px; max-height: 32vh; }
      #d-gen .tipos { display: flex; flex-wrap: wrap; gap: 6px; }
      #d-gen .tipos button { appearance: none; border: 1px solid #3a3f46; background: #1b1e23; color: #eeece8; border-radius: 999px; padding: 7px 12px; font: 14px "Segoe UI Variable Text","Segoe UI",-apple-system,system-ui,sans-serif; cursor: pointer; min-height: 38px; }
      #d-gen .tipos button[aria-pressed=true] { border-color: #f0743a; background: #2c1a10; }
      #d-gen .b { appearance: none; cursor: pointer; background: #1f2328; color: #eeece8; border: 1px solid #3a3f46; border-radius: 8px; padding: 9px 14px; font: 600 14px "Segoe UI Variable Text","Segoe UI",-apple-system,system-ui,sans-serif; min-height: 42px; text-decoration: none; display: inline-flex; align-items: center; }
      #d-gen .b.pri { background: #f0743a; border-color: #f0743a; color: #1a0d05; }
      #d-gen .b:disabled { opacity: .45; cursor: default; }
      #d-gen .ok { color: #8ff0c6; font-size: 13px; }
      #d-gen .cerrar { position: absolute; right: 14px; top: 12px; }
      #d-gen .chk { display: flex; gap: 8px; align-items: center; font-size: 14px; color: #eeece8; cursor: pointer; }
      #d-gen .chk input { width: 18px; height: 18px; accent-color: #f0743a; }`;
    document.head.append(s);
  }

  function crea() {
    estilo();
    dlg = document.createElement("dialog"); dlg.id = "d-gen"; dlg.setAttribute("aria-labelledby", "gen-t");
    dlg.innerHTML = `
      <button class="b cerrar" id="gen-x" aria-label="Cerrar">Cerrar</button>
      <h2 id="gen-t">Generar prompts con otra IA</h2>
      <p class="ay">Eliges qué quieres estudiar, copias el encargo y se lo pegas a ChatGPT, Claude o Gemini. Lo que te devuelva lo pegas abajo.</p>
      <h3><b>1</b>Qué quieres estudiar</h3>
      <div class="tipos" id="gen-tipos" role="group" aria-label="Tipología"></div>
      <div class="fila" style="margin-top:10px">
        <div class="crece"><label for="gen-tema">Contexto (opcional)</label><input type="text" id="gen-tema" placeholder="p. ej. vida cotidiana, trabajo, hospital, redes sociales" autocomplete="off"></div>
        <div style="flex:0 1 120px"><label for="gen-n">Frases por categoría</label><input type="text" id="gen-n" inputmode="numeric" value="100"></div>
        <div style="flex:0 1 140px"><label for="gen-idioma">Idioma</label><input type="text" id="gen-idioma" value="español"></div>
      </div>
      <div style="margin-top:10px"><label for="gen-cats">Categorías (una por línea)</label><textarea id="gen-cats" spellcheck="false"></textarea></div>
      <label class="chk" style="margin-top:8px"><input type="checkbox" id="gen-pares" checked> Frases emparejadas: el mismo tipo de frase en todas las categorías (comparación más limpia)</label>
      <h3><b>2</b>Copia el encargo y pégalo en otra IA</h3>
      <textarea id="gen-salida" readonly aria-label="Prompt para la otra IA"></textarea>
      <div class="fila" style="margin-top:8px">
        <button class="b pri" id="gen-copiar">Copiar</button>
        <a class="b" href="https://chatgpt.com/" target="_blank" rel="noopener">Abrir ChatGPT</a>
        <a class="b" href="https://claude.ai/new" target="_blank" rel="noopener">Abrir Claude</a>
        <a class="b" href="https://gemini.google.com/app" target="_blank" rel="noopener">Abrir Gemini</a>
        <span class="ok" id="gen-ok" role="status"></span>
      </div>
      <h3><b>3</b>Pega aquí lo que te devuelva</h3>
      <textarea id="gen-resp" spellcheck="false" placeholder="prompt;categoria&#10;&quot;…&quot;;&quot;…&quot;"></textarea>
      <p class="ay" id="gen-cuenta" role="status"></p>
      <div class="fila">
        <button class="b pri" id="gen-vivo" disabled>Lanzar en vivo en la Box</button>
        <button class="b" id="gen-mapa" disabled>Mapear en el Quirófano</button>
      </div>`;
    document.body.append(dlg);
    $g("gen-tipos").append(...Object.entries(TIPOS).map(([k, t]) => {
      const b = document.createElement("button"); b.type = "button"; b.textContent = t.nombre; b.dataset.k = k;
      b.onclick = () => elige(k); return b; }));
    for (const id of ["gen-tema", "gen-n", "gen-idioma", "gen-cats", "gen-pares"]) $g(id).addEventListener("input", escribe);
    $g("gen-x").onclick = () => dlg.close();
    $g("gen-copiar").onclick = copia;
    $g("gen-resp").addEventListener("input", cuenta);
    $g("gen-vivo").onclick = () => envia("box");
    $g("gen-mapa").onclick = () => envia("quirofano");
    elige("emociones");
  }
  let tipo = "emociones";
  function elige(k) {
    tipo = k;
    for (const b of $g("gen-tipos").children) b.setAttribute("aria-pressed", String(b.dataset.k === k));
    $g("gen-cats").value = TIPOS[k].cats;
    if (TIPOS[k].pares) $g("gen-pares").checked = true;
    if (k === "propia") $g("gen-cats").focus();
    escribe();
  }
  function prompt() {
    const t = TIPOS[tipo], cats = $g("gen-cats").value.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    const n = Math.max(10, Math.min(1000, parseInt($g("gen-n").value, 10) || 100)), idioma = $g("gen-idioma").value.trim() || "español";
    const tema = $g("gen-tema").value.trim(), pares = $g("gen-pares").checked;
    return `Necesito frases para estudiar cómo representa por dentro un modelo de lenguaje ${t.objeto}${tema ? ` en el contexto de «${tema}»` : ""}.

Escribe ${n} frases distintas para cada una de estas categorías:
${cats.map(c => "- " + c).join("\n")}

Reglas:
1. Frases en ${idioma}, naturales, de 6 a 25 palabras, como las diría una persona real.
2. Varía mucho: situaciones, personas, lugares, registros, tiempos verbales, preguntas y afirmaciones, frases cortas y largas.
3. Que la categoría se reconozca por el contenido, no por una palabra: no repitas el nombre de la categoría ni la misma palabra clave. Como mucho 1 de cada 10 frases puede nombrarla.
4. Cada frase debe pertenecer claramente a una sola categoría.${t.guia ? "\n5. " + t.guia : ""}${pares ? `
${t.guia ? 6 : 5}. Escríbelas emparejadas: para cada situación, una frase por categoría, parecidas en tema, longitud y forma, cambiando solo lo necesario para que pertenezca a su categoría. Pon juntas las de la misma situación.` : ""}
Sin numerar y sin comentarios: ni texto antes ni después.

Formato: CSV con punto y coma, cabecera exacta «prompt;categoria», cada campo entre comillas dobles. Ejemplo:
prompt;categoria
"Se me hizo un nudo en la garganta al ver la vieja foto";"${cats[0] || "categoría"}"

Si no te cabe todo en una respuesta, para al terminar una categoría y continúa cuando te escriba «sigue», sin repetir frases.`;
  }
  function escribe() { $g("gen-salida").value = prompt(); $g("gen-ok").textContent = ""; }
  async function copia() {
    const t = $g("gen-salida").value;
    try { await navigator.clipboard.writeText(t); $g("gen-ok").textContent = "Copiado. Pégalo en la otra IA."; }
    catch { $g("gen-salida").focus(); $g("gen-salida").select(); document.execCommand?.("copy"); $g("gen-ok").textContent = "Seleccionado: si no se ha copiado, usa Copiar del menú."; }
  }

  /** CSV «prompt;categoria», .txt con «# categoría» o JSON -> [{texto, categoria}] */
  function lee(t) {
    t = (t || "").replace(/^﻿/, "").trim();
    if (!t) return [];
    if (/^[[{]/.test(t)) {
      const d = JSON.parse(t), arr = Array.isArray(d) ? d : d.filas || d.prompts || [];
      return arr.map(o => typeof o === "string" ? { texto: o, categoria: "" } : { texto: o.prompt ?? o.texto ?? "", categoria: o.categoria ?? o.category ?? "" });
    }
    // quitar los ``` que a veces añade la otra IA
    t = t.replace(/^```[a-z]*\s*$/gim, "").trim();
    const cab = t.split(/\r?\n/, 1)[0].toLowerCase();
    if (/prompt|frase|texto/.test(cab) && /[;,\t]/.test(cab)) {
      const sep = [";", "\t", ","].sort((a, b) => cab.split(b).length - cab.split(a).length)[0], filas = [];
      let f = [], c = "", q = false;
      for (let i = 0; i < t.length; i++) {
        const ch = t[i];
        if (q) { if (ch === '"') { if (t[i + 1] === '"') { c += '"'; i++; } else q = false; } else c += ch; }
        else if (ch === '"' && c === "") q = true;
        else if (ch === sep) { f.push(c); c = ""; }
        else if (ch === "\n") { f.push(c); filas.push(f); f = []; c = ""; }
        else if (ch !== "\r") c += ch;
      }
      if (c || f.length) { f.push(c); filas.push(f); }
      const [h, ...resto] = filas, lw = h.map(x => x.trim().toLowerCase());
      const kp = lw.findIndex(x => /prompt|frase|texto/.test(x)), kc = lw.findIndex(x => /categor|label|etiqueta|tema|dominio/.test(x));
      return resto.filter(r => r[kp] && r[kp].trim() && r[kp].trim().toLowerCase() !== "prompt")
        .map(r => ({ texto: r[kp].trim(), categoria: kc >= 0 ? (r[kc] || "").trim() : "" }));
    }
    let cat = ""; const out = [];
    for (const l of t.split(/\r?\n/)) { const s = l.trim(); if (!s) continue; if (s.startsWith("#")) cat = s.replace(/^#+\s*/, ""); else out.push({ texto: s, categoria: cat }); }
    return out;
  }
  function cuenta() {
    let filas = [];
    try { filas = lee($g("gen-resp").value); } catch (e) { $g("gen-cuenta").textContent = "No lo entiendo: " + e.message; }
    const cats = new Set(filas.map(f => f.categoria).filter(Boolean));
    $g("gen-cuenta").textContent = filas.length ? `${filas.length} frases en ${cats.size} categorías.` : "";
    $g("gen-vivo").disabled = !filas.length;
    $g("gen-mapa").disabled = cats.size < 2;
    return filas;
  }
  /** Lleva las frases a la sala que toca: si ya estás en ella, directamente; si no, la abre. */
  function envia(destino) {
    const texto = $g("gen-resp").value;
    if (location.pathname === "/" + destino && window.recibeLista) { dlg.close(); window.recibeLista(texto); return; }
    try { localStorage.setItem("ns-pendiente", JSON.stringify({ destino, texto, t: Date.now() })); } catch {}
    location.href = "/" + destino;
  }
  /** Al abrir una sala, recoge lo que se mandó desde otra. */
  function pendiente(destino) {
    try {
      const p = JSON.parse(localStorage.getItem("ns-pendiente") || "null");
      if (p && p.destino === destino && Date.now() - p.t < 10 * 60 * 1000) { localStorage.removeItem("ns-pendiente"); return p.texto; }
    } catch {}
    return null;
  }
  return { abre() { if (!dlg) crea(); escribe(); dlg.showModal(); }, lee, pendiente };
})();
