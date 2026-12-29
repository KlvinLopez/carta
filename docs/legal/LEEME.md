# Textos legales de Carta

**Nada de esto es asesoría legal ni está publicado.** Son textos completos, listos para que los revise una persona de legal (T-4.101). Se publican con T-4.5, después de esa revisión y de lo que lista «Antes de publicar».

## Qué hay

| Archivo | Para quién | Dónde se verá |
|---|---|---|
| [aviso-de-privacidad.md](aviso-de-privacidad.md) | Quien come, el dueño y quien nos escribe | carta.cooking/privacidad |
| [aviso-corto-comensal.md](aviso-corto-comensal.md) | Quien come | Antes de unirse a una mesa |
| [aviso-del-personal.md](aviso-del-personal.md) | Mesero y capitán | La pantalla del PIN |
| [aviso-del-dueno.md](aviso-del-dueno.md) | Dueño o gerente | Al entrar y al crear su restaurante |
| [terminos.md](terminos.md) | Restaurante | carta.cooking/terminos y al crear el restaurante |
| [condiciones-del-comensal.md](condiciones-del-comensal.md) | Quien come | carta.cooking/terminos |
| [acerca.md](acerca.md) | Cualquiera | carta.cooking/acerca |
| [frases-de-las-pantallas.md](frases-de-las-pantallas.md) | Todos | Junto a cada botón o campo, en las franjas del panel y en los correos ya escritos |
| [correos-a-los-duenos.md](correos-a-los-duenos.md) | Cada dueño, si cambia un servicio o si una falla afecta datos | No se publica: los manda a mano quien opera Carta |
| [acuerdo del piloto](../piloto/acuerdo.md) | El primer restaurante | Se firma en papel |
| [hoja-para-revisar.md](hoja-para-revisar.md) | La persona de legal | No se publica |
| [como-contestar-una-solicitud.md](como-contestar-una-solicitud.md) | Quien opera Carta | No se publica |
| [inventario-de-datos.md](inventario-de-datos.md) | De dónde sale cada afirmación sobre datos | No se publica |

Las fuentes, con artículo, enlace y fecha, están en [Qué le exige la ley a Carta](../research/2026-12-26-marco-legal-de-carta.md). Las 14 preguntas que esta vuelta contestó o convirtió en posturas están en [el archivo histórico](../historia/2026-12-26-preguntas-para-el-abogado.md).

**Al cambiar qué guarda Carta, por cuánto o quién lo ve,** se cambian el inventario y los avisos en el mismo PR. Dentro de los textos no van notas ni preguntas: una postura va en la hoja. **Antes de encender Resend,** entra en la tabla de la sección 5 del aviso.

## Los datos que faltan

Van como marcadores entre corchetes. **El repositorio es público:** se llenan en el Word o en un archivo local, nunca aquí. Lo que va entre llaves, como `{día del cambio}`, lo llena Carta al enseñar la frase.

| Marcador | Quién lo da |
|---|---|
| `[NOMBRE DEL RESPONSABLE]`, `[DOMICILIO]`, `[CIUDAD Y ESTADO]` | Quien opera Carta. Nombre y domicilio completos: la ley los pide y quedan públicos |
| `[FECHA DE PUBLICACIÓN]` | Se pone al publicar |
| `[NOMBRE DEL RESTAURANTE]`, `[DOMICILIO DEL RESTAURANTE]`, `[CORREO DEL RESTAURANTE]` | Cada restaurante |
| `[NOMBRE DE QUIEN FIRMA POR EL RESTAURANTE]`, `[NOMBRE DE QUIEN DECIDE]`, `[NÚMERO DE MESAS]`, `[FECHA DE INICIO]`, `[LUGAR DE FIRMA]`, `[FECHA DE FIRMA]` | Se llenan al firmar el piloto |

**Cifras ya escritas, aprobadas por Calvin el 26 de diciembre de 2026 (registro B47).** El tope y los 24 meses del personal siguen sin fuente y los confirma quien revise: piloto gratis de 8 semanas; respuesta en un día hábil; Carta avisa 30 días antes de terminar; tope de $10,000 para las dos partes; lo del personal de un restaurante dado de baja, 24 meses como máximo; confidencialidad de un año; correos 12 meses; tres reclamos en 12 meses.

## El paquete en Word

```bash
uv run python scripts/paquete_legal.py --salida <carpeta>                    # con los marcadores
uv run python scripts/paquete_legal.py --salida <carpeta> --datos <archivo>  # rellenos, fuera del repositorio
```

Escribe un Word con todo y uno por documento. Cada uno empieza con la lista de lo que le falta, y los marcadores van resaltados: quien opera Carta los llena en Word, sin mandarlos por ningún chat. La segunda opción es el archivo de datos, JSON, `{"NOMBRE DEL RESPONSABLE": "…"}`. El script se niega si el archivo o la salida están dentro del repositorio.

## Congelar una versión

`docs/legal/<texto>.md` es la copia de trabajo. Carta publica sólo lo congelado en `versiones/<texto>/<n>.md`, anotado en `versiones/indice.json`. Se congela cuando legal ya lo revisó:

```bash
uv run python scripts/congelar_texto.py --texto terminos --desde AAAA-MM-DD --motivo primera
```

- **Antes, cambia el número en el texto:** el segundo renglón dice «Versión 2.» si va a ser la segunda. Con otro número no se congela, y el mensaje dice qué renglón corregir. Los avisos cortos y las frases no lo llevan.
- `--desde` es el primer día que vale, en la hora del centro de México. Desde la versión 2 se pide `--que-cambia "…"` y `--motivo cambio`, `proveedor` o `uso_nuevo`.
- Los términos, y un cambio de proveedor, van con 30 días o más desde `--anunciada-el` (hoy). Sólo un proveedor puede ser `--urgente "<por qué>"`. `--pide-aceptar` es sólo de los términos.
- **Un cambio de proveedor se congela con `--motivo proveedor`.** Con `--motivo cambio` no pide los 30 días.
- **Corregir una versión ya anunciada, antes de su día o ese mismo día.** Si va con el mismo `--desde`, la sustituye: el panel deja de decir lo de la anterior y dice lo de ésta. Por eso, si la anterior es `proveedor` o `uso_nuevo`, sólo se congela con ese mismo motivo y su plazo, y `--que-cambia` vuelve a decir qué cambia, no qué se corrigió. Si ya no alcanza el plazo, la corrección empieza al día siguiente, con `--motivo cambio`: así la anunciada se queda como está. Vale igual para corregir la corrección.
- **Si a un texto le falta algo que su página o su aviso corto necesita, no se congela,** y el mensaje dice qué: un título, el «Asunto:» de un correo, el renglón de la versión y su fecha.
- **Congelar no pide tocar ninguna prueba.** `tests/integration/test_textos_congelados.py` congela todo en una carpeta aparte y repite las que leen los textos: una prueba nueva los lee de `carpeta_legal(tmp_path)`, nunca de `versiones/`.
- **El panel dice cada cambio según su texto y su motivo** (T-4.117). Uno de los términos, siempre como cambio de los términos. Uno con `--motivo proveedor`, en cualquier otro texto, como un servicio que guarda **datos del personal**: así lo escribe la frase. Un uso nuevo de los datos **del dueño** se dice sólo si se congela en `aviso-del-dueno` con `--motivo uso_nuevo`.
- **Una versión congelada no cambia:** una prueba compara su huella, y otra la compara con la de cada etiqueta `v*`. Su `desde` se puede mover mientras no haya llegado.
- **En producción, o todos los textos tienen una versión en vigor o no se publica ninguno.** Un texto nuevo se congela en el mismo PR que lo agrega a `TEXTOS` (`app/core/versiones_legales.py`).
- Los textos entran a la imagen uno por uno: un archivo nuevo se agrega al `Dockerfile` y a `.dockerignore`.

## Antes de publicar

Lo que un texto dice y Carta todavía no hace, o hace distinto.

| # | Qué falta | Qué texto lo necesita | Propuesta |
|---|---|---|---|
| 1 | **Que salga la versión que lleva T-4.108:** quitar los datos de una persona que lo pide, cuando el restaurante libera su mesa, y vaciar las notas a los 30 días. Está construido; falta que llegue a producción | Aviso, §2 y §8 | Con ella en staging, correr una vez [05 §11](../plan/05_Operacion.md) con una mesa de prueba: que `railway ssh` deje contestar la pregunta del apodo no está en su documentación |
| 2 | **Que un solo interruptor apague los dos conteos.** El de «Mis ajustes» (T-4.109) apaga sólo el conteo del menú, no el de personas desde la red del local (AC-42.25), y no está en la pantalla donde alguien se une | Aviso, §2 y §9; aviso corto | T-4.114 ya lo pone en esa pantalla; falta T-4.119, que le hace apagar los dos (Spec 011). Los textos no se publican antes. El conteo de la red se retira al cerrar el piloto (T-4.8) |
| 3 | **Las páginas y los avisos cortos** en su sitio, y cada versión guardada con su fecha | Todos | Las páginas, con sus versiones anteriores: **hechas** (T-4.113). Los avisos cortos, en su sitio: el de quien come (T-4.114) y el de quien atiende (T-4.115), **construidos y apagados** (Spec 011). El aviso del personal lleva nombre y domicilio de su restaurante, y el domicilio y el correo hoy son opcionales. El aviso §7 ya dice que el teléfono recuerda qué aviso se enseñó, y el §3, que el personal lee el domicilio y el correo |
| 4 | **Guardar la aceptación del dueño:** versión, fecha y cuenta, 10 años | Términos, §1; aviso, §3 | La tabla y las rutas están construidas (T-4.116, Spec 011). El botón «Acepto y sigo» al crear el restaurante y «Acepto» en la franja del panel, también (T-4.117). El aviso §3 ya dice qué se guarda y por cuánto, y los términos §1, que también se acepta después en el panel |
| 6 | **Decir junto a la nota que no se escriban datos de salud.** Hoy dice quién la lee | Aviso, §2 | **Construido** (T-4.114, Spec 011): «Escribe qué quieres, no el motivo. Si es una alergia, díselo a tu mesero». Sale al publicar los textos |
| 7 | **Firmar el acuerdo de datos de Railway y aceptar el de Sentry.** El contrato de Cloudflare no incluye el suyo para datos de personas en México | Aviso, §5; términos, Anexo 1 | **Hecho** (Calvin, 27 de diciembre de 2026). Falta lo de Cloudflare, según lo que diga legal (hoja, punto 10) |
| 8 | **Un formulario público para reclamar una foto,** listo el 2 de febrero de 2027: es lo más pronto que puede entrar en vigor; lo más probable es el 17 | Términos, Anexo 2 | **Hecho** (T-4.113): el Anexo 2 como página propia, `/derechos-de-autor`, con un correo ya armado. Falta publicarla |
| 10 | **Retirar la analítica de antes** (`evento_analitica`), que guarda la hora de cada cosa que hizo una persona y no tiene purga | Aviso, §2 y §8 | Migración de contracción, una versión después de la v0.3.0 (ADR-016) |
| 12 | **Quitar una foto reclamada.** Si se quita del platillo, su dirección sigue sirviendo 35 días; si el platillo se da de baja, siempre | Términos, Anexo 2 | **Escrito** (T-4.113): [`deploy/README.md`](../../deploy/README.md), «Quitar una foto o un texto que alguien reclama como suyo». Falta recorrerlo una vez en staging. Un botón, cuando haga falta |
| 18 | **Avisar en el panel** un cambio de los términos o de un servicio que guarde datos del personal, y un uso nuevo de los datos | Términos, §14 y Anexo 1; aviso, §12 | Construido (T-4.117, Spec 011): la franja del panel lo dice desde que la versión se congela, así que los 30 días los da `--desde`. Lo de los términos y de un proveedor, a los propietarios; un uso nuevo, también a los gerentes |
| 19 | **Escribirle a cada dueño** 30 días antes de que cambien los términos. Los correos automáticos están apagados (B31) | Términos, §14 | **Construido** (T-4.116): un comando da la lista, y quien opera Carta los manda a mano desde hola@carta.cooking ([05 §12](../plan/05_Operacion.md)). Los tres correos están escritos: el de los términos, en las frases, y los de un servicio y una falla, en [correos-a-los-duenos.md](correos-a-los-duenos.md) |

Con fecha, después de publicar:

| # | Qué falta | Para cuándo | Propuesta |
|---|---|---|---|
| 13 | **Borrar lo que cumpla 24 meses** (sesiones, órdenes y comandas) | Antes de noviembre de 2028 | Tarea de purga, que también quita los nombres del personal de un restaurante con 24 meses de baja (términos, Anexo 1). Decide también `llamada_mesero`, `marca_ciclo` y `llave_mesa`, que no tienen plazo |
| 15 | **Avisar antes de quitar lo de una baja.** La pantalla lo dice, y la purga de 24 meses no avisará | Con la fila 13 | Decidir si se avisa o si cambia la frase |
| 17 | **Borrar las aceptaciones de los términos que cumplan 10 años** | No antes de 2037 | Una purga, cuando legal diga desde qué día se cuentan (Spec 011) |
