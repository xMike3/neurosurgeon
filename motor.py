# -*- coding: utf-8 -*-
"""
Motor de intersecciones de NeuroSurgeon.

Idea: si varios prompts muy distintos tratan del mismo dominio, las neuronas que
se encienden en TODOS (y no con otros temas) son la "zona" de ese dominio.

Definiciones (todo se lee del modelo real, sin modificarlo)
-----------------------------------------------------------
- Neurona      : entrada de la proyección de salida del MLP de cada bloque. En GPT-2
                 es la salida de la GELU; en Qwen, la puerta SwiGLU.
- Pico         : valor de la neurona en el token donde |activación| es máxima, mirando
                 SOLO los tokens que rellenan el hueco {x} del patrón (en una frase
                 libre, todos). Se antepone un token de inicio y se descarta, porque la
                 primera posición tiene activaciones enormes que no dependen del texto.
- Encendida    : |pico| supera el cuantil Q de esa misma neurona en los prompts de
                 control Y está en el TOP de su capa en ese prompt. Cada prompt enciende
                 como mucho TOPE de la red (las que más se pasan de su cuantil): sin ese
                 tope, los prompts largos encienden más solo por ser largos.
- Cobertura    : media, entre facetas, de la fracción de prompts de la faceta en que
                 está encendida. 1 = se enciende siempre, en todas las facetas.
- Zona         : neuronas con cobertura >= umbral.
- Azar         : se barajan las etiquetas dominio/control dentro de cada faceta y se
                 repite todo. Dice cuántas neuronas habría en la zona por casualidad.
                 El umbral automático es el menor con azar <= 10 % de lo observado.
- Validación   : se busca la zona ocultando una faceta y se mira si reconoce los
                 prompts ocultos frente a los controles de esa faceta (AUC; 0,5 = azar).
- Camino       : peso real entre dos neuronas de la zona, w_out(i)·w_in(j) (coseno),
                 si es excepcional frente a pares al azar y ambas se encienden en el
                 mismo token. No incluye los saltos por atención.
"""
import os
import threading
from collections import Counter

import torch
from huggingface_hub import snapshot_download
from transformers import AutoModelForCausalLM, AutoTokenizer

DEVICE = "cuda" if torch.cuda.is_available() else "cpu"
Q = 0.95            # cuantil de los controles que hay que superar
TOP = 0.10          # fracción superior de su capa en la que debe estar
TOPE = 0.02         # fracción máxima de la red que puede encender un prompt
FDR = 0.10          # azar / observado máximo para el umbral automático
MIN_CONTROLES = 20  # por debajo, el cuantil no significa nada
REJILLA = [round(0.05 * i, 2) for i in range(2, 21)]
CERROJO = threading.RLock()   # una sola pasada del modelo a la vez


def carpeta_local(nombre):
    """
    Carpeta con los pesos. Si ya están descargados no toca la red: cargar por nombre
    hace que transformers consulte Hugging Face incluso con el modelo en caché (Qwen
    no arrancaba sin internet). max_workers=1 evita un fallo de enlaces en Windows.
    """
    que = dict(allow_patterns=["*.json", "*.txt", "model.safetensors"], ignore_patterns=["onnx/*"])
    try:
        ruta = snapshot_download(nombre, local_files_only=True, **que)
        if os.path.exists(os.path.join(ruta, "model.safetensors")):
            return ruta
    except Exception:
        pass
    print(f"[neurosurgeon] descargando {nombre}…")
    return snapshot_download(nombre, max_workers=1, **que)


_TOK = threading.Lock()


class TokSeguro:
    """El tokenizador rápido de HF no admite dos hilos a la vez ("Already borrowed"):
    las llamadas que tokenizan o decodifican pasan de una en una."""

    def __init__(self, tok):
        self._t = tok

    def __call__(self, *a, **k):
        with _TOK:
            return self._t(*a, **k)

    def encode(self, *a, **k):
        with _TOK:
            return self._t.encode(*a, **k)

    def decode(self, *a, **k):
        with _TOK:
            return self._t.decode(*a, **k)

    def convert_tokens_to_ids(self, *a, **k):
        with _TOK:
            return self._t.convert_tokens_to_ids(*a, **k)

    def __len__(self):
        return len(self._t)

    def __getattr__(self, nombre):
        return getattr(self._t, nombre)


class Modelo:
    """Carga un modelo y expone sus neuronas MLP de forma uniforme."""

    def __init__(self, nombre):
        self.nombre = nombre
        ruta = carpeta_local(nombre)
        self.tok = TokSeguro(AutoTokenizer.from_pretrained(ruta))
        self.model = AutoModelForCausalLM.from_pretrained(ruta, dtype=torch.float32)
        self.model = self.model.to(DEVICE).eval()
        if hasattr(self.model, "transformer"):                       # GPT-2
            bloques = list(self.model.transformer.h)
            self.salidas = [b.mlp.c_proj for b in bloques]
            self.W_out = [b.mlp.c_proj.weight.detach() for b in bloques]
            self.W_in = [b.mlp.c_fc.weight.detach().T for b in bloques]
            self.norma = self.model.transformer.ln_f
        else:                                                        # Qwen / Llama
            bloques = list(self.model.model.layers)
            self.salidas = [b.mlp.down_proj for b in bloques]
            self.W_out = [b.mlp.down_proj.weight.detach().T for b in bloques]
            self.W_in = [b.mlp.gate_proj.weight.detach() for b in bloques]
            self.norma = self.model.model.norm
        self.W_U = self.model.get_output_embeddings().weight.detach()
        self.n_capas = len(bloques)
        self.d_mlp = self.W_out[0].shape[0]
        self.N = self.n_capas * self.d_mlp
        self.max_len = min(getattr(self.model.config, "max_position_embeddings", 1024), 1024)
        self.inicio = self.tok.bos_token_id
        if self.inicio is None:
            self.inicio = self.tok.convert_tokens_to_ids("<|endoftext|>")
        self._azar_pesos = {}

    def correr(self, patron, x=None):
        """
        patron con {x} + relleno, o una frase suelta (x=None).
        -> picos con signo [N] (cpu), posición del pico [N] (cpu), tokens, índices del hueco.
        """
        if x is None or "{x}" not in patron:
            prompt, ini, fin = patron, 0, len(patron)
        else:
            ini = patron.index("{x}")
            fin = ini + len(x)
            prompt = patron.replace("{x}", x, 1)
        e = self.tok(prompt, add_special_tokens=False, truncation=True,
                     max_length=self.max_len - 1, return_offsets_mapping=True)
        ids = e["input_ids"]
        hueco = [i for i, (a, b) in enumerate(e["offset_mapping"]) if b > ini and a < fin]
        if not ids or not hueco:
            raise ValueError("el prompt está vacío o el hueco queda fuera de la ventana del modelo")
        entrada = torch.tensor([[self.inicio] + ids], device=DEVICE)
        sel = torch.tensor(hueco, device=DEVICE) + 1      # +1 por el token de inicio
        acts, ganchos = [None] * self.n_capas, []
        with CERROJO:
            for i, m in enumerate(self.salidas):
                ganchos.append(m.register_forward_pre_hook(
                    lambda _m, inp, i=i: acts.__setitem__(i, inp[0].detach()[0, sel])))
            try:
                with torch.no_grad():
                    self.model(entrada, use_cache=False)
            finally:
                for g in ganchos:
                    g.remove()
        a = torch.stack(acts)                        # [capas, hueco, d_mlp]
        pos = a.abs().argmax(dim=1)                  # [capas, d_mlp]
        pico = a.gather(1, pos.unsqueeze(1)).squeeze(1)
        pos = sel[pos] - 1                           # índice dentro del prompt
        return (pico.reshape(-1).float().cpu(), pos.reshape(-1).short().cpu(),
                [self.tok.decode([t]) for t in ids], hueco)

    def w_out(self, capas, idx):
        return torch.stack([self.W_out[l][i] for l, i in zip(capas, idx)])

    def w_in(self, capas, idx):
        return torch.stack([self.W_in[l][i] for l, i in zip(capas, idx)])

    def azar_pesos(self, la, lb):
        """Media y desviación del coseno w_out(la)·w_in(lb) entre pares al azar."""
        if (la, lb) not in self._azar_pesos:
            g = torch.Generator(device=DEVICE).manual_seed(la * 1000 + lb)
            n = min(600, self.d_mlp)
            norm = torch.nn.functional.normalize
            a = norm(self.W_out[la][torch.randperm(self.d_mlp, generator=g, device=DEVICE)[:n]], dim=1)
            b = norm(self.W_in[lb][torch.randperm(self.d_mlp, generator=g, device=DEVICE)[:n]], dim=1)
            c = a @ b.T
            self._azar_pesos[(la, lb)] = (float(c.mean()), float(c.std()) + 1e-8)
        return self._azar_pesos[(la, lb)]

    def logits_de(self, direcciones):
        """Cuánto empuja cada dirección [n, d_model] a cada token (en desviaciones típicas)."""
        d = direcciones - direcciones.mean(-1, keepdim=True)
        logits = (d * self.norma.weight.detach()) @ self.W_U.T
        logits = logits - logits.mean(-1, keepdim=True)
        return logits / (logits.std(-1, keepdim=True) + 1e-8)

    def mejores_tokens(self, puntos, k):
        """Los k tokens legibles (con letras, sin repetir) de mayor puntuación."""
        out = []
        for i in puntos.topk(k * 12).indices.tolist():
            w = self.tok.decode([i]).strip()
            letras = sum(ch.isalpha() for ch in w)
            if "\ufffd" in w or letras < (1 if any(ord(ch) > 0x2E80 for ch in w) else 3):
                continue
            if w.lower() not in (o.lower() for o in out):
                out.append(w)
            if len(out) == k:
                break
        return out

    def dominio_inferido(self, W, delta, cob, capas, k=24):
        """
        ¿De qué "habla" un grupo de neuronas? Fusiona dos rankings de tokens:
        la suma de lo que escriben todas, y el voto de las de la mitad alta del modelo.
        """
        rank = self.logits_de((W * delta.unsqueeze(1)).sum(0, keepdim=True))[0]
        puntos = 1 / (20 + rank.argsort(descending=True).argsort().float())
        alta = torch.tensor(capas, device=W.device) >= self.n_capas // 2
        if alta.any():
            z = self.logits_de(W[alta] * delta[alta].sign().unsqueeze(1))
            votos = ((z - 3).clamp(0, 4) * (cob[alta] ** 2).unsqueeze(1)).sum(0)
            puntos = puntos + 1 / (20 + votos.argsort(descending=True).argsort().float())
        return self.mejores_tokens(puntos, k)


_modelos = {}


def modelo(nombre):
    with CERROJO:
        if nombre not in _modelos:
            print(f"[neurosurgeon] cargando {nombre} en {DEVICE} (la 1ª vez descarga pesos)")
            _modelos[nombre] = Modelo(nombre)
        return _modelos[nombre]


# ---------------------------------------------------------------- estadística

def en_top_de_capa(m, picos):
    """bool [P, N]: ¿está la neurona en el TOP de su capa en cada prompt?"""
    a = picos.abs().reshape(-1, m.n_capas, m.d_mlp)
    k = max(1, int(TOP * m.d_mlp))
    corte = a.topk(k, dim=-1).values[..., -1:]
    return (a >= corte).reshape(-1, m.N)


def encender(m, a, umbral, top=None):
    """a = |picos| [P, N] -> bool [P, N] con las neuronas encendidas de cada prompt."""
    enc = (a > umbral) & (en_top_de_capa(m, a) if top is None else top)
    exceso = torch.where(enc, a / (umbral + 1e-6), torch.zeros_like(a))
    corte = exceso.topk(max(1, int(TOPE * m.N)), dim=1).values[:, -1:]
    return enc & (exceso >= corte)


def umbral_de(controles_abs):
    """Cuantil Q por neurona, por rango (sin interpolar)."""
    n = controles_abs.shape[0]
    k = max(1, int(round((1 - Q) * n)))
    return controles_abs.topk(k, dim=0).values[-1]


def cobertura(enc, facetas, plan=None):
    """
    enc bool [P, N], facetas lista [P] -> cobertura [N].
    plan {faceta: nº de prompts previstos}: a mitad de la lista divide entre lo
    previsto, para que la cobertura vaya creciendo en vez de empezar en 1.
    """
    total = torch.zeros(enc.shape[1], device=enc.device)
    for f in sorted(set(facetas)):
        sel = torch.tensor([i for i, g in enumerate(facetas) if g == f], device=enc.device)
        total += enc[sel].float().sum(0) / max(len(sel), (plan or {}).get(f, 0))
    return total / len(set(facetas) | set(plan or {}))


def umbral_auto(tamanos, azar_media):
    """Menor umbral cuya falsa alarma esperada no pasa de FDR (o None)."""
    for t, n, a in zip(REJILLA, tamanos, azar_media):
        if n > 0 and a / n <= FDR:
            return t
    return None


def azar(m, picos, es_dom, facetas, n_perm=100, semilla=0):
    """
    Permuta dominio/control dentro de cada faceta y recalcula todo.
    -> matriz [n_perm, len(REJILLA)] con nº de neuronas por encima de cada umbral.
    Si alguna faceta no tiene controles propios, se barajan todas juntas.
    """
    a = picos.abs()
    top = en_top_de_capa(m, picos)
    es_dom = torch.tensor(es_dom)
    grupos = {}
    for i, f in enumerate(facetas):
        grupos.setdefault(f, []).append(i)
    if any(es_dom[idx].any() and es_dom[idx].all() for idx in grupos.values()):
        bloques, estratos = [list(range(len(facetas)))], False
    else:
        bloques, estratos = list(grupos.values()), True
    g = torch.Generator().manual_seed(semilla)
    fac_dom = [f for f, d in zip(facetas, es_dom.tolist()) if d]
    out = []
    for _ in range(n_perm):
        marca = es_dom.clone()
        for idx in bloques:
            t = torch.tensor(idx)
            marca[t] = es_dom[t[torch.randperm(len(idx), generator=g)]]
        d = marca.nonzero().squeeze(1)
        c = (~marca).nonzero().squeeze(1)
        u = umbral_de(a[c.to(a.device)])
        enc = encender(m, a[d.to(a.device)], u, top[d.to(a.device)])
        # sin estratos, los falsos prompts heredan el reparto de facetas del dominio real
        fac = [facetas[i] for i in d.tolist()] if estratos else fac_dom
        cob = cobertura(enc, fac)
        out.append([int((cob >= t - 1e-6).sum()) for t in REJILLA])
    return torch.tensor(out, dtype=torch.float)


def trozos_repetidos(dom, ctrl, minimo=0.25):
    """
    Trozos de palabra (tokens del modelo) que están en muchos rellenos del dominio y en
    pocos controles. Si los hay, parte de la zona puede responder al trozo y no al concepto.
    """
    def frec(ps):
        c = Counter()
        for p in ps:
            c.update({p["tokens"][i].strip().lower() for i in p["hueco"]})
        return {w: n / max(1, len(ps)) for w, n in c.items() if sum(ch.isalpha() for ch in w) >= 3}
    fd, fc = frec(dom), frec(ctrl)
    return sorted(((w, round(v, 2)) for w, v in fd.items()
                   if v >= minimo and fc.get(w, 0) < 0.1), key=lambda t: -t[1])


class Sesion:
    """Un experimento: controles calibrados + prompts del dominio que se van inyectando."""

    def __init__(self, nombre_modelo):
        self.m = modelo(nombre_modelo)
        self.ctrl = []        # dicts {prompt, faceta, pico, tokens, hueco}
        self.dom = []         # lo mismo + {pos, enc}
        self.umbral = None

    def anadir_control(self, patron, x, faceta):
        pico, _, tokens, hueco = self.m.correr(patron, x)
        self.ctrl.append({"prompt": patron.replace("{x}", x, 1), "faceta": faceta,
                          "pico": pico, "tokens": tokens, "hueco": hueco})
        self.umbral = None

    def _umbral(self):
        if self.umbral is None:
            if len(self.ctrl) < MIN_CONTROLES:
                raise ValueError(f"hacen falta al menos {MIN_CONTROLES} controles "
                                 f"(hay {len(self.ctrl)})")
            c = torch.stack([c["pico"] for c in self.ctrl]).abs().to(DEVICE)
            self.umbral = umbral_de(c).cpu()
        return self.umbral

    def encendidas(self, pico):
        return encender(self.m, pico.abs().unsqueeze(0), self._umbral())[0]

    def inyectar(self, patron, x, faceta):
        self._umbral()
        pico, pos, tokens, hueco = self.m.correr(patron, x)
        enc = self.encendidas(pico)
        self.dom.append({"prompt": patron.replace("{x}", x, 1), "faceta": faceta, "pico": pico,
                         "pos": pos, "tokens": tokens, "hueco": hueco, "enc": enc})
        return len(self.dom) - 1, enc.nonzero().squeeze(1).tolist(), tokens, hueco

    def activos(self, fuera=()):
        fuera = set(fuera)
        return [d for i, d in enumerate(self.dom) if i not in fuera]

    def _cobertura(self, dom, plan=None):
        enc = torch.stack([d["enc"] for d in dom]).to(DEVICE)
        return enc, cobertura(enc, [d["faceta"] for d in dom], plan)

    def caminos_vivos(self, fuera=(), plan=None, n=200):
        """Caminos provisionales durante la inyección: entre las neuronas que más coinciden."""
        dom = self.activos(fuera)
        if len(dom) < 2:
            return []
        enc, cob = self._cobertura(dom, plan)
        cob = cob * (enc.sum(0) >= 2)
        zona = cob.topk(n).indices
        zona = zona[cob[zona] > 0]
        if len(zona) < 2:
            return []
        signo = torch.stack([d["pico"] for d in dom]).to(DEVICE)[:, zona].mean(0)
        return self._caminos(dom, zona, (zona // self.m.d_mlp).tolist(),
                             (zona % self.m.d_mlp).tolist(), signo, 150)

    def analizar(self, umbral_cob=0.5, fuera=(), max_zona=400, max_caminos=260):
        m, dom = self.m, self.activos(fuera)
        if not dom:
            raise ValueError("no hay prompts del dominio")
        _, cob = self._cobertura(dom)
        tam = [int((cob >= t - 1e-6).sum()) for t in REJILLA]
        zona = (cob >= umbral_cob - 1e-6).nonzero().squeeze(1)
        total = len(zona)
        pd = torch.stack([d["pico"] for d in dom]).to(DEVICE)
        pc = torch.stack([c["pico"] for c in self.ctrl]).to(DEVICE)
        delta = pd.mean(0) - pc.mean(0)
        orden = cob[zona] * 1000 + (delta[zona].abs() / (pc[:, zona].std(0, unbiased=False) + 1e-3))
        zona = zona[orden.argsort(descending=True)][:max_zona]
        capas = (zona // m.d_mlp).tolist()
        idx = (zona % m.d_mlp).tolist()
        res = {"umbral": umbral_cob, "total": total, "mostradas": len(zona), "tamanos": tam,
               "rejilla": REJILLA, "neuronas": [], "caminos": [], "dominio_inferido": [],
               "trozos": trozos_repetidos(dom, self.ctrl)}
        if not len(zona):
            return res
        dz = delta[zona]
        W = m.w_out(capas, idx)
        z = m.logits_de(W * dz.sign().unsqueeze(1))
        saltan = self._tokens_pico(dom, zona)
        for j in range(len(zona)):
            res["neuronas"].append({
                "n": int(zona[j]), "capa": capas[j], "idx": idx[j],
                "cob": round(float(cob[zona[j]]), 3), "delta": round(float(dz[j]), 3),
                "empuja": m.mejores_tokens(z[j], 6), **saltan[j]})
        res["dominio_inferido"] = m.dominio_inferido(W, dz, cob[zona], capas)
        res["caminos"] = self._caminos(dom, zona, capas, idx, dz, max_caminos)
        return res

    def _tokens_pico(self, dom, zona):
        """Con qué tokens salta cada neurona. Léxica = casi siempre con el mismo trozo."""
        out = []
        for z in zona.tolist():
            c = Counter(d["tokens"][int(d["pos"][z])].strip().lower() for d in dom if d["enc"][z])
            n = sum(c.values())
            out.append({"salta_con": [t for t, _ in c.most_common(4)], "veces": n,
                        "lexica": n >= 3 and c.most_common(1)[0][1] / n >= 0.6})
        return out

    def _caminos(self, dom, zona, capas, idx, signo, maximo):
        m = self.m
        n = len(zona)
        capas_t = torch.tensor(capas, device=DEVICE)
        norm = torch.nn.functional.normalize
        # se tiene en cuenta el signo con el que escribe cada neurona
        C = norm(m.w_out(capas, idx) * signo.sign().unsqueeze(1), dim=1) @ \
            norm(m.w_in(capas, idx), dim=1).T
        z = torch.full((n, n), -1e9, device=DEVICE)
        for la in sorted(set(capas)):
            for lb in sorted(set(capas)):
                if la < lb:
                    mu, sd = m.azar_pesos(la, lb)
                    s = (capas_t == la).unsqueeze(1) & (capas_t == lb).unsqueeze(0)
                    z[s] = ((C - mu) / sd)[s]
        # nº de prompts en que ambas se encienden en el MISMO token
        zc = zona.cpu()
        E = torch.stack([d["enc"][zc] for d in dom]).to(DEVICE)
        P = torch.stack([d["pos"][zc] for d in dom]).to(DEVICE)
        co = torch.zeros(n, n, device=DEVICE)
        for e, p in zip(E, P):
            co += e.unsqueeze(1) & e.unsqueeze(0) & (p.unsqueeze(1) == p.unsqueeze(0))
        ii, jj = ((z >= 3.3) & (co >= 2)).nonzero(as_tuple=True)   # 3,3 ~ 1 de cada 2000 pares
        if not len(ii):
            return []
        sel = (z[ii, jj] * co[ii, jj]).argsort(descending=True)[:maximo]
        zl = zona.tolist()
        return [{"de": zl[int(ii[s])], "a": zl[int(jj[s])], "z": round(float(z[ii[s], jj[s]]), 2),
                 "co": int(co[ii[s], jj[s]])} for s in sel]

    def azar(self, fuera=(), n_perm=100):
        dom = self.activos(fuera)
        if len(dom) < 2:
            raise ValueError("el azar necesita al menos 2 prompts del dominio")
        picos = torch.stack([d["pico"] for d in dom] + [c["pico"] for c in self.ctrl]).to(DEVICE)
        es_dom = [True] * len(dom) + [False] * len(self.ctrl)
        fac = [d["faceta"] for d in dom] + [c["faceta"] for c in self.ctrl]
        r = azar(self.m, picos, es_dom, fac, n_perm)
        _, cob = self._cobertura(dom)
        tam = [int((cob >= t - 1e-6).sum()) for t in REJILLA]
        media = r.mean(0).tolist()
        return {"rejilla": REJILLA, "reales": tam, "media": [round(v, 2) for v in media],
                "p95": [round(v, 1) for v in torch.quantile(r, 0.95, dim=0).tolist()],
                "n_perm": n_perm, "umbral_auto": umbral_auto(tam, media)}

    def validar(self, fuera=(), k=30):
        """Oculta una faceta, busca la zona con el resto y mira si reconoce la oculta."""
        dom = self.activos(fuera)
        facetas = sorted({d["faceta"] for d in dom} & {c["faceta"] for c in self.ctrl})
        if len(facetas) < 3:
            raise ValueError("la validación necesita al menos 3 facetas con dominio y controles")
        out = []
        for f in facetas:
            td = [d for d in dom if d["faceta"] != f]
            tc = [c for c in self.ctrl if c["faceta"] != f]
            if not td or len(tc) < MIN_CONTROLES:
                continue
            pc = torch.stack([c["pico"] for c in tc]).abs().to(DEVICE)
            pd = torch.stack([d["pico"] for d in td]).abs().to(DEVICE)
            u = umbral_de(pc)
            enc = encender(self.m, pd, u)
            exceso = (pd.mean(0) - pc.mean(0)) / (pc.std(0) + 1e-3)
            zona = (cobertura(enc, [d["faceta"] for d in td]) * 1000 + exceso).topk(k).indices

            def nota(items):
                p = torch.stack([i["pico"] for i in items]).abs().to(DEVICE)
                return encender(self.m, p, u)[:, zona].float().mean(1).tolist()

            pos = nota([d for d in dom if d["faceta"] == f])
            neg = nota([c for c in self.ctrl if c["faceta"] == f])
            auc = sum((a > b) + 0.5 * (a == b) for a in pos for b in neg) / (len(pos) * len(neg))
            out.append({"faceta": f, "auc": round(auc, 3)})
        if not out:
            raise ValueError("no hay controles suficientes para validar")
        return {"facetas": out, "auc": round(sum(o["auc"] for o in out) / len(out), 3), "k": k}

    def probar(self, prompt, zona_ids):
        """Fracción de la zona que enciende un prompt NUEVO (no se acumula)."""
        pico, _, tokens, _ = self.m.correr(prompt)
        enc = self.encendidas(pico)
        z = torch.tensor(zona_ids, dtype=torch.long)
        ids = z[enc[z]].tolist() if len(z) else []
        return (len(ids) / len(z) if len(z) else 0.0), ids, tokens
