# -*- coding: utf-8 -*-
"""
Box en vivo: qué hace el modelo mientras escribes o hablas, sin temas predefinidos.

Nada de esto cambia los PESOS: lo que cambia con cada palabra son las ACTIVACIONES.

Línea base y referencia (por modelo, se calcula una vez y se guarda en cache/)
- Cada neurona tiene su media y su desviación en frases neutras (todas las palabras). Una neurona
  "se sale de lo normal" cuando |z| > 4, con z = (a - media) / desv. Así una z de 8 significa lo
  mismo de raro en cualquier capa: cada neurona se compara consigo misma.
- Con las mismas frases neutras se guarda cómo son las medidas en texto normal, para dar cada
  medida en PERCENTIL: "más que el 92 % del texto normal".

Medidas de la última palabra (las clásicas)
  incertidumbre  entropía de la predicción siguiente (bits)
  confianza      probabilidad de su primera opción
  sorpresa       bits de sorpresa de la última palabra (suma de sus trozos)
  perplejidad    perplejidad del texto entero: lo raro que le resulta (2^media de bits)
  rareza         % de neuronas con |z| > 4

Indicador de alucinación (a petición): se le pide 12 veces que siga y se mide lo insegura que es
la respuesta (entropía media de sus primeras 4 palabras) y cuántas respuestas distintas da.
Es un indicador, no un detector: un modelo puede inventarse algo con mucha seguridad.

Caminos: pares de neuronas activas ahora con peso directo w_out·w_in excepcional (z > 3 frente a
pares al azar). No incluye la atención.
Estimular: sumar k desviaciones a una neurona (o devolverla a su media) solo durante el cálculo.
"""
import math
import os
import re
from collections import Counter

import torch

import mapa
import motor

BASE = os.path.dirname(os.path.abspath(__file__))
UMBRAL_Z = 4.0
MAX_IDS = 2500
VERSION = 2

NEUTRAS_EN = [
    "The meeting starts at ten in room two.", "The bus comes every twenty minutes.",
    "Please print three copies of the form.", "The table is one and a half meters long.",
    "The package will arrive on Thursday morning.", "The library is closed on Sundays.",
    "The train leaves from platform four.", "There are six chairs in the kitchen.",
    "The report has twelve pages and two tables.", "The office is on the second floor.",
    "He parked the car next to the building.", "The shop opens at nine.",
    "The window faces the street.", "She wrote the date on the envelope.",
    "The file was saved in the shared folder.", "The road goes north for ten miles.",
    "They moved the boxes to the garage.", "The lamp is next to the sofa.",
    "The schedule changes in October.", "The water bottle is on the desk.",
    "The museum has three floors.", "He checked the time on his watch.",
    "The form asks for an address and a phone number.", "The class ends at noon.",
    "The street has a bakery and a pharmacy.", "The printer is out of paper.",
    "The elevator stops at every floor.", "The keys are in the drawer.",
    "The bridge crosses the river near the station.", "The list has forty names.",
]
VACIAS = set(("el la los las un una unos unas lo de del en y o a al que es fue son era ser se su sus por con "
              "como para pero esta este esto estos estas eso esa ese desde donde cuando muy mas más también tambien "
              "porque sobre entre hasta otro otra otros otras todo toda todos todas cada nada algo hace hacer tiene "
              "tienen puede pueden hay sido está estaba fueron será sera "
              "the a an of is was are were be in on at to and or it its this that with from for has have had his her "
              "their they them she he him not but as by which who what when where also very more most into than then there").split())
GENERICAS = set(("ciudad pueblo país lugar persona hombre mujer señor señora cosa parte nombre llamado llamada "
                 "conocida conocido llama city town country place person man woman thing part name called named known").split())


def frases_neutras():
    return [f["patron"].replace("{x}", x) for d in mapa.lee_mapas().values()
            for f in d["facetas"] for x in f["fondo"]] + NEUTRAS_EN


def sin_tilde(w):
    import unicodedata
    return "".join(c for c in unicodedata.normalize("NFD", w.lower()) if unicodedata.category(c) != "Mn")


def palabras(tokens):
    """Índices de token agrupados por palabra (empieza palabra el token con espacio delante)."""
    out = []
    for i, t in enumerate(tokens):
        if not out or t[:1].isspace() or not t.strip():
            out.append([i])
        else:
            out[-1].append(i)
    return out


def entropia(logits):
    p = logits.float().softmax(-1)
    return -(p * p.clamp(min=1e-12).log2()).sum(-1)


class Vivo:
    def __init__(self, nombre):
        self.m = m = motor.modelo(nombre)
        ruta = os.path.join(BASE, "cache", f"linea{VERSION}_{nombre.replace('/', '_')}.pt")
        if os.path.exists(ruta):
            d = torch.load(ruta, map_location=motor.DEVICE)
        else:
            d = self._linea()
            os.makedirs(os.path.dirname(ruta), exist_ok=True)
            torch.save(d, ruta)
        self.media, self.desv = d["media"], d["desv"]
        self.ref = {k: v.cpu() for k, v in d["ref"].items()}               # percentiles: en CPU
        self.total_pesos = sum(p.numel() for p in m.model.parameters())
        self.por_neurona = (3 if hasattr(m.model, "model") else 2) * m.W_out[0].shape[1]

    # ------------------------------------------------------------------ línea base y referencia
    def _linea(self):
        m = self.m
        frases = frases_neutras()
        s = torch.zeros(m.n_capas, m.d_mlp, device=motor.DEVICE, dtype=torch.float64)
        s2, n = torch.zeros_like(s), 0
        pasadas = []
        for t in frases:
            r = self._pasada(t)
            a = r["acts"].double()
            s += a.sum(1)
            s2 += (a * a).sum(1)
            n += a.shape[1]
            pasadas.append(r)
        media = s / n
        desv = (s2 / n - media * media).clamp(min=0).sqrt()
        suelo = desv.median(dim=1, keepdim=True).values * 0.25        # neuronas casi constantes
        self.media, self.desv = media.float(), torch.maximum(desv, suelo).float()
        ref = {k: [] for k in ("incertidumbre", "confianza", "sorpresa", "perplejidad", "rareza")}
        capas = torch.zeros(m.n_capas, device=motor.DEVICE)
        n_tok = 0
        for r in pasadas:
            z = self.z_de(r["acts"])
            fuera = z.abs() > UMBRAL_Z                                 # [capas, T, d]
            ref["rareza"] += (100 * fuera.float().mean(dim=(0, 2))).tolist()
            capas += fuera.float().mean(2).sum(1)
            n_tok += z.shape[1]
            lg = r["logits"]
            ref["incertidumbre"] += entropia(lg).tolist()
            ref["confianza"] += lg.softmax(-1).max(-1).values.tolist()
            bits = self._bits(r)
            toks = [m.tok.decode([t]) for t in r["ids"]]
            ref["sorpresa"] += [sum(bits[i] for i in w) for w in palabras(toks)]
            ref["perplejidad"].append(2 ** (sum(bits) / len(bits)))
        ref = {k: torch.tensor(sorted(v)) for k, v in ref.items()}
        ref["capas"] = (capas / n_tok).cpu()
        return {"media": self.media, "desv": self.desv, "ref": ref}

    def pct(self, que, v):
        """Percentil de v frente al texto normal (0-100)."""
        r = self.ref[que]
        return round(100 * float(torch.searchsorted(r, torch.tensor(float(v)), right=True)) / len(r), 1)

    def _bits(self, r):
        lp = r["logits"].log_softmax(-1)
        return [float(-lp[i, r["x"][0, i + 1]] / math.log(2)) for i in range(len(r["ids"]))]

    # ------------------------------------------------------------------ pasadas
    def _ganchos(self, acts, estimulos, ultima=False):
        m, gs = self.m, []
        por_capa = {}
        for n, v in (estimulos or {}).items():
            por_capa.setdefault(int(n) // m.d_mlp, []).append((int(n) % m.d_mlp, v))
        for c, mod in enumerate(m.salidas):
            def g(_m, inp, c=c):
                x = inp[0]
                if c in por_capa:
                    x = x.clone()
                    ini = 1 if x.shape[1] > 1 else 0      # el token de inicio (ancla de la atención) no se toca
                    for i, v in por_capa[c]:
                        if v == "media":
                            x[:, ini:, i] = self.media[c, i]
                        else:
                            x[:, ini:, i] = x[:, ini:, i] + float(v) * self.desv[c, i]
                acts[c] = (x[0, -1:] if ultima else x[0]).detach()
                return (x,) if c in por_capa else None
            gs.append(mod.register_forward_pre_hook(g))
        return gs

    def _pasada(self, texto, estimulos=None):
        m = self.m
        ids = m.tok(texto, add_special_tokens=False, truncation=True,
                    max_length=m.max_len - 1)["input_ids"]
        if not ids:
            raise ValueError("escribe algo")
        x = torch.tensor([[m.inicio] + ids], device=motor.DEVICE)
        acts = [None] * m.n_capas
        with motor.CERROJO:
            gs = self._ganchos(acts, estimulos)
            try:
                with torch.no_grad():
                    out = m.model(x, use_cache=False)
            finally:
                for g in gs:
                    g.remove()
        return {"ids": ids, "x": x, "acts": torch.stack(acts)[:, 1:].float(), "logits": out.logits[0].float()}

    def z_de(self, a):
        """a [capas, T, d] -> z [capas, T, d]"""
        return (a - self.media[:, None]) / self.desv[:, None]

    # ------------------------------------------------------------------ medidas
    def _medidas(self, z_ult, logits_ult):
        m = self.m
        fuera = z_ult.abs() > UMBRAL_Z
        por_capa = fuera.float().mean(1)
        p = logits_ult.float().softmax(-1)
        ent = float(entropia(logits_ult))
        conf = float(p.max())
        rar = 100 * float(fuera.float().mean())
        top = p.topk(6)
        return {
            "medidas": {"incertidumbre": {"v": round(ent, 2), "p": self.pct("incertidumbre", ent)},
                        "confianza": {"v": round(conf, 4), "p": self.pct("confianza", conf)},
                        "rareza": {"v": round(rar, 3), "p": self.pct("rareza", rar)}},
            "capas": [round(float(v) * 100, 3) for v in por_capa],
            "capas_normal": [round(float(v) * 100, 3) for v in self.ref["capas"]],
            "profundidad": int(por_capa.argmax()),
            "pesos": [int(fuera.sum()) * self.por_neurona, self.total_pesos],
            "espera": [{"t": m.tok.decode([int(i)]), "p": round(float(q), 4)} for q, i in zip(top.values, top.indices)],
        }

    def _encendidas(self, z_ult):
        zz = z_ult.reshape(-1)
        k = min(MAX_IDS, int((zz.abs() > UMBRAL_Z).sum()))
        if k == 0:
            return [], []
        _, i = zz.abs().topk(k)
        return i.tolist(), [round(float(zz[j]), 1) for j in i]

    def _caminos(self, z_ult, por_capa=30, maximo=140):
        """Pares activos ahora con conexión directa excepcional por los pesos."""
        m = self.m
        norm = torch.nn.functional.normalize
        el = []
        for c in range(m.n_capas):
            zc = z_ult[c]
            v, i = zc.abs().topk(min(por_capa, m.d_mlp))
            i = i[v > UMBRAL_Z]
            el.append((i, zc[i]))
        out = []
        for c in range(m.n_capas - 1):
            ia, za = el[c]
            if not len(ia):
                continue
            for d in (c + 1, c + 2):
                if d >= m.n_capas or not len(el[d][0]):
                    continue
                ib, zb = el[d]
                C = norm(m.W_out[c][ia] * za.sign()[:, None], dim=1) @ norm(m.W_in[d][ib], dim=1).T
                mu, sd = m.azar_pesos(c, d)
                zc = (C - mu) / sd * zb.sign()[None, :]
                ii, jj = (zc > 3).nonzero(as_tuple=True)
                for a, b in zip(ii.tolist(), jj.tolist()):
                    out.append((float(zc[a, b] * za[a].abs().clamp(max=20) / 20),
                                c * m.d_mlp + int(ia[a]), d * m.d_mlp + int(ib[b])))
        out.sort(reverse=True)
        return [{"de": a, "a": b, "f": round(f, 2)} for f, a, b in out[:maximo]]

    def analiza(self, texto, estimulos=None):
        m = self.m
        r = self._pasada(texto, estimulos)
        z = self.z_de(r["acts"])
        z_ult = z[:, -1]
        bits = self._bits(r)
        toks = [m.tok.decode([t]) for t in r["ids"]]
        ws = palabras(toks)
        sorp = sum(bits[i] for i in ws[-1])
        perp = 2 ** (sum(bits) / len(bits))
        ids, zs = self._encendidas(z_ult)
        # lo que se enciende en TODA la frase: el pico de cada neurona en cualquier palabra
        # (sin la primera, que en estos modelos tiene activaciones raras sea cual sea el texto)
        zf = z[:, 1:] if z.shape[1] > 1 else z
        pos = zf.abs().argmax(dim=1, keepdim=True)
        zpico = zf.gather(1, pos).squeeze(1)
        pids, pzs = self._encendidas(zpico)
        out = {"tokens": toks, "bits": [round(b, 2) for b in bits], "palabras": ws,
               "bits_palabra": [round(sum(bits[i] for i in w), 2) for w in ws],
               "p95_palabra": round(float(self.ref["sorpresa"][int(0.95 * (len(self.ref["sorpresa"]) - 1))]), 2),
               "encendidas": ids, "z": zs, "caminos": self._caminos(z_ult),
               "frase_ids": pids, "frase_z": pzs}
        out.update(self._medidas(z_ult, r["logits"][-1]))
        out["medidas"]["sorpresa"] = {"v": round(sorp, 2), "p": self.pct("sorpresa", sorp)}
        out["medidas"]["perplejidad"] = {"v": round(perp, 1), "p": self.pct("perplejidad", perp)}
        if estimulos:
            b = self._pasada(texto)["logits"][-1].log_softmax(-1)
            a = r["logits"][-1].log_softmax(-1)
            out["efecto"] = round(float((a.exp() * (a - b)).sum() / math.log(2)), 3)
            out["sin"] = [{"t": m.tok.decode([int(i)]), "p": round(float(p), 4)} for p, i in zip(*b.exp().topk(6))]
        return out

    def genera(self, texto, n=30, temperatura=0.7, estimulos=None):
        """Sigue escribiendo palabra a palabra; cada paso devuelve lo que se enciende."""
        m = self.m
        ids = m.tok(texto, add_special_tokens=False, truncation=True,
                    max_length=m.max_len - n - 1)["input_ids"]
        x = torch.tensor([[m.inicio] + ids], device=motor.DEVICE)
        g = torch.Generator(device=motor.DEVICE).manual_seed(0)
        pasado, vistos = None, list(ids)
        total, cuenta = 0.0, 0                 # bits de todo el texto (tuyo + generado), para la perplejidad
        for paso in range(n):
            acts = [None] * m.n_capas
            with motor.CERROJO:
                gs = self._ganchos(acts, estimulos, ultima=True)
                try:
                    with torch.no_grad():
                        out = m.model(x, past_key_values=pasado, use_cache=True)
                finally:
                    for h in gs:
                        h.remove()
            pasado = out.past_key_values
            if paso == 0:                       # el texto que escribiste: lo que le sorprendió cada palabra
                lp = out.logits[0, :-1].float().log_softmax(-1)
                total = float(-lp.gather(1, x[0, 1:, None]).sum() / math.log(2))
                cuenta = len(ids)
            logits = out.logits[0, -1].float()
            for t in set(vistos[-40:]):                                # frena los bucles
                logits[t] = logits[t] / 1.3 if logits[t] > 0 else logits[t] * 1.3
            p = (logits / max(temperatura, 1e-3)).softmax(-1)
            sig = int(torch.multinomial(p, 1, generator=g)) if temperatura > 0 else int(p.argmax())
            z_ult = self.z_de(torch.stack(acts).float())[:, -1]
            pr = float(out.logits[0, -1].float().softmax(-1)[sig])
            bits = -math.log2(max(pr, 1e-12))
            total, cuenta = total + bits, cuenta + 1
            res = {"token": m.tok.decode([sig]), "paso": paso, "bits": round(bits, 2)}
            i2, zs = self._encendidas(z_ult)
            res.update({"encendidas": i2, "z": zs, "caminos": self._caminos(z_ult)})
            res.update(self._medidas(z_ult, out.logits[0, -1]))
            perp = 2 ** (total / cuenta)
            res["medidas"]["sorpresa"] = {"v": round(bits, 2), "p": self.pct("sorpresa", bits)}
            res["medidas"]["perplejidad"] = {"v": round(perp, 1), "p": self.pct("perplejidad", perp)}
            yield res
            if sig == m.tok.eos_token_id:
                break
            vistos.append(sig)
            x = torch.tensor([[sig]], device=motor.DEVICE)

    def sigue(self, texto, estimulos=None, n=32):
        """Continúa el texto sin azar (la palabra más probable, con freno de repeticiones)."""
        m = self.m
        ids = m.tok(texto, add_special_tokens=False, truncation=True, max_length=m.max_len - n - 1)["input_ids"]
        x = torch.tensor([[m.inicio] + ids], device=motor.DEVICE)
        pasado, vistos, sale = None, list(ids), []
        acts = [None] * m.n_capas
        with motor.CERROJO:
            gs = self._ganchos(acts, estimulos, ultima=True)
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

    # ------------------------------------------------------------------ indicador de alucinación
    def _respuestas(self, texto, k=12, n=10, semilla=0):
        """
        Le pide k veces que siga (muestreo a temperatura 1) y mira:
        - consenso: en cuántas respuestas sale la misma palabra con contenido (la más repetida),
          sin contar palabras de tu frase ni palabras vacías. Es autoconsistencia (SelfCheckGPT).
        - incertidumbre: entropía media de sus 4 primeras palabras favoritas (bits).
        """
        m = self.m
        ids = m.tok(texto, add_special_tokens=False, truncation=True, max_length=m.max_len - n - 1)["input_ids"]
        if not ids:
            raise ValueError("escribe algo")
        x = torch.tensor([[m.inicio] + ids], device=motor.DEVICE)
        fin = m.tok.eos_token_id
        with motor.CERROJO, torch.no_grad():
            torch.manual_seed(semilla)
            muestras = m.model.generate(x.repeat(k, 1), attention_mask=torch.ones_like(x.repeat(k, 1)), do_sample=True,
                                        temperature=1.0, top_p=0.95, max_new_tokens=n, pad_token_id=fin)
            gr = m.model.generate(x, attention_mask=torch.ones_like(x), max_new_tokens=8, do_sample=False,
                                  output_scores=True, return_dict_in_generate=True, pad_token_id=fin)
        ent = float(torch.stack([entropia(s[0]) for s in gr.scores[:4]]).mean())
        textos = [" ".join(m.tok.decode(s, skip_special_tokens=True).split()) for s in muestras[:, x.shape[1]:]]
        propias = {sin_tilde(w) for w in re.findall(r"[\w']+", texto)}
        def contenido(t):
            return {w for w in (sin_tilde(w) for w in re.findall(r"[\w']+", t))
                    if (len(w) >= 4 or w.isdigit()) and w not in VACIAS and w not in GENERICAS and w not in propias}
        conjuntos = [contenido(t) for t in textos]
        c = Counter(w for cj in conjuntos for w in cj)
        palabra, veces = c.most_common(1)[0] if c else ("", 0)
        return {"ent": ent, "consenso": veces, "palabra": palabra, "k": k,
                "respuestas": [{"texto": t[:80], "coincide": palabra in cj} for t, cj in zip(textos, conjuntos)],
                "favorita": " ".join(m.tok.decode(gr.sequences[0, x.shape[1]:], skip_special_tokens=True).split())}

    def _ref_respuestas(self):
        ruta = os.path.join(BASE, "cache", f"respuestas{VERSION}_{self.m.nombre.replace('/', '_')}.pt")
        if os.path.exists(ruta):
            return torch.load(ruta)
        vals = []
        for f in frases_neutras()[::4]:
            w = f.split()
            vals.append(self._respuestas(" ".join(w[:max(2, len(w) // 2)]), k=6)["ent"])
        r = torch.tensor(sorted(vals))
        torch.save(r, ruta)
        return r

    def inseguridad(self, texto):
        ref = self._ref_respuestas()
        r = self._respuestas(texto)
        r["p"] = round(100 * float(torch.searchsorted(ref, torch.tensor(r["ent"]), right=True)) / len(ref), 1)
        r["ent"] = round(r["ent"], 2)
        return r

    def neurona(self, n, texto=None, estimulos=None, k=8):
        """Ficha de una neurona: sus pesos (qué palabras empuja) y, si hay texto, su valor en cada palabra,
        de dónde le llega (neuronas activas de capas anteriores, en la palabra donde más se enciende) y a
        dónde va (neuronas activas de capas posteriores). Solo el camino directo por los pesos del MLP:
        contribución = activación de la emisora · (w_out emisora · w_in receptora). La atención no entra."""
        m = self.m
        c, i = n // m.d_mlp, n % m.d_mlp
        emp = m.logits_de(m.W_out[c][i][None])[0]
        out = {"n": n, "capa": c, "idx": i, "n_capas": m.n_capas, "empuja": m.mejores_tokens(emp, 8),
               "frena": m.mejores_tokens(-emp, 6), "media": round(float(self.media[c, i]), 3), "desv": round(float(self.desv[c, i]), 3)}
        if not texto:
            return out
        r = self._pasada(texto, estimulos)
        a = r["acts"]                                   # [capas, palabras, d] sin el token de inicio
        z = self.z_de(a)
        zt = z[c, :, i]
        t = int(zt.abs().argmax())
        out.update({"tokens": [m.tok.decode([x]) for x in r["ids"]], "z_tokens": [round(float(x), 2) for x in zt],
                    "pico": t, "z": round(float(zt[t]), 2), "a": round(float(a[c, t, i]), 4)})

        def fila(f, j, s):
            return {"n": j * m.d_mlp + s, "capa": j, "idx": s, "f": round(f, 4), "z": round(float(z[j, t, s]), 1)}
        entra, por_capa = [], [0.0] * m.n_capas
        w_in = m.W_in[c][i]
        for j in range(c):
            act = (z[j, t].abs() > UMBRAL_Z).nonzero().flatten()
            if len(act):
                f = (a[j, t, act] * (m.W_out[j][act] @ w_in)).tolist()
                por_capa[j] = round(sum(f), 4)
                entra += [fila(x, j, s) for x, s in zip(f, act.tolist())]
        sale = []
        w_out, a_n = m.W_out[c][i], float(a[c, t, i])
        for j in range(c + 1, m.n_capas):
            act = (z[j, t].abs() > UMBRAL_Z).nonzero().flatten()
            if len(act):
                f = (a_n * (m.W_in[j][act] @ w_out)).tolist()
                sale += [fila(x, j, s) for x, s in zip(f, act.tolist())]
        tot_e = sum(abs(e["f"]) for e in entra) or 1
        tot_s = sum(abs(e["f"]) for e in sale) or 1
        entra.sort(key=lambda e: -abs(e["f"]))
        sale.sort(key=lambda e: -abs(e["f"]))
        for e in entra:
            e["parte"] = round(abs(e["f"]) / tot_e, 3)
        for e in sale:
            e["parte"] = round(abs(e["f"]) / tot_s, 3)
        out.update({"entra": entra[:k], "sale": sale[:k], "entra_n": len(entra), "sale_n": len(sale), "entra_capas": por_capa})
        return out


_vivos = {}


def vivo(nombre):
    with motor.CERROJO:
        if nombre not in _vivos:
            _vivos[nombre] = Vivo(nombre)
        return _vivos[nombre]
