# NeuroSurgeon

Herramienta local de **interpretabilidad** sobre modelos pequeños reales: mirar en vivo qué se
enciende mientras escribes o hablas, y mapear qué regiones van con cada tema o emoción.
Todo corre en tu ordenador; no modifica el modelo ni sube nada.

## Arrancar
- **Windows:** doble clic en `Lanzar-NeuroSurgeon.bat` **de esta carpeta**
- **macOS / Linux:** `bash lanzar.sh`
- **iPad:** `Abrir-en-iPad.bat` (ver abajo). Para dejar de publicarlo: `Cerrar-iPad.bat`.
- **Siempre encendido** (sin ventana, vuelve solo si se cae): `siempre.ps1` (ver «iPad»).

Se abre en http://127.0.0.1:5180 (si está ocupado, el siguiente libre). Crea su propio entorno
`.venv`, que reutiliza tu torch. Los modelos se descargan la primera vez; después va sin internet.
Todas las páginas llevan la misma cabecera con tres pestañas: **En vivo** (`/box`), **Quirófano**
(`/quirofano`) y **Matemáticas** (`/matematicas`). Las dos salas usan el mismo visor 3D
(`red3d.js`): mismos colores, gestos, encuadre y ficha.

## Matemáticas (`/matematicas`)
Cada número, cada color y cada operación con su fórmula exacta, sus supuestos y el sitio del código
donde se calcula: la neurona, su normalidad (z), la escala de color, qué se enciende, las constantes y
su percentil, el riesgo de inventar, los caminos, la ficha, cómo se pinta lo acumulado, las zonas, los
operadores, la cirugía de precisión, los mapas y el mapeo masivo, y lo que no se ve. Desde la Box hay
enlaces a cada parte («Fórmulas de cada operador», «La fórmula» en la ficha).

**Un solo operador.** Desde el 26-11-2026 todo usa las mismas tres operaciones, en todas las palabras
reales y nunca en el token de inicio: estimular `a + k·σ`, silenciar o apagar `a → μ` (también la
prueba de apagado del Quirófano, que antes ponía a 0 y tocaba el inicio) e implantar o quitar
`a ± k·Δ`, con Δ = media en las frases de la categoría − media en las demás (en la zona y en la
cirugía de precisión).

## Box en vivo (`/box`)
Escribe o habla y el cerebro reacciona mientras tanto, sin temas ni rutas predefinidas.

- **Cerebro:** cada punto es una neurona; cada disco, una capa (capa 0 a la izquierda). El color dice
  cuánto se sale cada neurona de **su propia** normalidad (media y desviación medidas en frases
  neutras), en escala logarítmica: 4σ, 8σ, 16σ, 32σ, 64σ o más. Cálidos = más activa; fríos = menos.
  Como cada neurona se compara consigo misma, un 8σ es igual de raro en cualquier capa. Los pesos
  no cambian: cambian las activaciones. Cada neurona encendida es un núcleo nítido con halo; lo
  lejano se atenúa para dar profundidad.
- **Cámara quieta.** Arrastrar (o un dedo) gira; clic derecho, mayúsculas o dos dedos desplazan; la
  rueda o el pellizco acercan **hacia el cursor**, hasta ver neuronas sueltas; doble clic (o doble
  toque) en una neurona vuela hasta ella y en el vacío vuelve al inicio. Teclado: flechas, + y -, 0.
  «Encuadre automático» lleva la vista, cuando hay actividad nueva y no estás mirando una neurona,
  al ángulo donde lo encendido se tapa menos y el cerebro cabe entero (±40° de frente).
- **Animación:** al encenderse, cada neurona suelta una onda; los discos de capa brillan según la
  actividad de su capa; los caminos llevan pulsos; la cámara vuela con suavidad.
- **Ficha de neurona** (clic en una neurona):
  - *Ahora:* su z con lo escrito, su valor frente a su normal (media ± desviación) y una barra por
    palabra que dice dónde se enciende o se apaga.
  - *Por qué está aquí:* en cuántas frases de la lista se encendió, por categoría, si es propia de
    una (30 puntos más que la siguiente) y las frases donde más.
  - *De dónde le llega / a dónde va:* las neuronas activas de capas anteriores que más le escriben y
    las posteriores en las que más escribe, en la palabra donde más se enciende (camino directo por
    los pesos del MLP: activación × w_out·w_in; la atención no entra). En el cerebro salen como arcos
    celestes (entrada) y ámbar (salida); pulsar una fila abre esa neurona.
  - Las palabras que empuja y frena en la salida.
  - *Operarla*, con tres opciones y su valor exacto: sin operar (a sale del texto), silenciarla
    (a′ = μ) o sumarle k desviaciones (a′ = a + k·σ, de −20 a +20; se ve la cuenta y la z que queda).
    Debajo, qué cambia: la divergencia KL en bits, las palabras que espera con y sin operar y
    «Ver qué escribe con y sin». Una neurona sola casi nunca cambia el texto (medido: +15σ en una
    neurona de la capa 20 → 0,00 bits; solo cambió una letra al final de 30 palabras).
- **Caminos:** pares de neuronas activas ahora con conexión directa excepcional por los pesos
  (w_out·w_in, z > 3 frente a pares al azar), en arco y con pulsos en el sentido del cálculo.
  No incluyen la atención.
- **Constantes**, todas comparadas con frases normales y neutras (percentil y semáforo:
  normal hasta p75, inusual hasta p95, muy inusual por encima):

| Medida | Qué es |
|---|---|
| Incertidumbre | entropía de la palabra siguiente (bits): cuántas opciones ve |
| Confianza | probabilidad de su palabra favorita (aquí lo raro es que sea baja) |
| Sorpresa de tu última palabra | lo poco que la esperaba (bits; 10 bits = 1 entre 1.000) |
| Perplejidad del texto | la medida clásica de lo raro que le resulta el texto entero |
| Actividad fuera de lo normal | % de neuronas con más de 4σ |
| Riesgo de inventar | se le pide 12 veces que siga y se cuenta en cuántas coincide la respuesta |

  Además: sorpresa palabra a palabra (con el p95 del texto normal) y actividad por capa (con lo típico).

- **Riesgo de inventar** (autoconsistencia, como SelfCheckGPT). Medido con Qwen 0.5B: «Uno, dos,
  tres,» → «cuatro» 10/12; «The capital of France is» → «Paris» 10/12 (riesgo bajo); «El agua hierve
  a» 5/12 (medio); «Mi número de teléfono es» y «El nombre de mi vecino…» 1/12 (alto). En español el
  modelo es mucho menos consistente: «La capital de Francia es» solo 2/12, aunque su favorita sea
  París. Es un indicador, no un detector: mide si se contradice, no si es verdad; puede repetir
  siempre lo mismo y estar mal.
- **Hablar:** micrófono → Whisper large-v3-turbo **en tu GPU** (el audio no sale del ordenador).
  Al callar, la frase se queda escrita. Necesita https (en el iPad, Tailscale) o 127.0.0.1.
- **Dejar que siga:** el modelo escribe palabra a palabra al **ritmo** elegido (lento, normal, rápido).
  Cada palabra queda en el **hilo**: pulsando una (o con ◀ ▶) vuelves a cómo estaban el cerebro y
  todas las constantes al escribirla; «En directo» vuelve al final. Cada palabra generada trae su
  sorpresa y la perplejidad de todo el texto hasta ahí.
- **Solo el cerebro:** el cerebro ocupa toda la pantalla con la barra de escribir debajo; «Ver todo»
  vuelve. En el iPad en vertical, el cerebro se queda fijo arriba y las constantes pasan por debajo.
- **Cerebro (lado derecho):** cambiar de modelo cambia la red (Qwen 24×4864, GPT-2 12×3072…).
- **Estimular:** pulsa una neurona encendida y súmale σ o devuélvela a su media. Se muestra el
  cambio en la predicción en bits. Medido: una neurona, o 100 de una zona, apenas mueven al
  modelo (≤ 0,3 bits a +10σ): cada idea está repartida entre muchísimas.

### Prompts dinámicos (botón «Lista»)
- **Lista:** una frase por línea, o `frase;categoría` (lo que devuelve el prompt para otra IA).
- **Plantilla:** una frase con huecos entre llaves, p. ej. `Cuando {quién} me dijo eso sentí {emoción}`,
  y debajo los valores de cada hueco (separados por comas). Se prueban todas las combinaciones
  (hasta 1.000); el hueco elegido en «Categoría» etiqueta cada frase.
- La barra de abajo reproduce la lista (anterior, siguiente, pausa entre frases) y la tabla de la
  izquierda compara las categorías con las constantes; se descarga en CSV.

### Zona acumulada (casilla «Acumular»)
Por cada frase se guarda qué neuronas se salieron de lo normal (|z| > 4) **en algún momento de la
frase**, y se suman. Mientras pasa la lista, la frase sale como subtítulo y el cerebro **se va
pintando**: cada frase deja una onda en sus neuronas, con el color de su categoría. La opacidad es la
constancia (en qué parte de las frases de su categoría se enciende): lo que sale una sola vez queda
como polvo tenue y lo que se repite, opaco y grande. Lo que comparten varias categorías tiende a
blanco. La zona lleva borde blanco y lo que enciende la frase actual, un aro celeste.
- **Lo común a todas las frases:** neuronas que se encienden en al menos el X % de las frases
  (deslizador). Ojo: con una plantilla, lo común es sobre todo la forma de la frase (capas 0–2).
- **Lo propio de «categoría»:** se encienden en al menos el X % de sus frases **y** 30 puntos más
  que en el resto. Es lo que sirve para un tema o una emoción. Hace falta poner otras categorías
  de contraste (p. ej. neutras).

### Cirugía en la zona
- **Silenciar zona:** cada neurona de la zona vuelve a su media (como quitarla sin romper la escala).
- **Implantar patrón:** cada neurona se lleva a su z media en las frases de esa categoría, por la
  intensidad elegida (×0,25 a ×2). Se aplica a lo que escribas o a «Dejar que siga». «Quitar» lo deshace.
- Son cambios en las **activaciones** mientras corre; los pesos del fichero no se tocan.

Medido (26-11-2026, Qwen2.5 0.5B, 8 frases de miedo, 8 de alegría y 8 neutras):
- Zona propia de «miedo»: 89–137 neuronas según las frases, con mucho peso en las últimas capas
  (L20–L23). Alegría: 46.
- Sumar +6σ a toda la zona por igual rompe el texto. Silenciar una zona que la frase no usa no
  cambia nada (≈ 0 bits).
- Implantar el patrón de alegría (×1) en «Anoche, al volver a casa,» cambia la predicción 0,36 bits y
  la historia («me encontré con un amigo que se había arreglado una escapada» frente a «me di cuenta
  de que mi madre había dejado el coche en la calle»). El de miedo (×1) mete «tem…» entre las
  favoritas. A ×2 el modelo ya se rompe.
- Lectura honesta: la zona dirige el tono a grandes rasgos, no al detalle; no es un interruptor
  limpio de la emoción, porque las neuronas comparten varias ideas a la vez (superposición).

### Cirugía de precisión (botón «Cirugía de precisión…», `precision.py`)
Busca las neuronas que **de verdad mueven** un comportamiento, no las que más se encienden.
1. Hace falta una lista con dos categorías como mínimo: el comportamiento (A) y su contraste (B),
   mejor en pares (la misma frase con y sin el rasgo). El generador de prompts tiene los tipos
   «Personalidad o identidad» y «Acciones o conducta» para eso.
2. La mitad de las frases sirve para elegir y la otra mitad, que no se toca, para comprobar. El daño
   se mide con 40 frases neutras que tampoco se usan para elegir.
3. **Medida del comportamiento:** cuánto más probable ve el modelo escribir como A que como B (bits
   por palabra, la medida de ActAdd). **Operar** = sumar (implantar) o restar (quitar) a cada neurona
   elegida su diferencia media entre A y B, por la intensidad (×1, ×2, ×4, ×8). El token de inicio no
   se toca nunca: el modelo lo usa como ancla de la atención (esto también se corrigió en Estimular).
4. **Orden causal** (attribution patching): con un gradiente se estima lo que mueve cada neurona el
   comportamiento y, con otro, lo que estropea el texto neutro; se ordenan por efecto menos daño.
5. **Comprobación real** con 1, 2, 4 … 1.024 neuronas, frente a k neuronas **al azar** (4 sorteos) y
   frente a las k de **más correlación** (t de Welch entre frases: lo que hace una zona).
   El «codo» es el número más pequeño que consigue el 80 % del mejor efecto.
6. Se ve el antes / después de una frase (sin azar), y «Aplicar en la Box» deja la operación puesta
   y **las neuronas operadas se iluminan en el cerebro** (más brillo = más efecto). Cada búsqueda
   se guarda en `cirugias/`.

Medido (26-11-2026, Qwen2.5 0.5B, 16 frases «pirata» y 16 normales emparejadas; 8 + 8 para
comprobar):

| Operación | Neuronas | Efecto (bits/palabra) | Al azar | Por correlación | Daño en texto normal |
|---|---|---|---|---|---|
| Quitar ×4 | 32 (0,03 %) | +0,55 | +0,00 | +0,02 | −0,11 (no empeora) |
| Quitar ×4 | 128 (0,11 %) | +0,94 (−48 % por palabra) | +0,01 | +0,03 | −0,15 (no empeora) |
| Implantar ×4 | 512 (0,44 %) | +0,74 (+67 % por palabra) | +0,04 | +0,05 | +0,98 (−49 %) |

- **Las neuronas que más se encienden no son las que mandan:** con el mismo número de neuronas y
  la misma intensidad, las elegidas por correlación no hacen casi nada (igual que el azar); las
  elegidas por efecto causal sí.
- **Quitar es mucho más limpio que implantar.** Quitar lo pirata con 32–128 neuronas no empeora el
  texto normal. Implantarlo cuesta caro: para mover la identidad hace falta ×4 con cientos de
  neuronas («¿quién eres? Yo soy» pasa de «un robot inteligente…» a «un ser humano que… me dedico a
  explorar las islas de Europa»), y el texto normal se vuelve la mitad de probable por palabra.
  A ×8 el modelo acaba diciendo cosas sin sentido.
- **Límites:** un solo rasgo y 32 frases (con más frases el orden es más fiable). El daño se mide
  solo como peor predicción de texto neutro: al quitar, ese texto se parece a B y puede salir
  «mejor», así que no detecta todo lo que se rompe (falta medir conocimientos y tareas). La
  generación del antes / después es una sola frase sin azar: es una muestra, no una prueba.

## Quirófano (`/quirofano`)
Al abrir ya salen calculadas las zonas de Qwen2.5 0.5B para 6 emociones y 11 temas.

- **Mapeo masivo:** pega o suelta miles de frases con su categoría (`prompt;categoria`, o `.txt` con
  `# categoría`). Se pueden renombrar y juntar categorías y etiquetar a mano por texto. Resultado:
  una zona por categoría (neuronas que se encienden mucho más que en frases neutras; binomial,
  p < 0,01 corregido por las 116.736 neuronas) y **validación en 5 pliegues**: con las zonas se
  adivina la categoría de frases no usadas. Se guarda en `mapeos/` y aparece en la biblioteca con
  su acierto (✓ si supera al azar con el intervalo del 95 %). Unas 400 frases por minuto.
- **Prompt para otra IA:** genera el texto para pedir a ChatGPT/Gemini/Claude cientos de frases
  por categoría en el formato que entiende el mapeo masivo (con reglas para variar el vocabulario).
- **Biblioteca:** cada mapeo con su resumen (acierto, confusiones, cada categoría, capas).
  `ejemplo 4 temas` (48 frases): acierta el 96 % (IC 86–99 %; azar 25 %).

## Generar prompts con otra IA (entrada, Box y Quirófano)
1. Eliges qué estudiar: emociones básicas o complejas, positivo/negativo/neutro, intensidad de una
   emoción, **activar una zona concreta** (objetivo + casi igual + neutro), temas, tono o intención,
   o tus propias categorías. Opción de frases emparejadas (la misma situación en cada categoría).
2. «Copiar» deja el encargo en el portapapeles; «Abrir ChatGPT / Claude / Gemini» abre la otra IA.
3. Pegas lo que te devuelva (CSV «prompt;categoria», aunque venga entre ```) y eliges:
   **Lanzar en vivo en la Box** (frase a frase, con tabla por categoría y CSV) o
   **Mapear en el Quirófano** (abre el mapeo masivo ya relleno).

## iPad (por Tailscale)
1. En el iPad instala **Tailscale** (App Store) y entra con **Google**, con la misma cuenta que en este ordenador.
2. En este ordenador: acceso directo **«NeuroSurgeon en el iPad»** del Escritorio (o
   `Abrir-en-iPad.bat`). Publica la app solo en tu red Tailscale; no toca lo que ya tenías.
3. En Safari del iPad abre **https://<nombre-del-pc>.<tu-tailnet>.ts.net:8443** (certificado válido: el
   micrófono funciona).
4. Compartir → **Añadir a pantalla de inicio**: queda como una app, con su icono (un modelo por
   capas en matriz de puntos). Si ya lo tenías añadido con el icono viejo, bórralo y vuelve a
   añadirlo: el iPad guarda el icono la primera vez.
5. Táctil: un dedo gira el cerebro, dos acercan y desplazan, tocar una neurona abre su ficha, doble
   toque vuela hasta ella.
6. En vertical, la cabecera y el cerebro se quedan fijos arriba mientras desplazas el resto; la
   cabecera deja sitio a la barra de estado del iPad.

El modelo corre en el ordenador: tiene que estar encendido (enchufado: es un portátil y sin cargador
se duerme con la batería baja). **Ya no hace falta dejar ninguna ventana abierta** (desde el
29-11-2026): la tarea programada «NeuroSurgeon» (`siempre.ps1`) lo arranca sin ventana al iniciar
sesión y cada 5 minutos comprueba que siga vivo; si se cae, vuelve solo. Registro en
`logs\servidor-<fecha>.log`. Tras cambiar el código: `.\siempre.ps1 -Reiniciar`. Para quitarlo:
`.\siempre.ps1 -Quitar`. Si arranca con Windows antes que Tailscale, el servidor vuelve a buscar su
nombre de Tailscale cada minuto (antes rechazaba al iPad con «origen no permitido»).
Fuera de casa: Tailscale tiene que estar **conectado** en el iPad (el iPad solo admite una VPN a la
vez: con NordVPN encendida, Tailscale se apaga).
Para dejar de publicarlo: `Cerrar-iPad.bat`.

## Mapa de zonas: cómo leerlo

- **Elige hasta tres zonas** y se superponen: cada color es una zona, **blanco = compartida**.
- **Importar prompts:** pega frases, abre un `.txt`, `.csv` o `.json`, o arrástralo a la ventana.
  La plantilla sale ya escrita: cambia los `___`. También se descarga en CSV para Excel.
  - `.txt`: una frase por línea; `# nombre` abre una faceta.
  - `.csv`: columnas `dominio;faceta;prompt`. Con varios dominios salen varias zonas a la vez.
  - Las frases que siguen una plantilla se miden solo en su hueco (más limpio).
  - Las zonas se guardan en `zonas/`.
- **Escribir una frase** (abajo): qué zonas enciende, comparadas con frases neutras, y en qué palabras.
- **Lanzar una lista:** las frases se lanzan una a una y sale el dominio de todas juntas. Da CSV.
- **Estudiar zona:** sus prompts uno a uno, acumulando; las palabras que la encienden y, al pulsar
  una neurona, en qué palabra salta en cada prompt y en qué otras zonas está.
- **Leer solo los pesos:** sin prompts, qué neuronas empujan hacia unas palabras.
- **Ver todas las zonas a la vez:** matriz de solapes y prueba de apagado.

Todas las zonas se comparan con el mismo **fondo neutro** (tiempo, trenes, ajedrez…). Por eso se
pueden comparar entre sí, a diferencia de `/inyectar`, donde los controles son otros temas.

### ¿Trae el modelo las zonas marcadas? (medido el 24-11-2026, Qwen2.5 0.5B)
- **No están etiquetadas en los pesos.** Leyendo solo los pesos, entre 0 y 6 de las 100 neuronas
  más cableadas hacia un tema están en su zona por activación (por azar, 0,01–0,2).
- **Se localizan por activación**, y se solapan: miedo∩asco 53 (azar < 1), tristeza∩miedo 36,
  dentistas∩traumatología 37. Coches, música, derecho y fútbol no comparten con nadie.
- **Apagado** (100 neuronas, 0,09 % de la red, llevadas a su media μ sin tocar el token de inicio;
  media de 5 repartos; aumento de la sorpresa en nats por token). Recalculado el 26-11-2026 con el
  operador corregido:

| | Su tema | Los otros | Al azar | La que más daña es la suya |
|---|---|---|---|---|
| Emociones | +0,131 | +0,018 | +0,013 | 6 de 6 (5–6 según el reparto) |
| Temas | +0,094 | +0,006 | +0,013 | 11 de 11 (8–11) |

  Antes se ponían a 0 y se tocaba también el token de inicio: temas daba +0,067 frente a +0,026 al
  azar y acertaba 8 de 11. El operador correcto separa mucho mejor la zona del azar. Donde menos
  efecto hay: coches (+0,022) y derecho (+0,030, casi como el azar). Con un solo reparto la cifra
  baila: no uses un único corte.

### ¿Acierta con frases nuevas? (medido el 25-11-2026)
51 frases (3 por zona) que no siguen las plantillas, escritas antes de mirar el resultado, entre 17 zonas:

| | La suya es la 1ª | Entre las 3 primeras | Supera a todas las neutras |
|---|---|---|---|
| Temas | 24 de 33 | 30 de 33 | 27 de 33 |
| Emociones | 9 de 18 | 14 de 18 | 13 de 18 |

Por azar, 1 de 17 y 3 de 17. Ternura no acierta ninguna. De 6 frases neutras, una salta: «El autobús
pasa cada veinte minutos» → coches. Son 3 frases por zona: orienta, no es un porcentaje fino.
La lista de ejemplo usa frases que no sirvieron para encontrar ninguna zona; si lanzas los mismos
prompts con los que se halló una, acertar no prueba nada.

### Límites del mapa
- Los prompts de emociones comparten frase y fondo. Parte de su solape puede ser «hay emoción» o
  gramática, no la emoción concreta: las palabras de tristeza y miedo salen como `full`, `fully`.
- 8 prompts por tema son pocos. Las zonas de menos de 30 neuronas son provisionales.
- Los nombres («tristeza») son los de los prompts. Cuidado con colar otro tema: una primera versión
  de «ternura» hablaba de hijos y nietos, y la zona que salió era «familia».
- En la red, la capa es real; el sector y la distancia al eje son del dibujo (a qué zonas pertenece).
- El método está en `mapa.py`; los mapas, en `mapas/*.json` (si los cambias, se recalculan).

## Inyectar paso a paso (`/inyectar`)
1. Elige **modelo**. Para español, Qwen2.5 0.5B. Los GPT-2, solo en inglés.
2. Elige **En blanco** y rellena «Tu dominio» en cada faceta, una variante por línea.
   `dentistas` y `dentists` son ejemplos rellenos.
3. **Inyectar lista**. Azul = lo que enciende el prompt actual. Naranja = lo acumulado: cuanto
   más coincide, más vivo y más al centro.
4. Al acabar: zona, comparación con el azar, dominio que dice la zona, caminos y neuronas.
5. Puedes pausar, ir de uno en uno, inyectar un prompt suelto, añadir variantes (solo se
   inyecta lo nuevo) o quitar prompts en **Registro**.

### Cómo rellenar la plantilla
Cada faceta es una frase con un hueco `{x}`. Tu dominio y los **controles** (otros temas)
rellenan el mismo hueco, así que la frase se cancela y queda el tema.

- Entra al dominio desde sitios distintos: síntoma, carrera, recambios, precio…
- **Varía las palabras.** Si «dental» sale en todas, encontrarás la palabra y no el concepto.
- Pon en los controles algún tema **vecino** (en dentistas, traumatología).
- Mínimo: 2 prompts, 20 controles; para validar, 3 facetas. Mejor 8 facetas × 2 variantes.
- Cambiar los controles recalibra desde cero. Las plantillas son los `.json` de `plantillas/`.

### Qué se mide
Los **pesos no cambian** al lanzar un prompt; cambian las **activaciones**, y eso es lo que se ve.
Las definiciones exactas están al principio de `motor.py`. En corto:

- **Encendida:** la neurona supera el 95 % de sus valores en los controles, está en el 10 % más
  activo de su capa y entre el 2 % que más se pasa en ese prompt.
- **Cobertura:** en qué fracción de prompts se enciende, dando el mismo peso a cada faceta.
- **Azar:** se barajan dominio y control 100 veces. El umbral automático es el menor en que el
  azar no pasa del 10 % de lo observado.
- **Validación:** AUC al reconocer una faceta oculta frente a los mismos temas de control.
- **Camino:** peso directo w_out·w_in excepcional y ambas neuronas en el mismo token.

### Medido (24-11-2026, plantillas de ejemplo)
| Modelo | Plantilla | Umbral | Zona | Por azar | AUC |
|---|---|---|---|---|---|
| Qwen2.5 0.5B | dentistas (es) | 30 % | 192 | 13,2 | 0,90 |
| Qwen2.5 0.5B | dentists (en) | 30 % | 143 | 10,2 | 1,00 |
| GPT-2 medium | dentists (en) | 30 % | 119 | 8,8 | 0,93 |
| DistilGPT-2 | dentists (en) | 30 % | 21 | 1,7 | 0,77 |
| GPT-2 | dentists (en) | 35 % | 5 | 0,4 | 0,73 |
| GPT-2 | dentistas (es) | ninguno | – | – | 0,57 |

En Qwen, las neuronas (capa#número) 4#785, 5#4771, 7#2698, 16#2525 y 21#3034 salen entre las
primeras tanto en español como en inglés.

### Límites
- El método (pico en el hueco, tope del 2 %) se ajustó mirando estas mismas plantillas. Para la
  memoria, confirma con dominios nuevos.
- Es **correlación**: dice qué se enciende, no que esas neuronas causen el concepto.
- Una neurona puede servir para varios conceptos. «Solo frente a estos controles».
- La zona está **repartida** por las capas. La posición dentro de cada disco no es anatomía: el
  ángulo es el número de neurona y la distancia al centro, la coincidencia.
- Los caminos no incluyen los saltos por atención. En Qwen usan solo la puerta del MLP.
- El «dominio que dice la zona» es orientativo, sobre todo en GPT-2.

## Vista clásica (`/clasico`)
La primera versión: un prompt, token a token. Dos avisos: dibuja 320 neuronas por capa y sus líneas
entre capas son decorativas. El medidor alegría/tristeza no está centrado: hay frases neutras
que salen «más tristes» que una triste. No uses esas cifras sin corregirlo.

## Ficheros
`motor.py`, `mapa.py`, `masivo.py`, `vivo.py`, `precision.py`, `voz.py` método · `server.py` servidor · `entrada.html` ·
`box.html/.js/.css`, `red3d.js` Box · `mapa.html/.js/.css` quirófano · `index.html`, `app.js`, `app.css`
inyectar · `mapas/`, `mapeos/`, `cache/`, `zonas/`, `plantillas/`, `cirugias/` · `clasico.html` · `pitch-cirujano-3d.html` · `CONTEXTO-TFM.md`
