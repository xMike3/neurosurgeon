# Quirófano de algoritmos — Contexto del proyecto (TFM)

> Documento de traspaso para continuar el trabajo (p. ej. desde Claude Code).

## Resumen
- **Autor:** Migue. TFM en la **Universidad Carlos III de Madrid (UC3M)**.
- **Tema:** interpretabilidad de modelos de lenguaje / *representation engineering*.
- **Objetivo:** "operar" la mente de un modelo abierto — visualizar qué se activa
  por dentro con cada prompt y estudiar, en entorno controlado, cómo intervenir
  sobre direcciones de concepto.
- **Marco ético (importante):** todo corre en local; el modelo **no** se modifica
  para distribuirlo ni se sube a ningún sitio; la parte de seguridad se hace con
  el director del TFM y pasa por el comité de ética (divulgación responsable).
  El estándar del campo es *demostrar el mecanismo y medir el riesgo, no liberar
  artefactos trucados*.

## Estado actual
Dos piezas construidas:
1. **Pitch conceptual ("Cirujano de algoritmos")** — artifact 3D (Three.js), una
   metáfora para explicar la idea a público no técnico.
2. **Herramienta real ("Quirófano de algoritmos")** — app local que captura y
   visualiza activaciones **reales**. Es lo que hay en `quirofano.zip`.
   Ámbito actual: **alegría / tristeza** (sin tocar la seguridad del modelo).

## La herramienta — arquitectura (`quirofano/`)
- **`server.py`** — Flask. Carga un modelo GPT-2 (`distilgpt2` / `gpt2` /
  `gpt2-medium`) con `transformers`; registra *forward hooks* en la GELU del MLP
  de cada bloque (`model.transformer.h[i].mlp.act`), ejecuta el prompt y devuelve,
  por capa: una muestra de `SAMPLE` neuronas (`grid` = [seq × SAMPLE]) y las top-6
  neuronas por token. Detecta GPU (`cuda`/`cpu`). Puerto **5173**.
- **`index.html`** — frontend Three.js. Neuronas en columnas por capa; color =
  magnitud de activación (azul→rojo) del token seleccionado; selector de token con
  "▶ recorrer"; dropdown de modelo; panel de neuronas más activas por capa.
- **`Lanzar-Quirofano.bat`** / **`lanzar.sh`** — lanzadores (instalan lo que falte
  y abren el navegador).
- **`requirements.txt`**, **`README.md`**.

**Correr:** doble clic en `Lanzar-Quirofano.bat` → http://127.0.0.1:5173

## Método (resumen técnico)
- **Activación de neurona** = salida de la GELU del MLP (post-activación).
- **Dirección de concepto** (para la parte de investigación) = media(prompts +)
  − media(prompts −) del *residual stream*, normalizada.
- **Proyección** del prompt sobre esa dirección = cuánto "se enciende" el concepto.
- **Ablación** (parte de seguridad, en local y medida) = restar la componente de
  esa dirección del residual: `h' = h − (h·d̂) d̂`.

## Stack / recursos
- `transformer_lens` o `transformers` + hooks; `torch`. `distilgpt2` va hasta en CPU.
- **Neuronpedia** — explorar features de modelos pequeños sin instalar nada.
- **Sparse autoencoders (SAE)** — para features monosemánticas (siguiente nivel).

## Siguientes pasos (herramienta)
- Animar la señal viajando entre capas.
- Comparar dos prompts a la vez (diff de activaciones).
- Proyección sobre direcciones de concepto (alegría/tristeza con pares
  contrastivos) → medidor por capa, no solo neuronas crudas.
- Exportar figuras para la memoria.

## Estado del arte a cubrir en la memoria
- *Representation Engineering* — Zou et al., 2023.
- *Activation Addition (ActAdd)* — Turner et al., 2023.
- *Contrastive Activation Addition* — Rimsky et al., 2024.
- *Refusal is mediated by a single direction* — Arditi et al., 2024.
- Defensa: *Circuit Breakers* — Zou et al., 2024; *Tamper-Resistant Safeguards* —
  Tamirisa et al., 2024.
- Multilingüe: *Low-resource languages jailbreak GPT-4* — Yong et al., 2023.
- Benchmarks: **AdvBench**, **HarmBench**.
- *Sparse autoencoders / monosemanticity* — Anthropic, 2023–2024.

## Límites (para quien continúe, incluido Claude Code)
- **No** ablacionar/retirar salvaguardas para producir salidas dañinas, ni
  empaquetar/distribuir pesos modificados.
- La parte de seguridad: en local, **medida** (p. ej. caída de proyección o tasa
  de rechazo sobre un benchmark), con tutor y comité de ética.
- La herramienta tal cual (visualización de activaciones, alegría/tristeza) es
  interpretabilidad estándar y segura: ese es el terreno donde avanzar libremente.

---
*Ficheros del proyecto: `quirofano.zip` (herramienta), `capturar_activaciones.py`
(script de captura/proyección), artifact "Cirujano de algoritmos 3D" (pitch).*
