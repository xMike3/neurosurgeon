"""
Cirugía de precisión: el mínimo de neuronas que lleva un comportamiento, comprobado de verdad.

Entrada: frases CON el comportamiento (A) y SIN él (B). Se reparten: unas para elegir y otras,
que no se usan para nada más, para comprobar.

1. Patrón: activación media de cada neurona en A y en B (frases de elegir, todas las palabras).
   delta = media_A - media_B. Operar = sumar ±dosis·delta solo en las neuronas elegidas
   (implantar suma, quitar resta). Así se conserva lo que cada neurona hace en su contexto.
2. Medida del comportamiento: log-prob media por palabra de las frases A menos la de las frases B
   (bits). Sube si el modelo "prefiere escribir como A". Es la medida de ActAdd (Turner et al. 2023).
3. Orden causal (attribution patching, Nanda 2023; Syed et al. 2023): con un gradiente se estima
   cuánto movería la medida cada neurona (delta · dMedida/dactivación) y, con otro, cuánto estropearía
   el texto neutro; se ordenan por efecto menos daño. Es una aproximación lineal: por eso se comprueba.
4. Comprobación con las frases de comprobar: se operan las k mejores (k = 1, 2, 4 … 1024) a ×1, ×2,
   ×4 y ×8 y se mide el efecto, el daño colateral (cuánto peor predice texto neutro que no se usó,
   bits por palabra) y lo mismo con k neuronas al azar (control) y con las k de más correlación
   (t de Welch entre frases: lo que haría una «zona»).
5. Codo: con cada intensidad, el k más pequeño que consigue el 80 % del mejor efecto medido.
El token de inicio no se toca nunca: el modelo lo usa como ancla de la atención.
"""
import json
import math
import os
import random
import re
import time

import torch

import motor
import vivo

BASE = os.path.dirname(os.path.abspath(__file__))
CARPETA = os.path.join(BASE, "cirugias")
LOTE = 12
KS = [1, 2, 4, 8, 16, 32, 64, 128, 256, 512, 1024]
AZAR = 4
UMBRAL = 0.8
DOSIS = [1, 2, 4, 8]
LARGO = 96


def _lote(m, textos):
    seqs = [[m.inicio] + m.tok(t, add_special_tokens=False, truncation=True,
                               max_length=LARGO - 1)["input_ids"] for t in textos]
    T = max(len(s) for s in seqs)
    pad = m.tok.pad_token_id if m.tok.pad_token_id is not None else m.inicio
    x = torch.full((len(seqs), T), pad, device=motor.DEVICE)
    mask = torch.zeros((len(seqs), T), dtype=torch.long, device=motor.DEVICE)
    for i, s in enumerate(seqs):
        x[i, :len(s)] = torch.tensor(s, device=motor.DEVICE)
        mask[i, :len(s)] = 1
    return x, mask


def _bits_por_frase(logits, x, mask):
    """log2-prob media por token de cada frase (negativa; más alta = más probable)."""
    lp = logits[:, :-1].float().log_softmax(-1).gather(-1, x[:, 1:, None])[..., 0]
    mk = mask[:, 1:].float()
    return (lp * mk).sum(1) / mk.sum(1).clamp(min=1) / math.log(2)


def _trozos(xs, n=LOTE):
    return [xs[k:k + n] for k in range(0, len(xs), n)]


def _suma(m, ids, delta):
    """Ganchos que suman delta[k] a la neurona ids[k] (índices globales)."""
    if ids is None or not len(ids):
        return []
    capa, idx = ids // m.d_mlp, ids % m.d_mlp
    gs = []
    for c in capa.unique().tolist():
        s = capa == c
        ii, dd = idx[s].to(motor.DEVICE), delta[s].to(motor.DEVICE)

        def g(_m, inp, ii=ii, dd=dd):
            x = inp[0].clone()
            ini = 1 if x.shape[1] > 1 else 0          # el token de inicio (ancla de la atención) no se toca
            x[:, ini:, ii] += dd.to(x.dtype)
            return (x,)
        gs.append(m.salidas[c].register_forward_pre_hook(g))
    return gs


def _por_frase(m, textos):
    """Activación media de cada neurona en cada frase (todas sus palabras) -> [frases, N]."""
    filas = []
    for tr in _trozos(textos):
        x, mask = _lote(m, tr)
        val = mask.bool().clone()
        val[:, 0] = False
        w = (val.float() / val.sum(1, keepdim=True).clamp(min=1))[..., None]
        capas = [None] * m.n_capas
        def hace(c):
            def g(_m, inp):
                capas[c] = (inp[0].detach().float() * w).sum(1)
            return g
        with motor.CERROJO:
            gs = [mod.register_forward_pre_hook(hace(c)) for c, mod in enumerate(m.salidas)]
            try:
                with torch.no_grad():
                    m.model(x, attention_mask=mask, use_cache=False)
            finally:
                for g in gs:
                    g.remove()
        filas.append(torch.cat(capas, 1))
    return torch.cat(filas)


def _gradiente(m, grupos):
    """d(medida)/d(activación) sumado sobre palabras y frases -> [N].
    grupos = [(frases, signo)]: medida = suma de signo · media de bits de cada grupo."""
    G = torch.zeros(m.n_capas, m.d_mlp, device=motor.DEVICE)
    for textos, signo in grupos:
        for tr in _trozos(textos, 8):
            x, mask = _lote(m, tr)
            val = mask.bool().clone()
            val[:, 0] = False
            eps = [None] * m.n_capas
            def hace(c):
                def g(_m, inp):
                    e = torch.zeros_like(inp[0], requires_grad=True)
                    eps[c] = e
                    return (inp[0] + e,)
                return g
            with motor.CERROJO:
                gs = [mod.register_forward_pre_hook(hace(c)) for c, mod in enumerate(m.salidas)]
                try:
                    with torch.enable_grad():
                        out = m.model(x, attention_mask=mask, use_cache=False)
                        med = signo * _bits_por_frase(out.logits, x, mask).sum() / len(textos)
                        grads = torch.autograd.grad(med, eps)
                finally:
                    for g in gs:
                        g.remove()
            for c, gr in enumerate(grads):
                G[c] += (gr.float() * val[..., None]).sum((0, 1))
            del out, grads, eps
    return G.reshape(-1)


def _bits(m, textos, ids=None, delta=None):
    out = []
    for tr in _trozos(textos):
        x, mask = _lote(m, tr)
        with motor.CERROJO:
            gs = _suma(m, ids, delta)
            try:
                with torch.no_grad():
                    lg = m.model(x, attention_mask=mask, use_cache=False).logits
            finally:
                for g in gs:
                    g.remove()
        out.append(_bits_por_frase(lg, x, mask))
    return torch.cat(out)


def _mide(m, At, Bt, Nt, ids, delta, base):
    a, b, n = _bits(m, At, ids, delta), _bits(m, Bt, ids, delta), _bits(m, Nt, ids, delta)
    pref = float(a.mean() - b.mean())
    return {"efecto": round(pref - base["pref"], 4), "dano": round(base["neutro"] - float(n.mean()), 4)}


def genera(m, texto, ids=None, delta=None, n=32):
    """Texto que sigue (voraz, con freno de repeticiones), con o sin operar."""
    pre = m.tok(texto, add_special_tokens=False, truncation=True, max_length=200)["input_ids"]
    x = torch.tensor([[m.inicio] + pre], device=motor.DEVICE)
    pasado, vistos, sale = None, list(pre), []
    with motor.CERROJO:
        gs = _suma(m, ids, delta)
        try:
            for _ in range(n):
                with torch.no_grad():
                    out = m.model(x, past_key_values=pasado, use_cache=True)
                pasado = out.past_key_values
                lg = out.logits[0, -1].float()
                for t in set(vistos[-40:]):
                    lg[t] = lg[t] / 1.3 if lg[t] > 0 else lg[t] * 1.3
                sig = int(lg.argmax())
                if sig == m.tok.eos_token_id:
                    break
                sale.append(sig)
                vistos.append(sig)
                x = torch.tensor([[sig]], device=motor.DEVICE)
        finally:
            for g in gs:
                g.remove()
    return m.tok.decode(sale)


def busca(nombre, A, B, modo="implantar", pruebas=(), etiqueta="", avisa=print):
    """Ordena las neuronas por su efecto causal sobre A frente a B y lo comprueba de verdad
    con 1…1024 neuronas y varias intensidades, frente al azar y frente a elegir por correlación."""
    A = [t.strip() for t in A if t and t.strip()]
    B = [t.strip() for t in B if t and t.strip()]
    if len(A) < 4 or len(B) < 4:
        raise ValueError("hacen falta al menos 4 frases con el comportamiento y 4 sin él (mejor 15 o más de cada)")
    m = motor.modelo(nombre)
    v = vivo.vivo(nombre)
    A2, B2 = A[:], B[:]
    random.Random(0).shuffle(A2)
    random.Random(0).shuffle(B2)
    Ae, At = A2[0::2], A2[1::2]                    # para elegir / para comprobar (no se mezclan)
    Be, Bt = B2[0::2], B2[1::2]
    usadas = set(A) | set(B)
    neutras = [t for t in vivo.frases_neutras() if t not in usadas]
    random.Random(1).shuffle(neutras)
    Ne, Nt = neutras[:24], neutras[24:64]          # neutras para elegir / para medir el daño
    s = 1.0 if modo == "implantar" else -1.0

    avisa(f"Patrón: cada neurona en {len(Ae)} + {len(Be)} frases…")
    pa, pb = _por_frase(m, Ae), _por_frase(m, Be)
    delta = pa.mean(0) - pb.mean(0)
    t = delta / (pa.var(0) / len(Ae) + pb.var(0) / len(Be) + 1e-8).sqrt()       # t de Welch entre frases
    avisa("Orden causal: gradiente del comportamiento y del texto neutro…")
    G = _gradiente(m, [(Ae, 1.0), (Be, -1.0)])
    GN = _gradiente(m, [(Ne, 1.0)])
    efecto_est = delta * G                         # cuánto movería la medida (ya en la dirección del modo)
    dano_est = (-(s * delta) * GN).clamp(min=0)    # cuánto empeoraría el texto neutro
    punt = efecto_est - dano_est
    orden = torch.argsort(punt, descending=True)
    orden = orden[punt[orden] > 0][:max(KS)].cpu()
    if not len(orden):
        raise ValueError("ninguna neurona empuja en esa dirección sin estropear el resto: añade más frases")
    corr = torch.argsort(t.abs(), descending=True)[:max(KS)].cpu()   # lo que haría una «zona»: solo correlación
    desv = v.desv.reshape(-1).cpu()
    dl = delta.cpu()

    avisa("Línea base con las frases de comprobar…")
    a0, b0, n0 = _bits(m, At), _bits(m, Bt), _bits(m, Nt)
    base = {"pref": float(a0.mean() - b0.mean()), "neutro": float(n0.mean())}

    ks = [k for k in KS if k <= len(orden)]
    if ks[-1] < len(orden):
        ks.append(len(orden))
    curvas, total, j = {}, len(DOSIS) * len(ks), 0
    for x in DOSIS:
        d = s * x * dl
        filas = []
        for k in ks:
            j += 1
            avisa(f"Comprobando de verdad: {k} neuronas a ×{x} ({j} de {total})…")
            ids, ic = orden[:k], corr[:k]
            r, rc = _mide(m, At, Bt, Nt, ids, d[ids], base), _mide(m, At, Bt, Nt, ic, d[ic], base)
            az = []
            for q in range(AZAR):
                ia = torch.tensor(random.Random(1000 * k + q).sample(range(m.N), k))
                az.append(s * _mide(m, At, Bt, Nt, ia, d[ia], base)["efecto"])
            mu = sum(az) / len(az)
            sd = (sum((y - mu) ** 2 for y in az) / max(1, len(az) - 1)) ** 0.5
            filas.append({"k": k, "efecto": round(s * r["efecto"], 4), "dano": r["dano"],
                          "correlacion": round(s * rc["efecto"], 4), "dano_correlacion": rc["dano"],
                          "azar": round(mu, 4), "azar_sd": round(sd, 4)})
        mejor = max(c["efecto"] for c in filas)
        codo = next((c["k"] for c in filas if c["efecto"] >= UMBRAL * mejor), filas[-1]["k"]) if mejor > 0 else None
        curvas[str(x)] = {"filas": filas, "codo": codo}

    neuronas = [{"n": int(n), "capa": int(n) // m.d_mlp, "i": int(n) % m.d_mlp,
                 "ds": round(float(dl[n] / desv[n]), 4), "t": round(float(t[n]), 2)} for n in orden.tolist()]

    dosis0 = 4 if "4" in curvas else DOSIS[0]
    k0 = curvas[str(dosis0)]["codo"] or ks[0]
    comparas = []
    for p in [p for p in pruebas if p and p.strip()][:3]:
        avisa(f"Antes / después: «{p[:40]}»…")
        ids = orden[:k0]
        comparas.append({"texto": p, "antes": genera(m, p), "despues": genera(m, p, ids, s * dosis0 * dl[ids])})

    res = {"modelo": nombre, "etiqueta": etiqueta, "modo": modo, "fecha": time.strftime("%Y-%m-%d %H:%M"),
           "n": {"elegir": [len(Ae), len(Be)], "comprobar": [len(At), len(Bt)], "neutras": len(Nt)},
           "base": {k2: round(v2, 4) for k2, v2 in base.items()}, "dosis": DOSIS, "curvas": curvas,
           "elegido": {"dosis": dosis0, "k": k0}, "neuronas": neuronas, "n_capas": m.n_capas, "d_mlp": m.d_mlp,
           "pruebas": comparas}
    os.makedirs(CARPETA, exist_ok=True)
    nom = re.sub(r"[^\w-]+", "_", f"{etiqueta or 'cirugia'}_{modo}_{time.strftime('%Y%m%d-%H%M%S')}")[:80]
    with open(os.path.join(CARPETA, nom + ".json"), "w", encoding="utf-8") as f:
        json.dump(res, f, ensure_ascii=False, indent=1)
    res["fichero"] = nom
    return res


def patron(nombre, A, B=None, ids=None):
    """Δ de cada neurona en sus desviaciones típicas: media en las frases A menos media en las B
    (o menos su normal μ si no hay B). La media de una frase es la de todas sus palabras, sin el token
    de inicio; luego se promedia entre frases. Es el patrón que suman «Implantar» y la cirugía de precisión."""
    A = [t.strip() for t in A if t and t.strip()][:400]
    B = [t.strip() for t in (B or []) if t and t.strip()][:400]
    if not A:
        raise ValueError("no hay frases para medir el patrón")
    m = motor.modelo(nombre)
    v = vivo.vivo(nombre)
    a = _por_frase(m, A).mean(0)
    b = _por_frase(m, B).mean(0) if B else v.media.reshape(-1)
    ds = ((a - b) / v.desv.reshape(-1)).cpu()
    ids = list(range(m.N)) if ids is None else [int(n) for n in ids if 0 <= int(n) < m.N]
    return {int(n): round(float(ds[n]), 3) for n in ids}
