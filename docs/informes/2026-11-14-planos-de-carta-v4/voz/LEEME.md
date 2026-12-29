# La voz y la música de la película

La película del informe (`js/e2_film.js`) suena con un mp3 de voz por toma, `apoyo/voz/<toma>.mp3`,
y con una pista de música continua, `apoyo/musica/fondo.mp3`. Los dos se arman aquí: la voz, a
partir de una grabación por frase; la música, a partir de una pieza y de los tiempos de la voz.

| Qué | Dónde | Viaja con la página |
|---|---|---|
| Un mp3 por toma, ya mezclado (31) | `apoyo/voz/<toma>.mp3` | Sí |
| El guion que se graba (118 frases) | `apoyo/voz/guion.json`, generado desde `VOZ` con `node apoyo/cine/guion.mjs` | No hace falta |
| Una grabación por frase (118) | `voz/lineas/<id>.mp3` | No |
| El mezclador | `voz/mezcla_tomas.py` | No |
| Los tiempos medidos de la mezcla | `voz/tiempos.json` (`RITMO`, `VOZ_AUDIO` y `VOZ_TIEMPOS`) | No: son las tablas de `js/e2_film.js` |
| El cortador de bloques | `voz/corta_lotes.py` | No |
| La música de fondo, ya con su volumen | `apoyo/musica/fondo.mp3` | Sí |
| La pieza de música original | `voz/musica/whats-the-angle.mp3` | No |
| El mezclador de la música | `voz/mezcla_musica.py` | No |
| La comprobación de los dos mezcladores | `voz/comprueba_mezcladores.py` | No |
| La medición de susurros de la narradora | `voz/mide_susurros.py` | No |
| Cuándo empieza y cuánto dura cada toma | `voz/linea_de_tiempo.json`, lo escribe `apoyo/cine/guion.mjs` | No |

## Reparto

Voces de la biblioteca de ElevenLabs, elegidas por Calvin el 21 de noviembre de 2026.

| Quién | Voz | `voice_id` | Frases |
|---|---|---|---|
| Narradora | Jade, en tono «cómplice» | `lP1VZ61RLnDtOoz41b3D` | 45 |
| Mesero (Javier) | Martín Álvarez | `Wl3O9lmFSMgGFTTwuS6f` | 20 |
| Ana | Marlene | `JYyJjNPfmNJdaby8LdZs` | 22 |
| Sofía | Andromeda Thunders | `Gyqu9jCJup6lkiLgiu0l` | 6 |
| Diego | Lalo | `MWqKtvxRYrsfKFZfU1He` | 11 |
| Carlos | Silverio | `lLu7VwiNjffLb7HZ3LFW` | 14 |

Modelo `eleven_v4`, que entiende las marcas entre corchetes del guion (`[whispers]`, `[laughs]`,
`[pause]`…). Se pide una sola toma por frase (`generations_count: 1`); si no pasa la medición de abajo,
se pide otra.

La voz de referencia que dio Calvin (una locutora real) **no se subió a ElevenLabs ni se clonó**:
sólo sirvió para elegir entre voces de la biblioteca.

## Licencia de las voces

Todo se grabó con el **plan gratuito** de ElevenLabs, y **ese plan no permite uso comercial**. Sus
términos (https://elevenlabs.io/terms-of-use, versión para fuera del Espacio Económico Europeo, «Last
Updated: 09 October 2026», leídos el 25 de diciembre de 2026) lo dicen en la sección 1(c), «Use
Restrictions»: quien usa el servicio sin pagar, «you may only use the Services for non-commercial
purposes», y ha de hacerlo con un correo personal. El uso comercial es de quien paga. No se leyeron los
términos por servicio ni la política de uso que esa página enlaza.

El repositorio es público y GitHub Pages publica `master`, así que estas voces quedan a la vista de
cualquiera. **Calvin lo decidió así el 22 de noviembre de 2026**, sabiendo lo anterior: la película se
integra con sus voces y las grabaciones se quedan en las ramas de trabajo. **Antes de cualquier uso
comercial se vuelven a grabar con un plan de pago**; los términos no dicen que pasar a un plan de pago
cubra lo ya generado.

Créditos, leídos de la cuenta: el 25 de diciembre de 2026 había 0 gastados de 10,000 antes de grabar y
1,450 después (21 frases y las repeticiones de `ticket-02`, `b3-01` y `abierta-11`); el 29 de diciembre,
1,596 (quedan 8,404), con `escanea-01` y `ofrece-01` grabadas de nuevo, una toma cada una. La cuenta
renueva el 22 de enero de 2027. El guion entero son 4,825 caracteres con marcas (lo cuenta
`apoyo/cine/guion.mjs`), a un crédito por carácter.

## Susurros

Calvin no quiere susurros salvo en el arranque (la toma `mesa` y el «Bueno… casi» de `cumple`). Las
marcas `[softly]` y `[sighs]` hacen susurrar a la voz de la narradora, igual que `[whispers]`.

Cómo se mide: un susurro es sonido sin tono, porque no vibran las cuerdas vocales.
`voz/mide_susurros.py` marca, cada 10 ms, si hay sonido y si hay tono (`librosa.pyin`), y busca en cada
frase de la narradora la racha más larga de cuadros con sonido y sin tono; desde 0.40 s la cuenta como
susurro y sale con código 1.

```bash
uv run --no-project --python 3.12 --with librosa --with numpy python mide_susurros.py
```

El texto de cada grabación lo comprueba un transcriptor (`faster-whisper`, modelo `small`). Se corre con
`--with faster-whisper --with 'av>=12,<15' --no-build-package av`: con la `av` más nueva se detiene.

Medido el 25 de diciembre de 2026 sobre las 45 frases de la narradora: fuera de `mesa-01` y `cumple-01`,
que van exentas por decisión de Calvin, ninguna llega al umbral. Las rachas sin tono más largas son
0.39 s en `b3-01` («…y mucha fe», que además termina con aire: **es la primera que conviene oír**),
0.37 s en `pagada-04` (el final de «restaurante»), 0.36 s en `avisa-01` y 0.30 s en `sucia-02`; las demás
miden 0.29 s o menos. La regla que se vigila es la del guion, y el oído es de Calvin. `pagada-04`
todavía lleva la marca `[softly]`: si se vuelve a grabar, va sin ella.

Dos grabaciones llevan un retoque de `ffmpeg` sobre el archivo que entregó ElevenLabs: `b3-01` se apaga
desde el segundo 3.76 (`afade`, quita una exhalación final) y `abierta-11` tiene en silencio de 2.10 a
2.50 s (`volume=0`, una respiración en la pausa). Las vocales cortas y con aire cuentan como «sin tono»
aunque se vean armónicos en el espectrograma: antes de repetir una frase, mira dónde cae la racha.

## Volver a mezclar

Necesita `ffmpeg` y `ffprobe`. Desde esta carpeta:

```bash
python3 mezcla_tomas.py
```

Lee `apoyo/voz/guion.json` y `voz/lineas/`, escribe los 31 `apoyo/voz/<toma>.mp3` y `voz/tiempos.json`.
Después se copian `VOZ_AUDIO` y `VOZ_TIEMPOS` de `tiempos.json` a `js/e2_film.js` y se regenera la
página. Las reglas de entrada de cada frase (pegada, encimada, la narradora nunca encima de un
personaje) están en la cabecera del mezclador. La misma entrada da los mismos archivos. Si el guion
pide algo que no se puede mezclar (`con` en la primera frase de una toma o junto a la narradora, un
`encima` mayor que la frase anterior, un valor negativo), no escribe nada y sale con código 1.

**El ritmo.** La película puede correr más rápido que como se escribió: `RITMO` en `js/e2_film.js`,
que `apoyo/cine/guion.mjs` copia a `voz/linea_de_tiempo.json` (`ritmo`; 1 si no está). Los segundos de
`VOZ`, de `tiempos.json` y de la línea de tiempo son «de guion»; cada mp3 de toma se acelera al final
por ese ritmo sin cambiar el tono (`atempo` de ffmpeg) y dura sus segundos de guion entre el ritmo. La
música no se acelera: `mezcla_musica.py` pasa los tiempos a segundos de reloj y la pista dura lo que
la película en el reloj.

## Comprobar los mezcladores

```bash
python3 comprueba_mezcladores.py
```

Corre los dos mezcladores sobre copias, sin tocar el repositorio. Del de la voz: que rechace con
código 1 y sin escribir nada un guion imposible (los casos de arriba, más un guion vacío, un `inicio`
negativo, un nombre de toma que sale de su carpeta y un ritmo que no es un número o cae fuera de 0.8 a
1.5), que la narradora espere al último que sigue hablando y que el guion del repositorio vuelva a dar
`voz/tiempos.json`. Del de la música: que se detenga con un ritmo distinto o que no sirve, sin frases,
con una frase fuera de su toma o con `prepara` antes que `ofrece`; que repita una pieza corta hasta el
final de la película; y que en el tramo de en medio sólo vuelva a empezar si quedan 12 s o más. Tarda
cerca de dos minutos. Hay que correrlo cada vez que se toque un mezclador.

## La música

«What's The Angle?», de Shane Ivers: jazz «de detective», con trompeta con sordina, contrabajo
caminando y batería, según su autor. **La eligió Calvin de oído el 23 de noviembre de 2026**, entre
seis candidatas de jazz y swing (todas CC BY 4.0) que se le presentaron ese día en la página «Música
de Carta», después de pedir el 22 «algo tipo Monsters, Inc., tipo jazz, algo más animado» en lugar de
«Bossa Antigua» (Kevin MacLeod), que oyó como música de elevador. La versión 20 salió unas horas con
«Swing Has Swung», del mismo autor, que era la apuesta de la sesión maestra.

Licencia Creative Commons Atribución 4.0: se puede usar en público dando crédito y diciendo si se
adaptó. La ficha con la licencia es
https://freemusicarchive.org/music/shane-ivers/single/whats-the-angle/ (leída el 23 de noviembre de
2026); el mp3 es el que esa ficha sirve a su reproductor (320 kb/s, sha256 `6a86cf4c…f93737e2df`). El
crédito que pide el autor:

```
Music: What's The Angle? by Shane Ivers – https://silvermansound.com
Licensed under Creative Commons Attribution 4.0: https://creativecommons.org/licenses/by/4.0/
```

La primera línea es la que pide el autor; la segunda la añadimos para que la licencia quede escrita
aquí con su dirección, sin depender de la ficha.

La película lo muestra en la tarjeta final con la licencia y la palabra «adaptada», porque aquí se
recorta, se repite y se le cambia el volumen. Un aviso de la ficha: en YouTube puede saltar un reclamo
automático, que el autor libera en su sitio.

```bash
python3 mezcla_musica.py
```

Lee `voz/linea_de_tiempo.json`, `voz/tiempos.json` y las voces de `apoyo/voz`, y escribe
`apoyo/musica/fondo.mp3`, que dura lo que la película en el reloj. La música va 13 unidades de
sonoridad por debajo de la voz mientras alguien habla y 9 cuando nadie habla; sube sólo si el silencio
dura más de 1.5 s. Se apaga en la toma `pivote`, vuelve a empezar en `ofrece` y otra vez en `prepara`.
La pieza dura 2:40 y el tramo de en medio de la película es más largo: cuando deja de sonar (el
silencio del final del archivo no cuenta) vuelve a empezar, salvo que falten menos de 12 s para el
tramo siguiente; el primer tramo y el último se llenan siempre. Todo eso son constantes al principio del
guion, y la pieza es `PIEZA`. Hay que volver a correrlo cada vez que cambie un tiempo de la voz, la
duración de una toma o el ritmo. Si un tiempo de voz cae fuera de su toma, o `tiempos.json` se mezcló
a otro ritmo, se detiene con un error en vez de hornear una pista mala.

## Cambiar o añadir una frase

1. Cambia la frase en `VOZ` (`js/e2_film.js`) y corre `node apoyo/cine/guion.mjs`. El `id` es la toma y
   el número de orden (`abierta-07`): **al meter una frase en medio se recorren los números** de las que
   siguen, y sus archivos de `voz/lineas/` se renombran en el mismo orden, del último al primero.
2. Graba esa frase con la voz de su personaje y guárdala como `voz/lineas/<id>.mp3`. Descárgala primero a
   una carpeta aparte: un número nuevo puede ser todavía el de otra frase que no se ha renombrado.
3. Mezcla (`mezcla_tomas.py`), copia las dos tablas, y repite `guion.mjs` y la mezcla hasta que
   `tiempos.json` ya no cambie.
4. Revisa `CORTES`: un tramo acelerado cae sólo en silencio y no contiene el segundo de coreografía de
   ninguna frase. Si la voz ya no cabe, la toma se alarga acelerando menos; `RITMO` no se toca.
5. `python3 mezcla_musica.py`, `python3 ../interactivo.py` y, en la carpeta del informe,
   `node verificar.mjs` y `python3 comprobar_recursos.py`.

Para grabar muchas frases de una voz en una sola generación, únelas con ` [pause] ` y sepáralas
con `corta_lotes.py`.

La película dura 5:36 (380.2 s de guion a `RITMO = 1.13`, en `voz/linea_de_tiempo.json`) y
`verificar.mjs` falla si pasa de 5:37.

## Lo que conviene saber

- Una frase que sólo tiene una marca (`[laughs]`) falla al generarse. Las tres risas sueltas de
  «Abierta» (`abierta-07`, `-08`, `-09`) se grabaron con texto y cada una en un estilo distinto: una
  explosiva y rápida, una espaciada y fuerte, una risita. En `VOZ` siguen escritas como `[laughs]`.
- Parte de la primera grabación salió de bloques por personaje cortados con `corta_lotes.py`; las demás
  frases se grabaron sueltas.
- Tres frases son un tramo de una grabación más larga: `sucia-02` y `filtra-01` conservan el principio, y
  `filtra-02`, el final (lo que se le quitó, «No tuvo que decir nada», contradice lo que sale en pantalla).
- En el canto de cumpleaños (`cierres-06` a `-08`) y en las risas, las frases llevan `con`: empiezan
  casi a la vez.
- Tres cortes se parecen menos de 0.8 a su texto según el transcriptor (`cuenta-03`, `abierta-10`
  y `abierta-02`); son frases muy cortas.
- La voz se mezcla a −23 dB de volumen medio por frase; la música se mide contra ella.
- Quien hizo la mezcla no oye. Un transcriptor automático comprobó que cada frase diga su texto, y
  una prueba en Chromium que cada pista suene en su toma.
