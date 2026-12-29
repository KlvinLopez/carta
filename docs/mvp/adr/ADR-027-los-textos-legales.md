# ADR-027 — Los textos legales salen de `docs/legal/`, los sirve la API con un solo interruptor, y la aceptación se guarda por restaurante

**Estado:** aceptada (Calvin, 27 de diciembre de 2026: B54, con la [Spec 011](../../specs/011-los-textos-legales-en-su-sitio/spec.md), US-49) · **Fecha:** 2026-12-26 · **Enmienda:** la lista de rutas de `/admin` sin token ([ADR-023](ADR-023-panel-en-su-subdominio.md), [ADR-025](ADR-025-avisos-fuera-del-panel.md) §7) y [03 §5.1](../../plan/03_Datos_v1.md) · **No cambia:** ninguna regla dura, ADR-012, ADR-016 ni ADR-018 · **Lo construyen:** T-4.112 a T-4.119

> **[medido]**: el 26 de diciembre de 2026, sobre la rama de esta spec. **[supuesto]**: juicio.

## Contexto

Seis textos en `docs/legal/` esperan la revisión de legal, que tarda semanas. Hay que construir su sitio antes, sin que se vea nada, y poder cambiar una frase sin tocar código. Tres cosas lo complican:

- **Llevan el nombre y el domicilio de una persona,** y el repositorio es público.
- **Un texto cambia y el anterior sigue contando:** hay que poder decir qué leyó alguien un día y qué aceptó cada restaurante.
- **La carta tiene un tope de 250 KB** y un objetivo de 3 s (AC-01.1), y la copia sin conexión sólo guarda el menú.

## Decisión

### 1. Las páginas las arma la API, sin JavaScript

`GET /privacidad`, `/terminos`, `/acerca` y `/derechos-de-autor` son documentos HTML que arma `app/core/paginas_legales.py` desde el Markdown. No son rutas de la PWA.

- **En las dos direcciones** (`LAS_DOS` en `TABLA` de `app/core/sitios.py`, con prefijo): así cada pantalla usa un enlace relativo, el panel no arma un enlace a la carta y el dueño no sale de la suya. `canonical` apunta a la carta. La regla de borde `la-carta-no-en-el-panel` no cambia: estos prefijos son de las dos.
- **Pesan lo que el texto.** El Markdown del aviso son 13.9 KB, 5.4 KB con gzip; el de los términos y las condiciones juntos, 15.2 KB y 6.0 KB [medido]. No suman nada a la entrada de la carta ni del panel.
- **Se leen sin estilo.** La hoja de estilo es propia y va aparte (la CSP es `style-src 'self'`), con su `<link>` **al final del `body`**: en el `head`, una hoja que no contesta deja la página en blanco aunque el texto ya llegó. En Chromium, con la hoja colgada, a los 6 s no se había pintado nada; con el `link` al final, el texto salió en 32 ms [medido].
- `Cache-Control: no-cache, no-transform` con `ETag`. Sin `no-transform`, Cloudflare cambia cada correo y cada `mailto:` por un JavaScript suyo ([*Email Address Obfuscation*](https://developers.cloudflare.com/waf/tools/scrape-shield/email-address-obfuscation/), encendida de fábrica; leído el 29 de diciembre de 2026), y sin JavaScript nadie podría escribir su reclamo. A cambio salen sin comprimir. Además, `X-Robots-Tag: noindex, noarchive`, y las cabeceras de siempre. Sin cookie, sin base.
- **El *service worker* no se toca:** su lista de navegaciones es `/`, `/m…` y `/staff…`, así que éstas van a la red. Lo fija una prueba.
- `/terminos` lleva primero las condiciones de quien come y después los términos para restaurantes (`#comensal`, `#restaurantes`), cada uno con su versión y su fecha: los dos textos dicen que viven en `carta.cooking/terminos`.
- `/privacidad/personal` es el aviso del personal sin los datos de ningún restaurante («El restaurante donde trabajas»). Ahí lleva el enlace de `terminos.md` §7.2, que hoy apunta a un archivo.

### 2. Un lector de Markdown, dos salidas

El lector de `scripts/paquete_legal.py` pasa a `app/core/` y lo usan los dos. De él salen el HTML de las páginas y los bloques que pintan las pantallas (`compartido/textos/TextoLegal.tsx`). Falla ante un Markdown que no conoce y ante un dato sin llenar. Nada pasa por `innerHTML`.

- **Los datos entran después de leer el Markdown, como texto,** nunca antes. Un domicilio de restaurante admite saltos de línea: con «Plaza Norte» y debajo «2. Piso», el lector de hoy cree que empieza una lista y falla; un nombre con corchetes saldría como enlace [medido]. Los saltos se vuelven comas.
- **Un enlace a otro `.md` sale como su página** («aviso-de-privacidad.md» → `/privacidad`), y el que no tenga página es un error de la prueba, no un 404 para quien lee.

- `[FECHA DE PUBLICACIÓN]` se llena con el `desde` de esa versión.
- **Dos clases de hueco.** Entre corchetes y en mayúsculas, lo que da una persona (quien opera Carta o el restaurante). Entre llaves, lo que Carta sabe al enseñar la frase (`{día del cambio}`, `{qué cambia}`, `{primer día}`, `{último día}`, `{página}`). Los dos cuentan como dato sin llenar si llegan a una pantalla.
- «carta.cooking/privacidad», escrito así en los textos, sale como enlace a la misma dirección en que se está leyendo.
- Los textos que llevan domicilio o correo del restaurante tienen su frase para cuando faltan en `docs/legal/frases-de-las-pantallas.md`, no en el código. De ahí sale también todo lo que va junto a un botón: cada título es una frase, y una prueba ata los que usa el código.

`docs/legal/` entra a la imagen: hoy `.dockerignore` deja fuera todo `docs/`, y `test_despliegue.py` prohíbe cualquier excepción. Esa guarda **no se quita, se afina**: una lista cerrada de excepciones, escrita en la prueba archivo por archivo, y una comprobación de qué hay de `docs/` dentro de la imagen ya construida. Sólo los textos que se publican y sus versiones, no la hoja, el inventario ni las guías. Moverlos fuera de `docs/` rompería la sola fuente que ya leen legal y el Word.

### 3. Los datos, en variables; un solo interruptor

`LEGAL_NOMBRE`, `LEGAL_DOMICILIO` y `LEGAL_LUGAR` (ciudad y estado, para `terminos.md` §15) y `LEGAL_PUBLICAR`, que sólo vale `si`. Las pone Calvin en Railway. Los tres datos, **sellados**: la API de Railway no los entrega y `scripts/railway.py` sólo dice si están puestos, no si valen. El interruptor no se sella: no es secreto, y así se puede leer. Si algo está mal lo dice el registro de la API, y se comprueba abriendo `/privacidad`.

**Publicados** = interruptor **y** los tres datos válidos **y** todos los textos con una versión cuya fecha ya llegó **y** con la que se arman todas sus páginas y sus avisos cortos (T-4.113). Si no: 404 en las páginas, `publicados: false` en las rutas de los textos y una línea en el registro con el **nombre** de lo que falta. **Nunca impide arrancar** ni cambia `/ready`: un domicilio mal escrito no puede tumbar los restaurantes.

Fuera de producción, un texto sin ninguna versión en vigor enseña la primera que va a empezar, con su número y su fecha: quien la acepta ahí queda con la huella de una que existe. Si no tiene ninguna congelada, sale la copia de trabajo con «Texto en revisión: todavía no vale». Staging lleva datos inventados.

### 4. Los avisos cortos llegan por la API, cada audiencia por su puerta

| Quién | Cómo | Por qué ahí |
|---|---|---|
| Quien come | `GET /p/textos`, público, después de pintar el menú; guardable 5 min [supuesto] | No retrasa el menú, y la portada también lo necesita |
| Quien atiende | Con la lista de nombres (`GET /op/personal/{slug}`), un campo opcional; el completo, al tocarlo | Llega o no llega con lo que ya hace falta para entrar, y sólo a un aparato autorizado: lleva el correo del restaurante |
| Dueño | `GET /admin/textos`, sin token | El acceso es antes de la sesión, y el borde no deja pasar `/api/v1/p/` en la dirección del panel |

**Ninguna pantalla lleva una frase legal escrita en su código:** ni los renglones junto a los botones, ni la de la nota para la cocina. Lo que sólo explica la pantalla («Falta tu domicilio», «Texto en revisión: todavía no vale») sí es del código. La frase de la bienvenida (B47) se queda donde está: es de antes y no depende del interruptor.

**El aviso del personal nunca detiene la lista de nombres.** Si algo falla al armarlo, la respuesta va sin él, y un evento en el registro.

**Qué aviso vio la persona.** El teléfono manda en `entrar` y en `POST /p/eventos` la cabecera `X-Carta-Conteo: aviso/<n>` sólo si le enseñó esa versión y, desde T-4.119, si no apagó el conteo (AC-49.32). **Quien decide si se cuenta es el servidor** (`app/api/publico/conteo.py`): con los textos publicados y sin cabecera, la persona entra igual y no se guarda nada de su uso (ni sus minutos con el menú, ni la visita, ni el lote, ni el conteo por platillo) ni suma entre quienes llegan desde la red del local; una pestaña con el JS de antes cae ahí, y es lo correcto: no enseñó nada. Con los textos sin publicar no la mira y cuenta como hoy. Una cabecera, y no un campo, porque un servidor anterior la ignora.

**«No ha llegado» no es «no están publicados».** Un `publicados: false` o el 404 de Carta (un servidor anterior) es que no: el teléfono se porta como hoy y no pregunta más. Un fallo, un silencio o el 404 de un proxy, que no trae la envoltura de Carta, es que no se sabe: el conteo sale como hoy, sin cabecera, y decide el servidor. El teléfono lo retiene sólo cuando ya sabe que están publicados y esta persona no lo ha visto; si estaba en la mesa cuando lo aceptó, tira lo de antes.

**Precisado al construir T-4.114** (29 de diciembre de 2026): antes la cabecera iba sólo en `entrar` y decidía sólo la red del local, y mientras no se supiera el conteo esperaba en memoria. Así, una pestaña con el JS de antes seguía contando el menú de quien nunca vio el aviso y, con los textos apagados, un `/p/textos` lento contaba de menos (AC-49.5). El criterio AC-49.11 no cambia.

### 5. Las versiones viven en el repositorio

`docs/legal/<texto>.md` es la copia de trabajo. Publicar una versión la congela en `docs/legal/versiones/<texto>/<n>.md` y la anota en `versiones/indice.json`: `texto`, `version`, `desde`, `anunciada_el`, `huella` (SHA-256 del archivo), `motivo` (`primera`, `cambio`, `proveedor` o `uso_nuevo`), `urgente` con su razón, `pide_aceptar` y `que_cambia`.

- En producción **sólo se sirve lo congelado**. La vigente es la de `desde` más alta que ya llegó, en la hora del centro de México; la siguiente entra sola y mientras tanto se anuncia.
- **La anunciada se puede leer entera antes de valer,** en su número y con su fecha: quien puede irse antes de un cambio tiene que poder leerlo. No sale como la vigente en ningún sitio.
- Las anteriores: `/privacidad/<n>`, `/privacidad/personal/<n>`, `/terminos/comensal/<n>`, `/terminos/restaurantes/<n>`. Con una frase en lugar del nombre y el domicilio. Las de los avisos cortos se guardan y no tienen página.
- **Lo que no puede fallar lo dice una prueba:** la huella coincide, los números son seguidos, el texto congelado no cambia nunca, todo texto que el código pide tiene una versión en vigor (así un texto nuevo sin congelar no apaga todos los demás), y una versión de los términos posterior a la primera tiene `desde` ≥ `anunciada_el` + 30 días, sin excepción. Una del aviso con motivo `proveedor`, también, salvo `urgente` (términos, Anexo 1, punto 5).
- **Corregir una anunciada no la calla:** la que sustituye, el mismo día, a una `proveedor` o `uso_nuevo` lleva su mismo motivo y su plazo, o empieza al día siguiente (T-4.117).
- **Y otra al publicar Carta,** en `deploy.yml`, dentro del trabajo `produccion` y **después** de la aprobación, que puede tardar días. Para cada versión de los términos que todavía no vale, y de un proveedor sin urgencia, los 30 días se cuentan **desde el primer despliegue a producción que terminó bien y la llevaba** (GitHub guarda esa lista por Environment); si ninguno la llevaba, desde hoy.
  - No se compara con la etiqueta anterior: una que se rechazó existe y nunca le avisó a nadie.
  - Volver a una etiqueta que ya estuvo en producción pasa siempre.
  - Si detiene un arreglo urgente, se recorre `desde` en un PR. **La fecha se puede atrasar mientras ninguna versión desplegada la haya enseñado;** el texto, no.
  - Un *Rollback* desde el panel de Railway no pasa por aquí: si quita un anuncio que ya se veía, la guía pide mandar otra vez el correo cuando se vuelva a avanzar.
- **Cambiar el nombre o el domicilio** surte efecto en cuanto cambia la variable, y ninguna prueba lo puede ver sin escribir el dato. Es un paso de la guía: cambiar la variable, sacar ese día una versión nueva del aviso y guardar los PDF. Los términos no cambian de versión: su texto es el mismo.
- **El repositorio guarda el texto con sus marcadores, no lo que se vio.** Lo que se vio, con nombre y domicilio, son los PDF que guarda quien opera Carta. Las dos cosas juntas son la prueba.

### 6. La aceptación

Tabla `aceptacion_terminos` (migración `0032`, sólo de expansión): `restaurante_id`, `usuario_id`, `version`, `huella`, `aceptada_en`. La hora la pone la base. `UNIQUE (restaurante_id, usuario_id, version)`: repetir no cambia la primera. Un disparador rechaza todo `UPDATE`; el borrado lleva el candado de 03 §5.1. Las dos llaves foráneas, `ON DELETE RESTRICT`. No avisa por ningún canal. **No guarda el nombre.**

**Es por restaurante y por persona.** Por persona sola, al dejar alguien de ser dueño, su restaurante quedaría sin contrato.

- **Al crear,** en la misma transacción. Viaja en la cabecera `X-Carta-Acepto: terminos/<n>` de `POST /admin/restaurantes`, no en el cuerpo: `RestauranteCrear` rechaza campos que no conoce, así que una pestaña nueva contra una `v0.3.0` recibiría 422 y no podría crear su restaurante; una cabecera de más, se ignora.
- **Después,** `POST /admin/restaurantes/{rid}/aceptacion`, sólo para un propietario (a cualquier otro, el 404 de siempre).
- **Si `<n>` ya no es la vigente:** 409 `TERMINOS_CAMBIADOS` con la vigente en `detalles`, y no se escribe nada.
- **Sin cabecera** se crea igual, sin aceptación.
- **Falta** cuando el restaurante no tiene ninguna aceptación de una versión igual o mayor que la última que la pide (la 1 siempre la pide). Lo dice el servidor con cada restaurante, sólo a su propietario.

### 7. Quién se entera de un cambio

La franja del panel sale de `indice.json` (`que_cambia`, `desde`). El correo de la sección 14 lo manda Calvin a mano: `scripts/aceptaciones.py`, dentro del contenedor, imprime todos los dueños de restaurantes con contrato, también los dados de baja, a dónde escribirles y quién no ha aceptado. La misma lista sirve para avisar una falla de seguridad (términos §9). Lo decidió Calvin en B52.

**Un uso nuevo de los datos** cambia primero el aviso corto, y sólo se aplica a quien se unió con una versión que lo dice: la de `X-Carta-Conteo`. No sirve comparar la hora en que se unió con `desde`: una pestaña abierta a las 23:50 tiene en memoria el aviso de ayer y se une a las 00:05. Guardar esa versión por persona pide una columna, y la crea la tarea que traiga el primer uso nuevo: hoy no hay ninguno. La franja lo dice también a los gerentes, porque el aviso del dueño es para quien «tiene o administra» un restaurante.

**La franja puede llevar dos cosas a la vez:** que falta aceptar y que los términos van a cambiar. La primera no tapa la segunda.

**En Pedidos es un renglón** con el nombre de lo que hay que leer, o cuántos son, y «Ver», que la abre ahí mismo. Entera empujaba «Atender» fuera de la pantalla de quien atiende, y aceptar para quitársela de en medio no es un consentimiento limpio (decisión de la maestra del 29 de diciembre de 2026, T-4.117).

**Si la versión que se pide cambia entre que alguien la lee y toca,** la pantalla lo dice antes de aceptar: la frase no lleva el número y se vería igual. La pestaña recuerda cuál enseñó.

## Alternativas

| Alternativa | Por qué no |
|---|---|
| Páginas como rutas de React | Suman a la entrada o piden un trozo más: con mala señal, una pantalla en blanco justo en el texto que la ley pide enseñar |
| Compilar el Markdown dentro del JavaScript | Publicar, corregir o cambiar el domicilio pediría construir de nuevo y esperar a que cada teléfono traiga el JS nuevo. Los datos quedarían en el build |
| Un sitio aparte para lo legal | Otra dirección, otro despliegue y dos fuentes |
| Los textos en la base, con un editor | Una frase legal cambiaría sin revisión ni historia |
| Una variable por texto | Permitiría publicar a medias |
| Que falte un dato impida arrancar, como `DOMINIO_PANEL` | Un error de dedo en un domicilio dejaría a los restaurantes sin servicio |
| La versión en el cuerpo de la petición | Rompe crear un restaurante tras un *rollback* (§6) |
| Dos peticiones: aceptar y luego crear | Un estado más que explicar cuando la segunda falla |
| Casilla | La hoja propone un botón para el dueño (§2) y el aviso a la vista para quien come (§1, punto 5); suma un toque |
| Que el aviso llegue dentro del menú público | Quitaría una petición, pero `/m/llave` y la portada no piden el menú, y un error en los textos podría dejar sin menú a todos |
| No dejar unirse sin haber visto el aviso | Un corte de dos segundos dejaría a alguien de pie frente a su mesa |
| Guardar quién vio el aviso | Un dato más de quien come, para probar algo que ya prueba la versión publicada ese día |
| Guardar el nombre en la aceptación | Contradice AC-48.5. Sin él se sabe qué restaurante aceptó, cuándo y qué. Se le pregunta a legal |

## Consecuencias

- **Volver a `v0.3.0`:** las páginas dan 404, los avisos y la franja desaparecen, y `aceptacion_terminos` se queda como estaba. Los restaurantes trabajan igual. Mientras dure, Carta recaba datos sin aviso a la vista: con los textos ya publicados se vuelve a avanzar el mismo día, y lo dice la guía. Quien cree su restaurante en medio verá la franja después. No hay estado, `CHECK` ni enumerado nuevo en tablas de antes, así que `deploy/rollback/` no cambia.
- **Un cliente con el JS de antes** no manda la cabecera ni sabe de los textos: crea, entra y se une como siempre.
- **Apagar el interruptor después de publicar** quita los avisos sin quitar la obligación. Para corregir se publica otra versión; la guía lo dice.
- La semilla borra `la-ceiba` con la puerta abierta y tiene que borrar antes sus aceptaciones.
- Un texto nuevo para una pantalla entra en `docs/legal/` y en su primera versión, no en el componente.

## Verificación

Las pruebas de cada tarea (04 §8). Y a mano, una vez, en staging con datos inventados: encender, abrir las cuatro páginas en las dos direcciones con el teléfono en 3G y sin JavaScript, unirse a una mesa con el teclado abierto en un iPhone, y apagar.
