# -*- coding: utf-8 -*-
"""
Mapa de zonas: dónde responde un modelo a cada tema o emoción, por tres vías.

1. Activación : qué neuronas coinciden en los prompts de un tema y no en un FONDO neutro
                común a todos (motor.Sesion). Como el fondo es el mismo, las zonas de dos
                temas pueden compararse y superponerse.
2. Pesos      : sin ningún prompt, qué neuronas empujan hacia unas palabras según w_out.
3. Apagado    : se llevan las 100 neuronas principales de una zona a su media μ en texto neutro
                (el mismo «silenciar» de la Box, sin tocar el token de inicio) y se mide cuánto
                empeora el modelo al predecir texto del tema. La zona se busca en la mitad
                de las facetas y se mide en la otra mitad, y se promedia sobre varios
                repartos (con uno solo el resultado cambia mucho). Solo en memoria y
                durante la medida: los pesos no se modifican ni se guardan.

Los mapas están en mapas/*.json y el resultado se guarda en cache/.
Para recalcular a mano:  python mapa.py
"""
import glob
import hashlib
import json
import os
import re

import torch

import motor

BASE = os.path.dirname(os.path.abspath(__file__))
MODELO = "Qwen/Qwen2.5-0.5B"
VERSION = 3           # súbelo si cambia el método: invalida la caché (3: apagar = llevar a μ, no a 0)
K_APAGAR = 100
CORTES = 5            # repartos al azar de las facetas en la prueba de apagado
_fondo = {}           # entradas de fondo ya calculadas, por modelo


def lee_mapas():
    out = {}
    for ruta in sorted(glob.glob(os.path.join(BASE, "mapas", "*.json"))):
        with open(ruta, encoding="utf-8") as f:
            out[os.path.basename(ruta)[:-5]] = json.load(f)
    return out


def ruta_cache(nombre, datos):
    h = hashlib.sha1(json.dumps([VERSION, motor.Q, motor.TOP, motor.TOPE, motor.FDR, datos],
                                sort_keys=True).encode()).hexdigest()[:10]
    return os.path.join(BASE, "cache", f"{nombre}_{MODELO.split('/')[-1]}_{h}.json")


def entrada(m, patron, x, faceta):
    pico, pos, tokens, hueco = m.correr(patron, x)
    return {"prompt": patron.replace("{x}", x, 1) if x is not None else patron, "patron": patron,
            "x": x, "faceta": faceta, "pico": pico, "pos": pos, "tokens": tokens, "hueco": hueco}


def fondo_de(m, patron, x, faceta):
    clave = (m.nombre, patron, x)
    if clave not in _fondo:
        _fondo[clave] = entrada(m, patron, x, faceta)
    return dict(_fondo[clave], faceta=faceta)


def zona(m, nombre, dom, fondo, n_perm=100):
    """Busca la zona de un tema frente al fondo, con azar, validación, caminos y palabras."""
    s = motor.Sesion(m.nombre)
    s.ctrl = fondo
    for d in dom:
        d["enc"] = s.encendidas(d["pico"])
    s.dom = dom
    az = s.azar(n_perm=n_perm)
    u = az["umbral_auto"]
    a = s.analizar(u if u is not None else 1.01, max_caminos=120)
    try:
        auc = s.validar()["auc"]
    except ValueError:
        auc = None
    k = az["rejilla"].index(u) if u is not None else None
    return {"nombre": nombre, "umbral": u, "total": a["total"], "azar": az["media"][k] if u else None,
            "auc_fondo": auc, "auc_otros": None, "n_prompts": len(dom),
            "neuronas": a["neuronas"], "caminos": a["caminos"], "inferido": a["dominio_inferido"],
            "trozos": a["trozos"]}


# ---------------------------------------------------------------- apagado

def _media(m):
    import vivo                      # aquí para no importar en círculo (vivo importa mapa)
    return vivo.vivo(m.nombre).media


def nll(m, d, apaga=None):
    """Sorpresa media (NLL) del modelo en los tokens del hueco.
    apaga = {capa: índices}: esas neuronas se llevan a su media μ en texto neutro en todas las
    palabras menos el token de inicio (el mismo operador «silenciar» de la Box)."""
    ids = m.tok(d["prompt"], add_special_tokens=False, truncation=True,
                max_length=m.max_len - 1)["input_ids"]
    x = torch.tensor([[m.inicio] + ids], device=motor.DEVICE)
    mu = _media(m) if apaga else None
    with motor.CERROJO:
        ganchos = []
        for capa, idx in (apaga or {}).items():
            ii = torch.as_tensor(idx, device=motor.DEVICE)
            def g(_m, inp, ii=ii, val=mu[capa, ii]):
                t = inp[0].clone()
                t[:, 1:, ii] = val.to(t.dtype)
                return (t,)
            ganchos.append(m.salidas[capa].register_forward_pre_hook(g))
        try:
            with torch.no_grad():
                lp = m.model(x, use_cache=False).logits[0].log_softmax(-1)
        finally:
            for g in ganchos:
                g.remove()
    return -sum(float(lp[i, x[0, i + 1]]) for i in d["hueco"]) / len(d["hueco"])


def por_capas(m, ids):
    d = {}
    for n in ids:
        d.setdefault(n // m.d_mlp, []).append(n % m.d_mlp)
    return {c: torch.tensor(v, device=motor.DEVICE) for c, v in d.items()}


def principales(m, dom, fondo, k=K_APAGAR):
    """Las k neuronas que más coinciden en dom frente a fondo."""
    pd = torch.stack([d["pico"] for d in dom]).abs().to(motor.DEVICE)
    pf = torch.stack([d["pico"] for d in fondo]).abs().to(motor.DEVICE)
    u = motor.umbral_de(pf)
    cob = motor.cobertura(motor.encender(m, pd, u), [d["faceta"] for d in dom])
    exceso = (pd.mean(0) - pf.mean(0)) / (pf.std(0) + 1e-3)
    return (cob * 1000 + exceso).topk(k).indices.tolist()


def al_azar(m, modelo_ids, dom, semilla=1):
    """Neuronas al azar con el mismo reparto por capas, entre las que también están activas."""
    p = torch.stack([d["pico"] for d in dom]).to(motor.DEVICE)
    activas = motor.en_top_de_capa(m, p).float().mean(0).reshape(m.n_capas, m.d_mlp) > 0.05
    g = torch.Generator().manual_seed(semilla)
    out = {}
    for c, idx in por_capas(m, modelo_ids).items():
        cand = activas[c].nonzero().squeeze(1).cpu()
        out[c] = cand[torch.randperm(len(cand), generator=g)[:len(idx)]].to(motor.DEVICE)
    return out


def apagado(m, temas, fondo, avisa=lambda t: None):
    """
    temas {nombre: entradas}. Matriz [zona apagada × texto] con el aumento de sorpresa.
    Última fila: neuronas al azar. Última columna: texto de fondo.
    """
    nombres = list(temas)
    T = len(nombres)
    facetas = sorted({d["faceta"] for v in temas.values() for d in v})
    todos = [d for v in temas.values() for d in v]
    base = {id(d): nll(m, d) for d in todos + fondo}
    g = torch.Generator().manual_seed(0)
    total, resumen = torch.zeros(T + 1, T + 1), []
    for c in range(CORTES):
        orden = [facetas[i] for i in torch.randperm(len(facetas), generator=g)]
        a_, b_ = set(orden[::2]), set(orden[1::2])
        R = torch.zeros(T + 1, T + 1)
        for busca, mide in ((a_, b_), (b_, a_)):
            fb = [d for d in fondo if d["faceta"] in busca]
            ids = [principales(m, [d for d in temas[t] if d["faceta"] in busca], fb) for t in nombres]
            ab = [por_capas(m, i) for i in ids] + [al_azar(m, ids[c % T], todos, semilla=c)]
            for j, t in enumerate(nombres + [None]):
                avisa(f"apagando zonas, reparto {c + 1} de {CORTES}: texto de {t or 'fondo'}")
                txt = [d for d in (temas[t] if t else fondo[::3]) if d["faceta"] in mide]
                for i, a in enumerate(ab):
                    R[i, j] += sum(nll(m, d, a) - base[id(d)] for d in txt) / len(txt) / 2
        total += R / CORTES
        resumen.append(resume(R))
    return {"filas": nombres + ["azar"], "columnas": nombres + ["fondo"], "k": K_APAGAR,
            "delta": [[round(float(v), 3) for v in f] for f in total],
            "media": resume(total), "cortes": resumen}


def resume(R):
    """Propio tema (diagonal), los demás, azar y en cuántos temas la que más daña es la suya."""
    T = R.shape[0] - 1
    Z = R[:T, :T]
    dg = float(Z.diagonal().mean())
    return {"propio": round(dg, 3), "otros": round(float((Z.sum() - Z.diagonal().sum()) / (T * (T - 1))), 3),
            "azar": round(float(R[T, :T].mean()), 3),
            "gana": sum(int(Z[:, j].argmax()) == j for j in range(T))}


# ---------------------------------------------------------------- solo pesos

def estadistica_pesos(m):
    """Media y desviación, por neurona, de lo que empuja a todo el vocabulario."""
    if not hasattr(m, "_est"):
        medias, desv = [], []
        with torch.no_grad():
            for W in m.W_out:
                for k in range(0, W.shape[0], 512):
                    d = W[k:k + 512]
                    d = (d - d.mean(-1, keepdim=True)) * m.norma.weight
                    l = d @ m.W_U.T
                    medias.append(l.mean(-1))
                    desv.append(l.std(-1) + 1e-8)
        m._est = (torch.cat(medias), torch.cat(desv))
    return m._est


def desde_pesos(m, palabras, k=100):
    """Sin prompts: neuronas cuyo peso de salida empuja más (o frena más) hacia unas palabras."""
    toks = set()
    for p in re.split(r"[\s,;]+", palabras.strip()):
        for forma in (p, " " + p):
            t = m.tok.encode(forma, add_special_tokens=False)
            if p and len(t) == 1:
                toks.add(t[0])
    if not toks:
        raise ValueError("ninguna de esas palabras es un solo token del modelo: prueba con otras "
                         "(en inglés suelen serlo)")
    toks = sorted(toks)
    media, desv = estadistica_pesos(m)
    z = []
    with torch.no_grad():
        for W in m.W_out:
            d = (W - W.mean(-1, keepdim=True)) * m.norma.weight
            z.append(d @ m.W_U[toks].T)
    z = ((torch.cat(z) - media[:, None]) / desv[:, None]).mean(1)
    top = z.abs().topk(k).indices
    W = m.w_out((top // m.d_mlp).tolist(), (top % m.d_mlp).tolist()) * z[top].sign().unsqueeze(1)
    emp = m.logits_de(W)
    return {"tokens": [m.tok.decode([t]).strip() for t in toks],
            "neuronas": [{"n": int(n), "capa": int(n) // m.d_mlp, "idx": int(n) % m.d_mlp,
                          "z": round(float(z[n]), 2), "empuja": m.mejores_tokens(emp[j], 6)}
                         for j, n in enumerate(top)]}


# ---------------------------------------------------------------- mapa completo

def calcula(nombre, datos, avisa=lambda t: None):
    m = motor.modelo(MODELO)
    F = datos["facetas"]
    nombres = list(F[0]["x"])
    total = sum(len(f["fondo"]) + sum(len(v) for v in f["x"].values()) for f in F)
    fondo, temas, n = [], {t: [] for t in nombres}, 0
    for f in F:
        for x in f["fondo"]:
            fondo.append(fondo_de(m, f["patron"], x, f["nombre"]))
        for t, xs in f["x"].items():
            temas[t] += [entrada(m, f["patron"], x, f["nombre"]) for x in xs]
        n += len(f["fondo"]) + sum(len(v) for v in f["x"].values())
        avisa(f"{datos['nombre']}: {n} de {total} prompts")
    zonas = []
    for t in nombres:
        avisa(f"{datos['nombre']}: buscando la zona de {t}")
        z = zona(m, t, temas[t], fondo)
        z["grupo"] = datos["nombre"]
        z["auc_otros"] = auc_otros(m, t, temas, fondo)
        z["prompts"] = [d["prompt"] for d in temas[t]]
        p = desde_pesos(m, datos["palabras"][t])
        z["pesos"] = [q["n"] for q in p["neuronas"]]
        zonas.append(z)
    ap = apagado(m, temas, fondo, avisa)
    return {"modelo": MODELO, "n_capas": m.n_capas, "d_mlp": m.d_mlp, "nombre": datos["nombre"],
            "zonas": zonas, "apagado": ap}


def auc_otros(m, tema, temas, fondo, k=30):
    """¿Distingue la zona este tema de los OTROS temas, en facetas no vistas?"""
    facetas = sorted({d["faceta"] for d in temas[tema]})
    aucs = []
    for f in facetas:
        td = [d for d in temas[tema] if d["faceta"] != f]
        tf = [d for d in fondo if d["faceta"] != f]
        z = torch.tensor(principales(m, td, tf, k), device=motor.DEVICE)
        u = motor.umbral_de(torch.stack([d["pico"] for d in tf]).abs().to(motor.DEVICE))

        def nota(items):
            p = torch.stack([d["pico"] for d in items]).abs().to(motor.DEVICE)
            return motor.encender(m, p, u)[:, z].float().mean(1).tolist()
        pos = nota([d for d in temas[tema] if d["faceta"] == f])
        neg = nota([d for t, v in temas.items() if t != tema for d in v if d["faceta"] == f])
        aucs.append(sum((a > b) + 0.5 * (a == b) for a in pos for b in neg) / (len(pos) * len(neg)))
    return round(sum(aucs) / len(aucs), 3)


def mapa(avisa=lambda t: None):
    """Todos los mapas, de caché si está al día."""
    out = []
    for nombre, datos in lee_mapas().items():
        ruta = ruta_cache(nombre, datos)
        if not os.path.exists(ruta):
            r = calcula(nombre, datos, avisa)
            os.makedirs(os.path.dirname(ruta), exist_ok=True)
            with open(ruta, "w", encoding="utf-8") as f:
                json.dump(r, f, ensure_ascii=False, separators=(",", ":"))
        with open(ruta, encoding="utf-8") as f:
            out.append(json.load(f))
    return out


def en_cache():
    return all(os.path.exists(ruta_cache(n, d)) for n, d in lee_mapas().items())


# ---------------------------------------------------------------- zonas del usuario

def reconoce(texto):
    """Si la frase sigue uno de los patrones de los mapas, devuelve (patrón, relleno, faceta)."""
    for datos in lee_mapas().values():
        for f in datos["facetas"]:
            a, b = f["patron"].split("{x}", 1)
            t = texto.strip()
            if t.startswith(a) and t.endswith(b) and len(t) > len(a) + len(b):
                return f["patron"], t[len(a):len(t) - len(b)], f["nombre"]
    return None


def entradas_usuario(m, prompts, avisa=lambda k: None):
    """
    prompts [{faceta, texto}] -> (entradas, fondo). Las frases que siguen un patrón conocido se
    miden en su hueco y contra el fondo de ese patrón; las demás, enteras y contra frases enteras.
    """
    dom, con_patron, libres = [], set(), False
    for k, p in enumerate(prompts):
        avisa(k)
        r = reconoce(p["texto"])
        if r:
            dom.append(entrada(m, r[0], r[1], r[2]))
            con_patron.add(r[0])
        else:
            dom.append(entrada(m, p["texto"], None, p.get("faceta") or "frases libres"))
            libres = True
    fondo = []
    for datos in lee_mapas().values():
        for f in datos["facetas"]:
            if f["patron"] in con_patron:
                fondo += [fondo_de(m, f["patron"], x, f["nombre"]) for x in f["fondo"]]
            if libres:
                fondo += [fondo_de(m, f["patron"].replace("{x}", x), None, "frases libres")
                          for x in f["fondo"][::2]]
    return dom, fondo


def zona_usuario(nombre, prompts, avisa=lambda t: None):
    if len(prompts) < 4:
        raise ValueError("hacen falta al menos 4 prompts para buscar una zona")
    m = motor.modelo(MODELO)
    dom, fondo = entradas_usuario(m, prompts,
                                  lambda k: avisa(f"{nombre}: prompt {k + 1} de {len(prompts)}"))
    avisa(f"{nombre}: comparando con el azar")
    z = zona(m, nombre, dom, fondo)
    z["grupo"] = "Mis zonas"
    z["prompts"] = [d["prompt"] for d in dom]
    z["encendidas"] = [d["enc"].nonzero().squeeze(1).tolist() for d in dom]
    z["pesos"] = []
    avisa(f"{nombre}: apagando la zona")
    z["apagado"] = apagado_usuario(m, dom, fondo)
    return z


def apagado_usuario(m, dom, fondo):
    """Como apagado(), con una sola zona: se busca en unos prompts y se mide en los otros."""
    g = torch.Generator().manual_seed(0)
    f = fondo[:: max(1, len(fondo) // 24)]
    base = {id(d): nll(m, d) for d in dom + f}
    r, n = {"propio": 0.0, "fondo": 0.0, "azar": 0.0}, 2 * CORTES
    for c in range(CORTES):
        orden = torch.randperm(len(dom), generator=g).tolist()
        for k in (0, 1):
            busca, mide = [dom[i] for i in orden[k::2]], [dom[i] for i in orden[1 - k::2]]
            ids = principales(m, busca, fondo)
            a, b = por_capas(m, ids), al_azar(m, ids, dom, semilla=c)
            r["propio"] += sum(nll(m, d, a) - base[id(d)] for d in mide) / len(mide) / n
            r["azar"] += sum(nll(m, d, b) - base[id(d)] for d in mide) / len(mide) / n
            r["fondo"] += sum(nll(m, d, a) - base[id(d)] for d in f) / len(f) / n
    return {q: round(v, 3) for q, v in r.items()}


# ---------------------------------------------------------------- frase -> zonas

def todas_las_zonas():
    """Zonas con neuronas: las de los mapas y las del usuario. {id: zona}"""
    out = {}
    import masivo
    listas = [m["zonas"] for m in mapa()] + [d["zonas"] for d in masivo.lista()]
    carpeta = os.path.join(BASE, "zonas")
    if os.path.isdir(carpeta):
        for f in sorted(os.listdir(carpeta)):
            if f.endswith(".json"):
                with open(os.path.join(carpeta, f), encoding="utf-8") as g:
                    listas.append([json.load(g)])
    for lista in listas:
        for z in lista:
            if z["neuronas"]:
                out[z["grupo"] + "/" + z["nombre"]] = z
    return out


_lector = {}


def lector(m):
    """
    Cómo se enciende la red con frases neutras enteras. El umbral sale de la mitad de las frases
    y la referencia ("lo normal") de la otra mitad, para no compararse consigo mismo.
    """
    with motor.CERROJO:
        return _lector_de(m)


def _lector_de(m):
    if m.nombre not in _lector:
        fr = [fondo_de(m, f["patron"].replace("{x}", x), None, "frases libres")
              for d in lee_mapas().values() for f in d["facetas"] for x in f["fondo"]]
        a, b = [torch.stack([e["pico"] for e in parte]).abs().to(motor.DEVICE)
                for parte in (fr[::2], fr[1::2])]
        u = motor.umbral_de(a)
        _lector[m.nombre] = (u, motor.encender(m, b, u))
    return _lector[m.nombre]


def frase(texto, zonas=None):
    """
    Qué zonas enciende una frase cualquiera. Para cada zona: fracción encendida, lo normal en
    frases neutras y cuántas desviaciones típicas se aparta (z).
    """
    m = motor.modelo(MODELO)
    zonas = todas_las_zonas() if zonas is None else zonas
    u, ref = lector(m)
    e = entrada(m, texto, None, "frase")
    enc = motor.encender(m, e["pico"].abs().to(motor.DEVICE).unsqueeze(0), u)[0]
    out, miembros = [], set()
    for ident, z in zonas.items():
        ids = [n["n"] for n in z["neuronas"]]
        miembros.update(ids)
        t = torch.tensor(ids, device=motor.DEVICE)
        f, b = float(enc[t].float().mean()), ref[:, t].float().mean(1)
        z_ = (f - float(b.mean())) / max(float(b.std()), 1 / len(ids))
        out.append({"id": ident, "nombre": z["nombre"], "grupo": z["grupo"], "fraccion": round(f, 4),
                    "normal": round(float(b.mean()), 4), "maximo": round(float(b.max()), 4),
                    "z": round(z_, 2), "n": len(ids)})
    out.sort(key=lambda o: -o["z"])
    lista = enc.nonzero().squeeze(1).tolist()
    pos = e["pos"]
    return {"texto": texto, "tokens": e["tokens"], "encendidas": lista, "zonas": out,
            "pos": {n: int(pos[n]) for n in lista if n in miembros}}


def estudia(ident):
    """Los prompts con los que se encontró una zona: qué enciende cada uno y en qué palabra."""
    m = motor.modelo(MODELO)
    zona_ = todas_las_zonas().get(ident)
    if zona_ is None:
        raise ValueError("esa zona ya no existe")
    grupo, nombre = ident.split("/", 1)
    import masivo
    if any(d["nombre"] == grupo for d in masivo.lista()):
        return masivo.prompts_de(grupo, nombre)
    datos = next((d for d in lee_mapas().values() if d["nombre"] == grupo), None)
    if datos:
        fondo = [fondo_de(m, f["patron"], x, f["nombre"]) for f in datos["facetas"] for x in f["fondo"]]
        dom = [entrada(m, f["patron"], x, f["nombre"]) for f in datos["facetas"] for x in f["x"][nombre]]
    else:
        dom, fondo = entradas_usuario(m, [{"texto": t} for t in zona_["prompts"]])
    u = motor.umbral_de(torch.stack([d["pico"] for d in fondo]).abs().to(motor.DEVICE))
    enc = motor.encender(m, torch.stack([d["pico"] for d in dom]).abs().to(motor.DEVICE), u).cpu()
    ids = {n["n"] for n in zona_["neuronas"]}
    out = []
    for d, e in zip(dom, enc):
        lista = e.nonzero().squeeze(1).tolist()
        out.append({"texto": d["prompt"], "faceta": d["faceta"], "tokens": d["tokens"], "hueco": d["hueco"],
                    "encendidas": lista, "pos": {n: int(d["pos"][n]) for n in lista if n in ids}})
    return out


if __name__ == "__main__":
    import sys
    sys.stdout.reconfigure(encoding="utf-8")
    for r in mapa(lambda t: print("  " + t)):
        print("\n" + r["nombre"])
        for z in r["zonas"]:
            print(f"  {z['nombre']:14s} zona {z['total']:4d}  azar {z['azar']}  AUC fondo {z['auc_fondo']} "
                  f"otros {z['auc_otros']}  {' '.join(z['inferido'][:8])}")
