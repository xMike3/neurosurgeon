#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
NeuroSurgeon — servidor local de interpretabilidad.

/          Entrada: elige sala.
/box       Box en vivo: escribe o habla y mira el cerebro en directo (vivo.py, voz.py).
/quirofano Quirófano: mapas de zonas, mapeo masivo y biblioteca (mapa.py, masivo.py).
/inyectar  Inyecta una lista de prompts de un dominio y acumula las neuronas en las
           que coinciden (motor.py).
/clasico   Vista original, un prompt cada vez. Carga un modelo GPT-2, ejecuta tu prompt y:
  (1) captura las activaciones REALES de las neuronas de cada capa (salida GELU
      del MLP) -> visualización 3D de qué se enciende, token a token;
  (2) proyecta el residual stream sobre el eje contrastivo ALEGRÍA ↔ TRISTEZA
      -> medidor de sentimiento por capa.

Todo corre en tu ordenador. No modifica el modelo ni sube nada a ningún sitio.

Uso:  doble clic en "Lanzar-NeuroSurgeon.bat"  (o  python server.py)
Abre: http://127.0.0.1:5180
"""

import json, os, random, re, socket, subprocess, sys, threading, time, uuid, webbrowser
from collections import OrderedDict
from flask import Flask, request, jsonify, send_from_directory, Response, stream_with_context
import torch
from transformers import AutoModelForCausalLM, AutoTokenizer

MODELS = ["distilgpt2", "gpt2", "gpt2-medium"]
SAMPLE = 320
PORT = 5180          # no 5173: ahí abre la versión antigua y se confunden
BASE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, BASE)
import mapa
import masivo
import motor
import precision
import vivo
import voz

PLANTILLAS = os.path.join(BASE, "plantillas")
MODELOS = [
    {"id": "Qwen/Qwen2.5-0.5B", "nombre": "Qwen2.5 0.5B", "nota": "español e inglés"},
    {"id": "gpt2-medium", "nombre": "GPT-2 medium", "nota": "solo inglés"},
    {"id": "gpt2", "nombre": "GPT-2", "nota": "solo inglés"},
    {"id": "distilgpt2", "nombre": "DistilGPT-2", "nota": "solo inglés, el más pequeño"},
]
DEVICE = "cuda" if torch.cuda.is_available() else "cpu"

# Pares contrastivos para el eje de sentimiento (benignos, interpretabilidad).
JOY = ["I am so happy and full of joy", "What a wonderful, delightful day",
       "I feel great, everything is amazing and bright"]
SAD = ["I am so sad and full of grief", "What a miserable, painful day",
       "I feel terrible, everything hurts and is dark"]

app = Flask(__name__)
_cache = {}


def _last_hidden(tok, model, prompt):
    """Lista [n_layers] del residual stream (último token) tras cada bloque."""
    ids = tok(prompt, return_tensors="pt", truncation=True,
              max_length=model.config.n_positions).to(DEVICE)
    with torch.no_grad():
        out = model(**ids, output_hidden_states=True)
    hs = out.hidden_states  # tupla (n_layers+1) de [1, seq, d_model]
    return [hs[L + 1][0, -1].float().cpu() for L in range(model.config.n_layer)]


def _mean_hidden(tok, model, prompts):
    accs = None
    for p in prompts:
        last = _last_hidden(tok, model, p)
        if accs is None:
            accs = [torch.zeros_like(x) for x in last]
        for L in range(len(last)):
            accs[L] += last[L]
    return [a / len(prompts) for a in accs]


def load(name):
    if name not in _cache:
        print(f"[neurosurgeon] cargando {name} en {DEVICE} … (1ª vez descarga pesos)")
        tok = AutoTokenizer.from_pretrained(name)
        model = AutoModelForCausalLM.from_pretrained(name).to(DEVICE).eval()
        n = model.config.n_layer
        d_mlp = model.config.n_inner or 4 * model.config.n_embd
        rng = random.Random(42)
        idx = sorted(rng.sample(range(d_mlp), min(SAMPLE, d_mlp)))
        # eje alegría-tristeza por capa
        mj, ms = _mean_hidden(tok, model, JOY), _mean_hidden(tok, model, SAD)
        sent_dir = []
        for L in range(n):
            d = mj[L] - ms[L]
            sent_dir.append(d / (d.norm() + 1e-8))
        _cache[name] = (tok, model, n, d_mlp, idx, sent_dir)
    return _cache[name]


# ------------------------------------------------------------------ intersecciones
_sesiones = OrderedDict()      # id -> motor.Sesion (solo las 3 últimas)


def _nombre_tailscale():
    """Nombre de este equipo en tu red Tailscale (para entrar desde el iPad), si lo hay."""
    for exe in ("tailscale", r"C:\Program Files\Tailscale\tailscale.exe"):
        try:
            r = subprocess.run([exe, "status", "--json"], capture_output=True, text=True, timeout=4)
            return json.loads(r.stdout)["Self"]["DNSName"].rstrip(".").lower()
        except Exception:
            continue
    return None


TAILSCALE = _nombre_tailscale()
_ts_intento = time.monotonic()


def _tailscale():
    """Si el servidor arrancó con Windows antes que Tailscale, el nombre aún no estaba: se reintenta
    cada minuto (si no, el iPad recibiría «origen no permitido» hasta reiniciar)."""
    global TAILSCALE, _ts_intento
    if TAILSCALE is None and time.monotonic() - _ts_intento > 60:
        _ts_intento = time.monotonic()
        TAILSCALE = _nombre_tailscale()
    return TAILSCALE


def _propio(h):
    h = (h or "").lower()
    ts = _tailscale()
    return h in (f"127.0.0.1:{PORT}", f"localhost:{PORT}") or bool(ts) and h.split(":")[0] == ts


@app.before_request
def solo_esta_pagina():
    """
    Solo responde a esta página: en este ordenador o, por Tailscale, desde tus dispositivos.
    Otra web abierta en el navegador no puede usar el servidor ni escribir ficheros.
    """
    origen = request.headers.get("Origin")
    if not _propio(request.host) or (origen and not _propio(origen.split("//")[-1])):
        return jsonify({"error": "origen no permitido"}), 403


@app.errorhandler(ValueError)
def dato_malo(e):
    return jsonify({"error": str(e)}), 400


@app.route("/")
def home():
    return send_from_directory(BASE, "entrada.html")


@app.route("/quirofano")
def quirofano():
    return send_from_directory(BASE, "mapa.html")


@app.route("/box")
def box():
    return send_from_directory(BASE, "box.html")


@app.route("/inyectar")
def inyectar():
    return send_from_directory(BASE, "index.html")


@app.route("/clasico")
def clasico():
    return send_from_directory(BASE, "clasico.html")


@app.route("/matematicas")
def matematicas():
    return send_from_directory(BASE, "matematicas.html")


@app.route("/mapa.js")
@app.route("/mapa.css")
@app.route("/box.js")
@app.route("/box.css")
@app.route("/icono.png")
@app.route("/comun.css")
@app.route("/favicon-32.png")
@app.route("/apple-touch-icon.png")
@app.route("/icono-512.png")
@app.route("/red3d.js")
@app.route("/generador.js")
@app.route("/app.js")
@app.route("/app.css")
def estaticos():
    r = send_from_directory(BASE, request.path[1:])
    r.headers["Cache-Control"] = "no-cache"
    return r


@app.route("/api/modelos")
def modelos():
    return jsonify({"modelos": MODELOS, "dispositivo": DEVICE,
                    "gpu": torch.cuda.get_device_name(0) if DEVICE == "cuda" else None})


def _ruta_plantilla(nombre):
    if not re.fullmatch(r"[\w\- ]{1,60}", nombre or ""):
        raise ValueError("nombre no válido: usa letras, números, espacios o guiones")
    return os.path.join(PLANTILLAS, nombre + ".json")


@app.route("/api/plantillas")
def plantillas():
    return jsonify(sorted(f[:-5] for f in os.listdir(PLANTILLAS) if f.endswith(".json")))


@app.route("/api/plantillas/<nombre>", methods=["GET", "POST"])
def plantilla(nombre):
    ruta = _ruta_plantilla(nombre)
    if request.method == "GET":
        if not os.path.exists(ruta):
            return jsonify({"error": "no existe"}), 404
        with open(ruta, encoding="utf-8") as f:
            return jsonify(json.load(f))
    if nombre.startswith("_base"):
        raise ValueError("las plantillas _base no se sobrescriben: guarda con otro nombre")
    with open(ruta, "w", encoding="utf-8") as f:
        json.dump(request.get_json(), f, ensure_ascii=False, indent=2)
    return jsonify({"ok": True})


@app.route("/api/sesion", methods=["POST"])
def sesion():
    nombre = request.get_json()["modelo"]
    if nombre not in [m["id"] for m in MODELOS]:
        raise ValueError("modelo desconocido")
    s = motor.Sesion(nombre)
    ident = uuid.uuid4().hex[:12]
    _sesiones[ident] = s
    while len(_sesiones) > 3:
        _sesiones.popitem(last=False)
    return jsonify({"id": ident, "modelo": nombre, "n_capas": s.m.n_capas, "d_mlp": s.m.d_mlp})


@app.route("/api/sesion/<ident>/<accion>", methods=["POST"])
def accion(ident, accion):
    s = _sesiones.get(ident)
    if s is None:
        return jsonify({"error": "la sesión caducó: pulsa Reiniciar"}), 404
    d = request.get_json()
    fuera = d.get("fuera", [])
    with motor.CERROJO:
        if accion == "controles":
            for c in d["items"]:
                s.anadir_control(c["patron"], c["x"], c["faceta"])
            return jsonify({"n": len(s.ctrl)})
        if accion == "inyectar":
            i, enc, tokens, hueco = s.inyectar(d["patron"], d["x"], d["faceta"])
            return jsonify({"i": i, "encendidas": enc, "tokens": tokens, "hueco": hueco,
                            "caminos": s.caminos_vivos(fuera, d.get("plan"))})
        if accion == "caminos":
            return jsonify(s.caminos_vivos(fuera, d.get("plan")))
        if accion == "analizar":
            return jsonify(s.analizar(float(d["umbral"]), fuera))
        if accion == "azar":
            return jsonify(s.azar(fuera))
        if accion == "validar":
            return jsonify(s.validar(fuera))
        if accion == "probar":
            frac, ids, tokens = s.probar(d["prompt"], d["zona"])
            return jsonify({"fraccion": frac, "encendidas": ids, "tokens": tokens})
    return jsonify({"error": "acción desconocida"}), 404


# ------------------------------------------------------------------ mapa de zonas
ZONAS = os.path.join(BASE, "zonas")
_trabajo = {"texto": "", "activo": False, "error": None, "resultado": None}


def _lanza(fn):
    """Un trabajo largo cada vez, en segundo plano; la página pregunta por /api/trabajo."""
    if _trabajo["activo"]:
        raise ValueError("ya hay un cálculo en marcha: espera a que termine")
    _trabajo.update(texto="Empezando…", activo=True, error=None, resultado=None)

    def corre():
        try:
            _trabajo["resultado"] = fn(lambda t: _trabajo.update(texto=t))
        except Exception as e:
            app.logger.exception("trabajo")
            _trabajo["error"] = str(e)
        _trabajo["activo"] = False
    threading.Thread(target=corre, daemon=True).start()
    return jsonify({"ok": True})


def _ruta_zona(nombre):
    if not re.fullmatch(r"[\w\- ]{1,60}", nombre or ""):
        raise ValueError("nombre no válido: usa letras, números, espacios o guiones")
    return os.path.join(ZONAS, nombre + ".json")


@app.route("/api/trabajo")
def trabajo():
    return jsonify(_trabajo)


_precargando = threading.Event()


def _precarga():
    """Carga el modelo y la referencia en segundo plano, para que la primera frase no espere."""
    if not _precargando.is_set():
        _precargando.set()
        threading.Thread(target=lambda: mapa.lector(motor.modelo(mapa.MODELO)), daemon=True).start()


@app.route("/api/mapa")
def api_mapa():
    if not mapa.en_cache():
        return jsonify({"falta": True})
    _precarga()
    mias = []
    if os.path.isdir(ZONAS):
        for f in sorted(os.listdir(ZONAS)):
            if f.endswith(".json"):
                with open(os.path.join(ZONAS, f), encoding="utf-8") as g:
                    mias.append(json.load(g))
    return jsonify({"mapas": mapa.mapa(), "mias": mias, "mapeos": masivo.lista(), "tailscale": TAILSCALE,
                    "patrones": [f["patron"] for f in mapa.lee_mapas()["temas"]["facetas"]],
                    "facetas": [f["nombre"] for f in mapa.lee_mapas()["temas"]["facetas"]]})


@app.route("/api/mapa/calcular", methods=["POST"])
def api_calcular():
    return _lanza(lambda avisa: len(mapa.mapa(avisa)))


@app.route("/api/mapa/zona", methods=["POST"])
def api_zona():
    zonas = request.get_json()["zonas"]        # {nombre: [{faceta, texto}]}
    for n in zonas:
        _ruta_zona(n)

    def hace(avisa):
        os.makedirs(ZONAS, exist_ok=True)
        hechas = []
        for nombre, prompts in zonas.items():
            z = mapa.zona_usuario(nombre, prompts, avisa)
            with open(_ruta_zona(nombre), "w", encoding="utf-8") as f:
                json.dump({k: v for k, v in z.items() if k != "encendidas"}, f, ensure_ascii=False)
            hechas.append(z)
        return hechas
    return _lanza(hace)


@app.route("/api/mapa/zona/<nombre>", methods=["DELETE"])
def api_borra_zona(nombre):
    ruta = _ruta_zona(nombre)
    if os.path.exists(ruta):
        os.remove(ruta)
    return jsonify({"ok": True})


@app.route("/api/mapa/frase", methods=["POST"])
def api_frase():
    texto = " ".join((request.get_json()["texto"] or "").split())
    if not texto:
        raise ValueError("escribe una frase")
    return jsonify(mapa.frase(texto))


@app.route("/api/mapa/estudia", methods=["POST"])
def api_estudia():
    return jsonify(mapa.estudia(request.get_json()["id"]))


# ------------------------------------------------------------------ box en vivo
MODELOS_VIVO = {m["id"] for m in MODELOS}


def _vivo():
    d = request.get_json()
    nombre = d.get("modelo") or mapa.MODELO
    if nombre not in MODELOS_VIVO:
        raise ValueError("modelo desconocido")
    est = {int(k): (v if v == "media" else float(v)) for k, v in (d.get("estimulos") or {}).items()}
    return vivo.vivo(nombre), d, est


@app.route("/api/vivo/analiza", methods=["POST"])
def api_vivo():
    v, d, est = _vivo()
    texto = (d.get("texto") or "").strip()
    if not texto:
        raise ValueError("escribe algo")
    r = v.analiza(texto, est)
    r.update({"n_capas": v.m.n_capas, "d_mlp": v.m.d_mlp, "modelo": v.m.nombre})
    return jsonify(r)


@app.route("/api/vivo/genera", methods=["POST"])
def api_genera():
    v, d, est = _vivo()
    texto = (d.get("texto") or "").strip() or "Hola"
    n = max(1, min(80, int(d.get("n", 30))))
    t = max(0.0, min(1.5, float(d.get("temperatura", 0.7))))

    def flujo():
        for paso in v.genera(texto, n, t, est):
            yield json.dumps(paso, ensure_ascii=False) + "\n"
    return Response(stream_with_context(flujo()), mimetype="application/x-ndjson",
                    headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


@app.route("/api/vivo/precision", methods=["POST"])
def api_precision():
    """Cirugía de precisión: en segundo plano; el resultado llega por /api/trabajo."""
    v, d, _ = _vivo()
    a = [str(t)[:400] for t in (d.get("a") or [])][:400]
    b = [str(t)[:400] for t in (d.get("b") or [])][:400]
    modo = "quitar" if d.get("modo") == "quitar" else "implantar"
    pruebas = [str(t)[:300] for t in (d.get("pruebas") or [])][:3]
    etiqueta = re.sub(r"[^\w áéíóúñü-]+", "", str(d.get("etiqueta") or ""))[:40]
    return _lanza(lambda avisa: precision.busca(v.m.nombre, a, b, modo, pruebas, etiqueta, avisa))


@app.route("/api/vivo/patron", methods=["POST"])
def api_patron():
    """Δ (en σ) de las neuronas pedidas: media en las frases a menos media en las b (o su normal)."""
    v, d, _ = _vivo()
    ids = [int(n) for n in (d.get("ids") or [])][:2000]
    return jsonify({"ds": precision.patron(v.m.nombre, d.get("a") or [], d.get("b"), ids)})


@app.route("/api/vivo/compara", methods=["POST"])
def api_compara():
    """El mismo texto seguido sin operar y operado (voraz, sin azar)."""
    v, d, est = _vivo()
    texto = (d.get("texto") or "").strip() or "Hola, ¿quién eres? Yo soy"
    n = max(5, min(60, int(d.get("n", 32))))
    return jsonify({"texto": texto, "antes": v.sigue(texto, None, n), "despues": v.sigue(texto, est, n)})


@app.route("/api/vivo/inseguridad", methods=["POST"])
def api_inseguridad():
    v, d, _ = _vivo()
    texto = (d.get("texto") or "").strip()
    if not texto:
        raise ValueError("escribe algo")
    return jsonify(v.inseguridad(texto))


@app.route("/api/vivo/neurona", methods=["POST"])
def api_neurona():
    v, d, est = _vivo()
    return jsonify(v.neurona(int(d["n"]), (d.get("texto") or "").strip() or None, est))


@app.route("/api/voz", methods=["POST"])
def api_voz():
    if not voz.lista():
        raise ValueError("el modelo de voz no está descargado")
    s = request.args.get("s", "")
    if not re.fullmatch(r"[\w-]{4,40}", s):
        raise ValueError("sesión de voz no válida")
    datos = request.get_data()
    if len(datos) > 16000 * 4 * 32:
        raise ValueError("trozo de audio demasiado largo")
    return jsonify(voz.trozo(s, datos, request.args.get("fin") == "1", request.args.get("idioma", "es")))


# ------------------------------------------------------------------ mapeo masivo
@app.route("/api/mapeo", methods=["POST"])
def api_mapeo():
    d = request.get_json()
    nombre = (d.get("nombre") or "").strip()
    masivo.ruta(nombre)
    filas = d.get("filas") or []
    return _lanza(lambda avisa: masivo.mapea(nombre, filas, avisa))


@app.route("/api/mapeo/<nombre>", methods=["DELETE"])
def api_borra_mapeo(nombre):
    r = masivo.ruta(nombre)
    if os.path.exists(r):
        os.remove(r)
    return jsonify({"ok": True})


@app.route("/api/mapa/palabras", methods=["POST"])
def api_palabras():
    texto = request.get_json()["texto"]
    return _lanza(lambda avisa: (avisa("Leyendo los pesos…"),
                                 mapa.desde_pesos(motor.modelo(mapa.MODELO), texto))[1])


# ------------------------------------------------------------------ vista clásica


@app.route("/three.min.js")
def three():
    return send_from_directory(BASE, "three.min.js")


@app.route("/api/models")
def models():
    return jsonify({"models": MODELS, "device": DEVICE})


@app.route("/api/run", methods=["POST"])
def run():
    data = request.get_json(force=True)
    name = data.get("model", MODELS[0])
    if name not in MODELS:
        name = MODELS[0]
    prompt = (data.get("prompt") or "").strip() or "Hello"
    tok, model, n, d_mlp, idx, sent_dir = load(name)

    acts, hooks = {}, []
    for i, block in enumerate(model.transformer.h):
        def mk(i):
            def hook(m, inp, out):
                acts[i] = out.detach()[0].float().cpu()   # [seq, d_mlp]
            return hook
        hooks.append(block.mlp.act.register_forward_hook(mk(i)))

    ids = tok(prompt, return_tensors="pt", truncation=True,
              max_length=model.config.n_positions).to(DEVICE)
    with torch.no_grad():
        out = model(**ids, output_hidden_states=True)
    for h in hooks:
        h.remove()

    tokens = [tok.decode(t).replace("\n", "⏎") or "·" for t in ids["input_ids"][0]]
    idx_t = torch.tensor(idx)
    hs = out.hidden_states
    layers, sentiment = [], []
    for i in range(n):
        a = acts[i]                              # [seq, d_mlp]
        grid = a[:, idx_t]
        top = torch.topk(a.abs(), 6, dim=-1)
        layers.append({
            "grid": grid.round(decimals=3).tolist(),
            "top_idx": top.indices.tolist(),
            "top_val": a.gather(-1, top.indices).round(decimals=3).tolist(),
            "max": round(float(a.abs().max()), 3),
        })
        # proyección del último token sobre el eje alegría-tristeza
        resid = hs[i + 1][0, -1].float().cpu()
        sentiment.append(round(float(torch.dot(resid, sent_dir[i])), 3))

    return jsonify({"model": name, "tokens": tokens, "n_layers": n,
                    "d_mlp": d_mlp, "sample": len(idx),
                    "layers": layers, "sentiment": sentiment})


def open_browser():
    webbrowser.open(f"http://127.0.0.1:{PORT}")


def puerto_libre(p):
    """
    Windows deja que dos servidores escuchen en el mismo puerto y responde el antiguo:
    abrirías una versión vieja sin enterarte. Si está ocupado, se usa el siguiente.
    """
    for q in range(p, p + 20):
        with socket.socket() as s:
            s.settimeout(0.3)
            if s.connect_ex(("127.0.0.1", q)) != 0:
                return q
    raise SystemExit(f"No hay ningún puerto libre entre {p} y {p + 19}")


if __name__ == "__main__":
    libre = puerto_libre(PORT)
    if libre != PORT:
        print(f"[neurosurgeon] el puerto {PORT} ya está en uso (¿otra ventana abierta?): uso el {libre}")
        PORT = libre
    print(f"[neurosurgeon] dispositivo: {DEVICE} · abre http://127.0.0.1:{PORT}")
    if TAILSCALE:
        print(f"[neurosurgeon] desde el iPad (con Tailscale): ejecuta Abrir-en-iPad.bat")
    if "--sin-navegador" not in sys.argv:
        threading.Timer(1.3, open_browser).start()
    app.run(host="127.0.0.1", port=PORT, debug=False)
