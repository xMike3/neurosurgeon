# -*- coding: utf-8 -*-
"""
Mapeo masivo: miles de prompts etiquetados por categorías -> una zona por categoría.

Pensado para muchas frases, así que cambia un poco respecto a mapa.py:
- Las frases se pasan por lotes y de cada una solo se guardan las neuronas encendidas.
- Fondo: frases neutras enteras (español e inglés). Con una mitad se fija el umbral de cada
  neurona y con la otra se mide cuántas veces se enciende normalmente (p0).
- Zona de una categoría: neuronas que se encienden en esa categoría bastante más que en el
  fondo. Prueba binomial con corrección por las N neuronas (p < 0,01/N) y al menos el doble
  de lo normal. Con miles de frases el barajado de etiquetas deja de servir, por eso se usa esto.
- Validación: 5 pliegues. Se buscan las zonas sin un quinto de las frases y se adivina la
  categoría de ese quinto. Acierto frente al azar (la categoría más grande).

Se guarda en mapeos/<nombre>.json y aparece en la biblioteca del quirófano.
"""
import datetime
import json
import math
import os
import re

import torch
from scipy.stats import binom

import mapa
import motor
import vivo

BASE = os.path.dirname(os.path.abspath(__file__))
CARPETA = os.path.join(BASE, "mapeos")
LOTE = 24
K_ZONA = 100          # neuronas por zona para clasificar y apagar
MAX_ZONA = 400        # neuronas que se guardan por zona
MAX_FRASES = 20000


def ruta(nombre):
    if not re.fullmatch(r"[\w\- ]{1,60}", nombre or ""):
        raise ValueError("nombre no válido: usa letras, números, espacios o guiones")
    return os.path.join(CARPETA, nombre + ".json")


def picos_lote(m, textos):
    """Pico de |activación| de cada neurona en cada frase entera, por lotes. -> [B, N], pos [B, N]"""
    seqs = [[m.inicio] + m.tok(t, add_special_tokens=False, truncation=True,
                               max_length=min(m.max_len, 256) - 1)["input_ids"] for t in textos]
    T = max(len(s) for s in seqs)
    pad = m.tok.pad_token_id if m.tok.pad_token_id is not None else m.inicio
    x = torch.full((len(seqs), T), pad, device=motor.DEVICE)
    mask = torch.zeros((len(seqs), T), dtype=torch.long, device=motor.DEVICE)
    for i, s in enumerate(seqs):
        x[i, :len(s)] = torch.tensor(s, device=motor.DEVICE)
        mask[i, :len(s)] = 1
    valido = mask.bool().clone()
    valido[:, 0] = False                                   # el token de inicio no cuenta
    picos, pos = [None] * m.n_capas, [None] * m.n_capas
    def hace(c):
        def g(_m, inp):
            a = inp[0].detach().abs().masked_fill(~valido[..., None], -1)
            v, p = a.max(dim=1)
            picos[c], pos[c] = v, p - 1                    # posición sin el token de inicio
        return g
    with motor.CERROJO:
        gs = [mod.register_forward_pre_hook(hace(c)) for c, mod in enumerate(m.salidas)]
        try:
            with torch.no_grad():
                m.model(x, attention_mask=mask, use_cache=False)
        finally:
            for g in gs:
                g.remove()
    return (torch.stack(picos, 1).reshape(len(seqs), -1).float(),
            torch.stack(pos, 1).reshape(len(seqs), -1), [s[1:] for s in seqs])


def fondo(m):
    """Frases neutras enteras, en español e inglés."""
    fr = [f["patron"].replace("{x}", x) for d in mapa.lee_mapas().values()
          for f in d["facetas"] for x in f["fondo"]] + vivo.NEUTRAS_EN
    a = torch.cat([picos_lote(m, fr[k:k + LOTE])[0] for k in range(0, len(fr), LOTE)])
    return a[::2], a[1::2]


def significativas(k, n, p0, minimo=0.1):
    """Neuronas encendidas en k de n frases, bastante más que su tasa normal p0."""
    alfa = 0.01 / len(p0)
    p = torch.from_numpy(binom.sf((k - 1).cpu().numpy(), n, p0.cpu().numpy())).to(k.device)
    tasa = k.float() / n
    return (p < alfa) & (tasa >= 2 * p0) & (tasa >= minimo), tasa


def zonas_de(cuentas, n_por, p0, k=None):
    """cuentas [C, N] -> por categoría: máscara significativa, tasa y las k mejores."""
    out = []
    for c in range(cuentas.shape[0]):
        sig, tasa = significativas(cuentas[c], max(1, n_por[c]), p0)
        orden = torch.where(sig, tasa - p0, torch.full_like(tasa, -1.0))
        top = orden.topk(k or MAX_ZONA).indices
        top = top[sig[top]]
        out.append((sig, tasa, top))
    return out


def mapea(nombre, filas, avisa=lambda t: None):
    """filas [{texto, categoria}] -> mapeo guardado y devuelto."""
    destino = ruta(nombre)
    filas = [f for f in filas if (f.get("texto") or "").strip() and (f.get("categoria") or "").strip()]
    if len(filas) > MAX_FRASES:
        raise ValueError(f"como mucho {MAX_FRASES} frases por mapeo")
    cats = sorted({f["categoria"].strip() for f in filas})
    if len(cats) < 2:
        raise ValueError("hacen falta al menos 2 categorías")
    poco = [c for c in cats if sum(f["categoria"].strip() == c for f in filas) < 10]
    if poco:
        raise ValueError("cada categoría necesita al menos 10 frases; van cortas: " + ", ".join(poco))
    m = motor.modelo(mapa.MODELO)
    avisa("Midiendo el fondo neutro…")
    fa, fb = fondo(m)
    u = motor.umbral_de(fa.to(motor.DEVICE))
    enc_b = motor.encender(m, fb.to(motor.DEVICE), u)
    p0 = (enc_b.float().sum(0) + 1) / (enc_b.shape[0] + 2)
    media_fondo = torch.cat([fa, fb]).to(motor.DEVICE).mean(0)

    ci = {c: i for i, c in enumerate(cats)}
    lab = torch.tensor([ci[f["categoria"].strip()] for f in filas])
    C, N = len(cats), m.N
    lit, pos_lit, tokens = [], [], []
    suma = torch.zeros(C, N, device=motor.DEVICE)
    for k in range(0, len(filas), LOTE):
        trozo = filas[k:k + LOTE]
        a, p, toks = picos_lote(m, [f["texto"] for f in trozo])
        e = motor.encender(m, a, u)
        for j in range(len(trozo)):
            idx = e[j].nonzero().squeeze(1)
            lit.append(idx.cpu())
            pos_lit.append(p[j, idx].short().cpu())
            suma[ci[trozo[j]["categoria"].strip()]] += a[j]
        tokens += toks
        avisa(f"{nombre}: {min(k + LOTE, len(filas))} de {len(filas)} frases")
    tokens = [[m.tok.decode([t]) for t in s] for s in tokens]

    def cuenta(indices):
        out = torch.zeros(C, N, device=motor.DEVICE)
        for i in indices:
            out[lab[i]].index_add_(0, lit[i].to(motor.DEVICE), torch.ones(len(lit[i]), device=motor.DEVICE))
        return out
    todas = list(range(len(filas)))
    cnt = cuenta(todas)
    n_por = [int((lab == c).sum()) for c in range(C)]

    # ---- validación por pliegues
    avisa(f"{nombre}: validando (5 pliegues)…")
    g = torch.Generator().manual_seed(0)
    pliegue = torch.empty(len(filas), dtype=torch.long)
    for c in range(C):
        idx = (lab == c).nonzero().squeeze(1)
        pliegue[idx[torch.randperm(len(idx), generator=g)]] = torch.arange(len(idx)) % 5
    conf = torch.zeros(C, C, dtype=torch.long)
    for f in range(5):
        prueba = (pliegue == f).nonzero().squeeze(1).tolist()
        c_tr = cnt - cuenta(prueba)
        n_tr = [n_por[c] - sum(int(lab[i]) == c for i in prueba) for c in range(C)]
        zs = zonas_de(c_tr, n_tr, p0, K_ZONA)
        mascara = torch.zeros(C, N, dtype=torch.bool, device=motor.DEVICE)
        ref_m, ref_s = torch.zeros(C, device=motor.DEVICE), torch.ones(C, device=motor.DEVICE)
        for c, (_, _, top) in enumerate(zs):
            if len(top):
                mascara[c, top] = True
                r = enc_b[:, top].float().mean(1)
                ref_m[c], ref_s[c] = r.mean(), max(float(r.std()), 1 / len(top))
        tam = mascara.sum(1).clamp(min=1).float()
        for i in prueba:
            frac = mascara[:, lit[i].to(motor.DEVICE)].sum(1).float() / tam
            pred = int(((frac - ref_m) / ref_s).argmax())
            conf[lab[i], pred] += 1
    acierto = float(conf.diagonal().sum()) / len(filas)
    azar = max(n_por) / len(filas)
    z95 = 1.96
    n_ = len(filas)
    centro = (acierto + z95 ** 2 / (2 * n_)) / (1 + z95 ** 2 / n_)
    marg = z95 * math.sqrt(acierto * (1 - acierto) / n_ + z95 ** 2 / (4 * n_ * n_)) / (1 + z95 ** 2 / n_)

    # ---- zonas con todas las frases
    avisa(f"{nombre}: buscando las zonas…")
    zs = zonas_de(cnt, n_por, p0)
    en_cuantas = torch.stack([sig for sig, _, _ in zs]).sum(0)
    zonas, prompts = [], []
    for c, (sig, tasa, top) in enumerate(zs):
        capas, idx = (top // m.d_mlp).tolist(), (top % m.d_mlp).tolist()
        delta = suma[c] / max(1, n_por[c]) - media_fondo
        neuronas, inferido = [], []
        if len(top):
            W = m.w_out(capas, idx)
            emp = m.logits_de(W)
            inferido = m.dominio_inferido(W, delta[top], tasa[top], capas)
            for j, n in enumerate(top.tolist()):
                neuronas.append({"n": n, "capa": capas[j], "idx": idx[j], "cob": round(float(tasa[n]), 3),
                                 "normal": round(float(p0[n]), 3), "compartida": int(en_cuantas[n]) - 1,
                                 "empuja": m.mejores_tokens(emp[j], 6)})
        zonas.append({"nombre": cats[c], "grupo": nombre, "total": int(sig.sum()), "n_prompts": n_por[c],
                      "neuronas": neuronas, "caminos": [], "inferido": inferido, "umbral": None,
                      "azar": round(float(sig.numel() * 0.01 / sig.numel()), 3),
                      "propias": int((sig & (en_cuantas == 1)).sum()),
                      "acierto": round(float(conf[c, c]) / max(1, n_por[c]), 3)})
    ids = [set(n["n"] for n in z["neuronas"]) for z in zonas]
    for i, f in enumerate(filas):
        c = int(lab[i])
        prompts.append({"texto": f["texto"], "categoria": cats[c], "tokens": tokens[i],
                        "pos": {int(n): int(p) for n, p in zip(lit[i].tolist(), pos_lit[i].tolist()) if int(n) in ids[c]}})
    r = {"nombre": nombre, "modelo": mapa.MODELO, "fecha": datetime.datetime.now().isoformat(timespec="minutes"),
         "n": len(filas), "categorias": cats,
         "validacion": {"acierto": round(acierto, 3), "ic95": [round(centro - marg, 3), round(centro + marg, 3)],
                        "azar": round(azar, 3), "confusion": conf.tolist(), "k": K_ZONA},
         "zonas": zonas, "prompts": prompts}
    os.makedirs(CARPETA, exist_ok=True)
    with open(destino, "w", encoding="utf-8") as fh:
        json.dump(r, fh, ensure_ascii=False, separators=(",", ":"))
    return {k: v for k, v in r.items() if k != "prompts"}


def lista():
    """Biblioteca: los mapeos guardados, sin las frases."""
    out = []
    if os.path.isdir(CARPETA):
        for f in sorted(os.listdir(CARPETA)):
            if f.endswith(".json"):
                with open(os.path.join(CARPETA, f), encoding="utf-8") as g:
                    d = json.load(g)
                d.pop("prompts", None)
                out.append(d)
    return out


def prompts_de(nombre, categoria):
    with open(ruta(nombre), encoding="utf-8") as g:
        d = json.load(g)
    return [{"texto": p["texto"], "faceta": p["categoria"], "tokens": p["tokens"], "hueco": [],
             "encendidas": [], "pos": p["pos"]} for p in d["prompts"] if p["categoria"] == categoria]
