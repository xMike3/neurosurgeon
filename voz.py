# -*- coding: utf-8 -*-
"""
Voz a texto en local con Whisper (large-v3-turbo) en tu GPU. El audio no sale del ordenador.

La página manda trozos de audio en crudo (float32, 16 kHz, mono). Se van juntando por sesión y
cada vez se transcribe todo lo que lleva la frase; al detectar un silencio, la página cierra la
frase y se empieza otra. Whisper trabaja como mucho con 30 s, así que a los 28 s se cierra sola.
"""
import threading
import time

import numpy as np
import torch

import mapa
import motor

MODELO = "openai/whisper-large-v3-turbo"
TASA = 16000
MAX_S = 28
_cerrojo = threading.Lock()
_modelo = None
_buffers = {}             # sesión -> (audio, último uso)


def _carga():
    global _modelo
    if _modelo is None:
        from transformers import WhisperForConditionalGeneration, WhisperProcessor
        ruta = motor.carpeta_local(MODELO)
        proc = WhisperProcessor.from_pretrained(ruta)
        dtype = torch.float16 if motor.DEVICE == "cuda" else torch.float32
        mod = WhisperForConditionalGeneration.from_pretrained(ruta, dtype=dtype).to(motor.DEVICE).eval()
        _modelo = (proc, mod, dtype)
    return _modelo


def transcribe(audio, idioma="es"):
    if len(audio) < TASA * 0.3:
        return ""
    with _cerrojo:
        proc, mod, dtype = _carga()
        f = proc(audio, sampling_rate=TASA, return_tensors="pt").input_features.to(motor.DEVICE, dtype)
        with torch.no_grad():
            ids = mod.generate(f, language=None if idioma == "auto" else idioma, task="transcribe")
        return proc.batch_decode(ids, skip_special_tokens=True)[0].strip()


def trozo(sesion, datos, fin=False, idioma="es"):
    """Añade audio a la frase de una sesión y devuelve lo transcrito hasta ahora."""
    ahora = time.time()
    for s in [s for s, (_, t) in _buffers.items() if ahora - t > 120]:
        _buffers.pop(s, None)
    nuevo = np.frombuffer(datos, dtype=np.float32) if datos else np.zeros(0, np.float32)
    viejo = _buffers.get(sesion, (np.zeros(0, np.float32), ahora))[0]
    audio = np.concatenate([viejo, nuevo])[-TASA * 30:]
    cierra = fin or len(audio) >= TASA * MAX_S
    texto = transcribe(audio, idioma)
    if cierra:
        _buffers.pop(sesion, None)
    else:
        _buffers[sesion] = (audio, ahora)
    return {"texto": texto, "fin": cierra, "segundos": round(len(audio) / TASA, 1)}


def lista():
    """¿Está el modelo de voz descargado?"""
    try:
        from huggingface_hub import snapshot_download
        snapshot_download(MODELO, local_files_only=True, allow_patterns=["model.safetensors"])
        return True
    except Exception:
        return False
