# Spec 005 — El panel en su propia dirección

**Fecha:** 2026-12-22 · **Estado:** borrador · **Pedida por:** Calvin (tarjetas A3 y C6, puntos 1 y 4, del registro de decisiones) · **Historia:** US-43 (nueva) · **ADR:** [ADR-023](../../mvp/adr/ADR-023-panel-en-su-subdominio.md) (propuesta) · **Insumo:** pruebas en Chromium con el build de hoy (§10), documentación oficial de Railway, Cloudflare, Firebase, Google y MDN consultada el 22 de diciembre de 2026, y `docs/plan/decisiones/registro.json`

---

## 0. En una página

**Qué cambia.** El panel del dueño deja `carta.cooking/admin` y se muda a **`panel.carta.cooking`**. La carta y la app de los meseros se quedan donde están. Para el navegador serán dos casas distintas: si un día alguien lograra meter código en una página de la carta, ese código no podría leer la sesión del dueño, ni manejar su panel, ni usar su cámara.

**¿Hay alguien en riesgo hoy?** No conocemos ninguna forma de meter ese código. Lo pusimos nosotros a propósito, en una copia local, para ver hasta dónde llegaría: llegó a la sesión del dueño. Esto cierra ese camino antes de que haga falta.

**Qué ve el dueño de La Ceiba el día del cambio.**
- Abre su marcador de siempre y llega solo a la dirección nueva.
- Lee que su panel estrena dirección y entra **una vez más**, con Google o con su correo. Después todo sigue igual: su menú, sus mesas, sus pedidos.
- Si tenía el panel abierto desde antes, al tocar algo le dice cuál es la dirección nueva.
- Los QR de las mesas no cambian, y los meseros y los comensales no notan nada.

**Lo que esto no puede hacer.** La tarjeta que aprobaste decía que ninguna otra página podría *abrir* el panel. Eso no se puede impedir: cualquier página puede poner un enlace. Sí se impide que lo vea, lo maneje o lea lo que guarda. Y como la nota que escribe un comensal se lee dentro del panel, la mudanza no la cubre: por eso revisamos aparte que ningún texto se pueda convertir en código.

**Qué tienes que decidir** (detalle en §8):

| | Pregunta | Recomiendo |
|---|---|---|
| 1 | ¿Se llama `panel.carta.cooking`? | Sí |
| 2 | La app de los meseros, ¿se queda en `carta.cooking` por ahora? Seguiría expuesta a un código metido en la carta. Moverla obliga a autorizar otra vez cada teléfono | Sí |
| 3 | Después de publicar en producción, ¿que una revisión automática confirme que las protecciones siguen puestas? Si algo no coincide, el despliegue sale en rojo y lo ves en GitHub, donde lo apruebas; no deshace nada. Para esto, la maestra cambia el archivo que publica (`deploy.yml`) | Sí |
| 4 | Si Railway no deja añadir la segunda dirección con tu plan, ¿subes al plan Pro? De 10 a 15 USD más al mes al principio. Pro incluye 20 USD de uso: cuando Carta gaste eso, pagarás lo mismo que sin Pro | Sólo si pasa |

Contéstale a la maestra con los cuatro números, y dile si apruebas la spec y sus seis lecturas (§13).

**Qué tienes que hacer** (clic a clic en §6):
1. **Desde que apruebes, con los restaurantes cerrados:** añadir la dirección nueva en Firebase y en Cloudflare. Cuando la maestra te escriba «Cloudflare listo», en Railway.
2. **Cuando te escriba «staging listo»:** probar seis cosas con tu iPhone y un Android.
3. **Cuando te escriba «producción lista», con los restaurantes cerrados:** una variable en Railway, publicar v0.3.0 como siempre y avisar a los dueños.
4. **Una semana después:** quitar la dirección vieja de Firebase.

**Si algo sale mal:** las primeras 72 horas, **Rollback** en Railway te regresa a la versión de hoy, en las dos direcciones. Después también se puede volver, por otro camino: pídeselo a la maestra (6.6).

**Tamaño [supuesto, por comparación con la Spec 003]:** cinco tareas; las tres primeras entran juntas.

---

## 1. Problema

Un viernes a las 21:00, la dueña de La Ceiba mira cómo se ve su menú en el teléfono donde también tiene abierto el panel. Si en esa página de la carta se colara un script, correría con los mismos permisos que el panel, porque las dos páginas viven en `carta.cooking`. En la prueba (§10), ese script leyó la llave con la que Firebase renueva su sesión, que no caduca por tiempo, abrió el panel en una ventana y encontró la cámara permitida.

Hoy no conocemos ninguna forma de meter ese script: el código no usa ninguna de las funciones que convierten texto en página. Esta spec hace que, si un día aparece una, el daño se quede en la carta.

Hay además dos huecos vecinos: nada impide que un cambio futuro abra esa puerta (C6.1), y tras un despliegue sólo se comprueba que dos cabeceras *existan*, no lo que dicen (C6.4; `deploy.yml`, trabajo `humo`).

## 2. Resultado esperado

- Un fallo en la carta no llega a la sesión, la ventana ni la cámara del dueño.
- El dueño cambia de dirección con un solo inicio de sesión de más.
- Una ruta nueva no puede acabar en la dirección equivocada por olvido.
- Un texto que escribe un comensal nunca se vuelve código, y el navegador lo exige.
- **Señales:** los ataques de §7 fallan en una prueba que corre en cada cambio; cero avisos de la política durante el piloto; la comprobación de cabeceras en verde tras cada despliegue.

## 3. Historia

> **US-43.** Como dueño de un restaurante, quiero que mi panel viva separado de la carta que ve cualquiera, para que un problema en la carta nunca llegue a mi cuenta.

| Palabra | Qué es aquí |
|---|---|
| La carta | `carta.cooking`: lo que ven los comensales y la app del personal |
| El panel | `panel.carta.cooking`: lo que usa el dueño |
| Script | Código que corre dentro de una página |
| Trusted Types | Una orden al navegador: «en esta página ningún texto se convierte en código» |
| Pestaña vieja | Una página del panel abierta desde antes del cambio |

## 4. Criterios de aceptación (EARS)

**Cada dirección, con lo suyo**
- **AC-43.1** — EL sistema DEBERÁ servir el panel sólo en su dirección, y la carta y la app del personal sólo en la de la carta.
- **AC-43.2** — SI llega a una dirección una petición de algo que pertenece a la otra, ENTONCES EL sistema DEBERÁ responder lo mismo que a algo que no existe, sin ejecutar nada. Las únicas excepciones son AC-43.10 y AC-43.11.
- **AC-43.3** — SI una petición llega con un nombre de servidor que no es ninguna de las dos direcciones, o con más de un nombre, ENTONCES EL sistema DEBERÁ contestar sólo a las sondas de salud.
- **AC-43.4** — SI alguien añade una ruta sin decir a qué dirección pertenece, ENTONCES la ruta no DEBERÁ responder en ninguna, y la comprobación automática DEBERÁ fallar nombrándola.
- **AC-43.5** — SI en staging o producción falta la dirección del panel o es igual a la de la carta, ENTONCES EL sistema no DEBERÁ arrancar.

**Lo que queda aislado**
- **AC-43.6** — SI un script corre en una página de la carta, ENTONCES EL navegador DEBERÁ impedirle leer lo que guarda el panel, ver o manejar una ventana del panel, usar su cámara y leer respuestas de su API.
- **AC-43.7** — LAS páginas de la carta no DEBERÁN permitir código, marcos ni conexiones del proveedor de acceso del dueño.
- **AC-43.8** — CUANDO el dueño use el panel en su dirección, EL sistema DEBERÁ dejarle hacer todo lo de antes: entrar por los dos caminos, recibir los pedidos en vivo y, donde el navegador sepa leer códigos, leer con la cámara el de un aparato, también al recargar la página.
- **AC-43.9** — CUANDO el panel enseñe o copie un enlace de la carta o de la app del personal, EL enlace DEBERÁ llevar la dirección de la carta.

**El día del cambio**
- **AC-43.10** — CUANDO alguien abra la dirección de antes del panel (marcador, historial o un enlace de correo ya enviado), EL sistema DEBERÁ llevarlo a la misma pantalla del panel nuevo con todo lo que traía el enlace, sin que el navegador lo recuerde como permanente.
- **AC-43.11** — CUANDO una pestaña vieja pida o guarde algo, EL sistema DEBERÁ negarlo con un mensaje que diga la dirección nueva.
- **AC-43.12** — CUANDO se abra cualquier página de la carta en un navegador donde el dueño había entrado, EL sistema DEBERÁ vaciar la sesión que el panel dejó ahí, pidiéndolo antes de pintar la página, sin hacer esperar al comensal ni tocar lo suyo.
- **AC-43.13** — MIENTRAS el dueño no haya entrado en la dirección nueva, LA pantalla de acceso DEBERÁ decir que el panel estrena dirección y que se entra una vez más.
- **AC-43.14** — SI se vuelve a la versión anterior mientras la dirección de antes sigue autorizada para entrar (hasta 6.5), ENTONCES EL dueño DEBERÁ poder trabajar en las dos direcciones sin que nadie cambie nada más. Al avanzar otra vez, el panel DEBERÁ quitar lo que esa versión dejó instalado en su dirección.

**Ningún texto se vuelve código (C6.1)**
- **AC-43.15** — EL sistema DEBERÁ ordenar al navegador, en las dos direcciones, que rechace convertir texto en código, con una lista cerrada de excepciones.
- **AC-43.16** — CUANDO un texto escrito por una persona o leído de un PDF contenga marcado o código, TODA pantalla que lo enseñe DEBERÁ pintarlo como texto, sin ningún aviso de esa política.
- **AC-43.17** — CUANDO la política detenga algo en producción, EL aviso al equipo DEBERÁ decir la regla y el archivo, y nunca la dirección completa, el texto detenido ni nada de la persona.

**Las cabeceras, después de cada despliegue (C6.4)**
- **AC-43.18** — CUANDO termine un despliegue a staging o producción, UNA comprobación DEBERÁ comparar en las dos direcciones, y por tipo de respuesta, cada cabecera de seguridad con su valor esperado, y confirmar que cada dirección niega lo de la otra.
- **AC-43.19** — SI algo no coincide, ENTONCES la comprobación DEBERÁ fallar diciendo dirección, cabecera, lo esperado y lo recibido, sin deshacer el despliegue.

**La cámara (pendiente de T-4.17)**
- **AC-43.20** — SI la cámara no se puede usar, ENTONCES EL panel DEBERÁ decir por qué y dejar escribir el código a mano.

## 5. Escenarios

Con la semilla: La Ceiba, mesa 7, su dueña y su mesero.

- **AC-43.1** · Dado el sistema en sus dos direcciones · Cuando se abre el menú de la mesa 7 en la carta y Mesas en el panel · Entonces las dos funcionan.
- **AC-43.2** · Dado el enlace de la mesa 7 · Cuando se abre con la dirección del panel delante · Entonces responde «no existe» y la mesa no se entera.
- **AC-43.3** · Dada una petición del menú con el nombre `otro.ejemplo`, y otra con los dos nombres a la vez · Cuando llegan · Entonces «no existe»; la sonda de salud de Railway, que llega con un nombre propio, recibe su 200.
- **AC-43.4** · Dada una ruta de prueba, o un archivo nuevo en la raíz del build, sin clasificar · Cuando corre la suite · Entonces falla y dice cuál es.
- **AC-43.5** · Dado staging sin la dirección del panel · Cuando arranca · Entonces se detiene y dice qué variable falta; sigue activa la versión anterior.
- **AC-43.6** · Dada la dueña con su sesión abierta en el panel · Cuando un script en el menú de la mesa 7 intenta leer su sesión, abrir Personal y pedir sus restaurantes · Entonces no lee nada, pierde la ventana que abrió y la petición falla.
- **AC-43.7** · Dado el menú de la mesa 7 · Cuando se lee su política · Entonces no nombra ningún servicio de Google.
- **AC-43.8** · Dada la dueña en el panel nuevo · Cuando la mesa 7 manda su comanda · Entonces aparece en Pedidos sin recargar; y en Personal, después de recargar, la cámara lee el código del aparato.
- **AC-43.9** · Dada la pantalla Ajustes, y el último paso del alta de un restaurante · Cuando copia el enlace de su personal · Entonces en las dos dice `carta.cooking/staff/la-ceiba`.
- **AC-43.10** · Dado un enlace de acceso enviado a las 20:50 y el cambio a las 21:00 · Cuando lo abre a las 21:05 · Entonces llega al panel nuevo, confirma su correo y entra.
- **AC-43.11** · Dado el menú del panel abierto desde ayer · Cuando apaga un platillo · Entonces el interruptor regresa y lee «Tu panel de Carta ahora está en panel.carta.cooking. Ábrelo ahí para seguir.»
- **AC-43.12** · Dada la dueña que nunca cerró sesión, y una orden que está armando en la mesa 7 · Cuando abre el menú · Entonces la sesión vieja queda vacía y su orden sigue ahí.
- **AC-43.13** · Dada su primera visita a la dirección nueva · Cuando ve la pantalla de acceso · Entonces lee «Tu panel estrena dirección. Guárdala en tus favoritos y entra una vez más.»
- **AC-43.14** · Dada la dueña trabajando en la dirección nueva · Cuando Calvin toca Rollback · Entonces sigue trabajando sin volver a entrar; al publicar de nuevo, no queda nada instalado en el panel.
- **AC-43.15** · Dada cualquiera de las dos direcciones · Cuando un script intenta escribir marcado en la página · Entonces el navegador lo rechaza.
- **AC-43.16** · Dado un comensal con una nota que lleva una etiqueta de imagen con código · Cuando la nota sale en su orden, en la app del mesero y en Pedidos del dueño · Entonces se lee tal cual y no se ejecuta nada.
- **AC-43.17** · Dada una violación en el menú de la mesa 7 · Cuando llega el aviso · Entonces trae la regla y el archivo, y no el código de la mesa ni la nota.
- **AC-43.18** · Dado un despliegue a staging · Cuando termina · Entonces la comprobación dice «todo coincide» para las dos direcciones.
- **AC-43.19** · Dada una regla de Cloudflare que cambia una cabecera · Cuando corre la comprobación · Entonces falla y la nombra.
- **AC-43.20** · Dado un permiso de cámara negado · Cuando la dueña toca «Leer con la cámara» · Entonces lee que el navegador la tiene bloqueada, y el campo para escribir el código está ahí. En un iPhone lee que ese navegador no lee códigos con la cámara.

## 6. Los pasos

Todos los nombres suponen un sí a la pregunta 1. El orden importa: **Cloudflare antes que Railway**. Si el panel abriera sin su regla, el servidor contaría a todos sus visitantes como uno solo.

| Etapa | Quién | Empieza cuando | Termina cuando |
|---|---|---|---|
| 6.1 A y B | Calvin | Apruebas la spec | Escribes «A y B listos» |
| 6.2 | Maestra | Lee «A y B listos» | Te escribe «Cloudflare listo» |
| 6.1 C | Calvin | Lees «Cloudflare listo» | Escribes «C listo» |
| Las tareas y la integración | Maestra | — | Te escribe «staging listo» |
| 6.3 | Calvin | Lees «staging listo» | Escribes «6 de 6», o el número que falló |
| Revisar lo que probaste y preparar v0.3.0 | Maestra | Lee «6 de 6» | Te escribe «producción lista» |
| 6.4 | Calvin | Lees «producción lista» | Avisas a los dueños |
| 6.5 | Calvin | Una semana después; la maestra te lo recuerda | Entras otra vez sin problema |

### 6.1 Calvin, desde que apruebes la spec

**A. Firebase** (dos proyectos)
1. Abre [console.firebase.google.com](https://console.firebase.google.com) → **carta-staging**.
2. **Authentication** → pestaña **Settings** → **Authorized domains** → **Add domain**. En el menú nuevo, Authentication está dentro de **Security**.
3. Escribe `panel-staging.carta.cooking` → **Add**. **No borres** los que ya están.
4. Repite en **carta-produccion** con `panel.carta.cooking`.
5. En [console.cloud.google.com](https://console.cloud.google.com), con el mismo proyecto elegido arriba: **APIs & Services → Credentials** → **Browser key** → **Application restrictions**. Si dice **None**, no toques nada. Si dice **Websites**, añade `panel-staging.carta.cooking/*` o `panel.carta.cooking/*`, según el proyecto: sin eso, nadie podría entrar al panel nuevo.
6. Sólo si ya creaste Sentry: proyecto **carta-pwa** → **Settings** → **Security & Privacy** → **Allowed Domains** → añade las dos direcciones nuevas. Sin eso se pierden los errores del panel.

**B. Cloudflare** (dos reglas que ya están en uso: hazlo con los restaurantes cerrados)
1. Zona **carta.cooking** → **Rules** → **Overview** → `borde-staging` → **Edit**.
2. **Edit expression**. Antes de borrar, **copia lo que hay en una nota**: es tu marcha atrás. Luego pega: `(http.host in {"staging.carta.cooking" "panel-staging.carta.cooking"})`
3. No toques el nombre ni el valor de la cabecera: el valor es secreto. No compartas esa pantalla ni le tomes captura. **Save**.
4. Abre `https://staging.carta.cooking/health`. Debe decir `"borde":"vigente"`. Si no, pega la expresión de tu nota, guarda y avisa.
5. Repite en `borde-produccion` con `(http.host in {"carta.cooking" "panel.carta.cooking"})`, y comprueba en `https://carta.cooking/health`.
6. Escribe «A y B listos» a la maestra.

**C. Railway** (después de «Cloudflare listo»)
1. Proyecto **carta** → selector en **staging** → **api** → **Settings** → **Networking** → **+ Custom Domain** → `panel-staging.carta.cooking`, puerto `8000`.
2. **Si no te deja**, mándale a la maestra el texto del aviso. Si a la pregunta 4 dijiste que sí, sube el plan en tu cuenta de Railway y repite el punto 1. Si dijiste que no, detente aquí: ella te propone el segundo servicio.
3. Copia los dos registros (CNAME y TXT) y mándaselos. Ella los crea.
4. Espera la palomita verde. Suele tardar [hasta una hora](https://docs.railway.com/networking/domains/working-with-domains). Si al día siguiente no está, avisa.
5. Abre `https://panel-staging.carta.cooking/health`. Debe decir `"borde":"vigente"`. Si dice otra cosa, avisa y no sigas.
6. **api** → **Variables** → **New Variable** → `DOMINIO_PANEL` = `panel-staging.carta.cooking`, sin `https://` → **Deploy**. La versión de hoy la ignora.
7. Repite **sólo 1 a 5** en **produccion** con `panel.carta.cooking`. Todavía verás la app de hoy en esa dirección. No la uses ni la compartas.
8. Escribe «C listo».

### 6.2 La maestra

- **Antes de «Cloudflare listo»:** añade los nombres nuevos a la regla de tasa (el plan gratuito [admite una sola](https://developers.cloudflare.com/waf/rate-limiting-rules/): se amplía, no se crea otra), a la excepción de `/health` y `/ready`, a las reglas de caché que nombren un host y, si existe, a la regla de SSL limitada por nombre.
- **En el paso C:** crea los registros, el CNAME con proxy y el TXT sin él.
- **Antes de integrar:** comprueba que `DOMINIO_PANEL` esté en staging. `scripts/railway.py` no la puede crear: sólo corrige variables que ya existen.
- **Antes de «staging listo»:** comprueba que `/health` diga `"sitio":"carta"` en una dirección y `"sitio":"panel"` en la otra, corre la comprobación de cabeceras y, si ya hay Sentry, confirma que un error de prueba del panel llega. Si aún no lo hay, queda anotado para cuando exista (`deploy/railway/README.md`, sección L).

### 6.3 Calvin prueba en staging

Ten a mano tu iPhone y un Android con Chrome. Sin Android, haz el punto 3 sólo en el iPhone y escribe «falta la cámara»: no te detiene, la maestra lo anota como pendiente.
1. En el iPhone, abre `staging.carta.cooking/admin`: llegas a `panel-staging.carta.cooking` y lees que el panel estrena dirección.
2. Entra con Google. Sal, y entra con el enlace por correo.
3. La cámara, en los dos sentidos:
   - Entra al panel también en el Android. En el iPhone, abre el enlace del personal de tu restaurante en una pestaña privada: enseña un código. En el Android, **Personal** → **Aparatos autorizados** → léelo con la cámara.
   - En el iPhone, abre esa misma pantalla del panel: dice que ese navegador no lee códigos con la cámara y te deja escribirlo.
4. Deja **Pedidos** abierto. Con el otro teléfono escanea una mesa, dale entrada desde **Pedidos**, pide y confirma: la comanda aparece sola.
5. **Ajustes** → copia el enlace del personal: empieza con `staging.carta.cooking`.
6. En la carta, lo de siempre: menú, orden y cuenta.

Escribe «6 de 6», o el número que falló y lo que viste. No sigas hasta leer «producción lista».

### 6.4 El día de producción

Con los restaurantes cerrados. Si estás dando de alta uno, termínalo antes: un alta a medias se pierde.
1. Railway → **produccion** → **api** → **Variables** → **New Variable** → `DOMINIO_PANEL` = `panel.carta.cooking`, sin `https://` → **Deploy**. Espera a que el despliegue diga **Active**. **Sin esa variable, v0.3.0 no arranca**, y se queda la de hoy.
2. Fusiona el PR de `VERSION` y aprueba el despliegue, como siempre.
3. Espera la prueba de humo, en esa misma pantalla de GitHub. En verde, sigue. **En rojo**, abre el menú de una mesa y tu panel: si alguno no abre, haz *Rollback* (6.6); si los dos abren, no toques nada y mándale a la maestra lo que dice el rojo.
4. Abre `carta.cooking/admin` en tu teléfono. Debes acabar en `panel.carta.cooking`, entrar y ver tu menú.
5. Avisa a cada dueño desde el número que ya conoce: «Tu panel de Carta estrena dirección: panel.carta.cooking. Si abres la de siempre, te lleva sola, y te pide entrar una vez más. Tus QR y tu equipo siguen igual. Carta nunca te va a pedir una contraseña ni que nos mandes o pegues un enlace.»

### 6.5 Una semana después [supuesto: tiempo para descartar una marcha atrás]

En Firebase, en los mismos **Authorized domains**, quita `carta.cooking` (y `staging.carta.cooking` en el otro proyecto). Luego sal del panel y vuelve a entrar, para confirmar que todo sigue bien.

Para qué sirve: mientras la dirección vieja siga en la lista, alguien puede pedir a nombre del dueño un enlace de acceso que abra la carta en vez del panel.

### 6.6 Marcha atrás

| Si falla… | Haz esto | Qué pasa |
|---|---|---|
| 6.1 A o C | Quita lo que añadiste | Nadie lo notó |
| 6.1 B | Pega la expresión de tu nota | Mientras tanto, el servidor contó a todos los visitantes de esa dirección como uno solo |
| v0.3.0 no arranca | Nada: sigue la de hoy. Revisa la variable | Nadie lo notó |
| v0.3.0 arrancó mal, primeras 72 horas | Railway → **Deployments → Rollback**. Después mira que `DOMINIO_PANEL` siga en **Variables** | Vuelve la versión de hoy, en las dos direcciones; quien ya entró en la nueva sigue dentro |
| Lo mismo, pasadas [72 horas](https://docs.railway.com/pricing/plans) | Pídeselo a la maestra: se publica la etiqueta anterior con `deploy.yml` | Igual |
| Lo mismo, después de 6.5 | **Antes de pedirlo**, vuelve a añadir `carta.cooking` en Firebase | Sin eso, los dueños no podrían entrar por la dirección vieja |
| La maestra te dice que la protección contra código bloquea algo por error | En el ambiente que te diga: **api** → **Variables** → `TRUSTED_TYPES` = `informar` → **Deploy** | Deja de bloquear y sigue avisando |

## 7. Amenazas

**Lo que deja de ser posible para un script en la carta** (comprobado en Chromium, §10):

| Ataque | Hoy | Con la spec |
|---|---|---|
| Leer la sesión guardada del dueño | La lee | No encuentra nada |
| Abrir el panel en una ventana y leerlo o manejarlo | Puede | Pierde la ventana |
| Usar la cámara del panel | Permitida | Sin acceso |
| Pedir algo a la API del dueño | Le contesta | La petición falla |
| Cargar código de Google en la carta | Permitido por la política | Bloqueado |

**Lo que sigue siendo posible:**

| Ataque | Qué lo contiene |
|---|---|
| Un texto malicioso guardado (alias, nota, PDF) que llega a una pantalla del panel | La mudanza no ayuda. React lo pinta como texto, y AC-43.15 y AC-43.16 |
| Un script en la carta que actúe como comensal o, en el teléfono de un mesero, como el mesero | `/m` y `/staff` comparten origen (pregunta 2). Trusted Types lo hace más difícil |
| Enlazar el panel, o dibujar uno falso en la carta | No se puede impedir. Un panel falso puede imitar la ventana de Google, o pedir un enlace a nombre del dueño y decirle «pégalo aquí». El «entra una vez más» de la mudanza es el pretexto ideal: por eso el aviso de 6.4 dice qué no pide Carta nunca |
| Cambiar, en el teléfono de un mesero, el código de su aparato por el de otro [razonado, no probado] | El dueño aprobaría un aparato ajeno creyendo que es el que tiene enfrente. Queda el PIN, que ese mismo script puede leer al teclearse. Pesa en la pregunta 2 |
| Poner cookies para todo el dominio, desde la carta **o desde cualquier otro subdominio, staging incluido** | Con muchas, el panel no abre en ese navegador hasta borrarlas (comprobado; hoy pasa igual). Una falsa con el nombre de la línea dejaría Pedidos sin avisos en vivo (comprobado): T-4.38 lo corrige. Las del comensal, el personal y el aparato pueden taparse igual, como hoy [mismo mecanismo, no probado]. Ninguna da acceso |
| Un fallo del servidor | Es un solo proceso. Las credenciales y el aislamiento por restaurante no cambian |
| Una librería maliciosa en el build, una extensión o una cuenta de Google robada | Fuera de esta spec |

**Lente de abuso: quién puede encender cada freno, y a quién deja fuera**

| Freno | Quién lo provoca desde fuera | A quién afecta |
|---|---|---|
| «No existe» en la dirección equivocada | Cualquiera | Sólo a quien pide |
| Nombre de servidor desconocido | Cualquiera, a sí mismo. **El riesgo real es nuestro:** si Railway cambiara el nombre por el camino, todo respondería «no existe» | A todos. Por eso la salud dice en qué dirección está, y se comprueba en staging primero |
| La redirección de la dirección vieja | Cualquiera puede mandar un enlace. El destino es fijo | A nadie. Un enlace de acceso ajeno pide confirmar el correo, igual que hoy |
| Vaciar la sesión vieja | Quien haga que el dueño abra la carta | A nadie: la del panel nuevo está en otra dirección |
| Los avisos de Trusted Types | Cualquiera, desde su navegador, puede llenar la cuota de Sentry. Hoy ya puede, porque la dirección de envío es pública | Al equipo, que dejaría de ver errores reales. Como mucho un aviso por regla y carga |
| La comprobación de cabeceras | Nadie de fuera | A nadie: avisa, no bloquea |

**Un sábado lleno, sin ataque:** no hay topes nuevos ni nada que dependa de cuánta gente hay. La regla de tasa de Cloudflare sigue siendo de 300 peticiones por 10 s y por IP (`deploy/railway/README.md`), ahora sumando las dos direcciones, igual que hoy suman las tres áreas.

## 8. Preguntas abiertas

**[ACLARAR-1] ¿Cómo se llama la dirección?** La dueña la va a dictar por teléfono y a guardar en favoritos.
- **`panel.carta.cooking` (recomendada):** es la palabra que ya usa la app.
- `admin.carta.cooking`: es lo primero que prueba un robot, aunque el nombre no protege de nada.

En staging es `panel-staging.carta.cooking`, no `panel.staging…`: el certificado gratuito de Cloudflare [cubre sólo un nivel](https://developers.cloudflare.com/ssl/edge-certificates/universal-ssl/limitations/).

**[ACLARAR-2] ¿La app de los meseros se queda en `carta.cooking`?** Un mesero abre el menú de una mesa en el teléfono donde trabaja. Un script en ese menú podría atender comandas a su nombre mientras la página esté abierta, o ver el PIN si lo teclea en ese momento. No puede llevarse la sesión, porque las cookies no son visibles para un script, y el PIN sólo sirve en un aparato autorizado. También podría enseñar el código de otro aparato para que el dueño lo apruebe (§7).

- **Se queda, por ahora (recomendada):** moverla obliga a autorizar otra vez todos los aparatos y pide un tercer dominio. El diseño lo admite después sin rehacerlo.
- Se muda también antes de v0.3.0: una tarea más y otro día de cambio, esta vez para los meseros.

**[ACLARAR-3] ¿Cambio `deploy.yml`?** Es el archivo que publica a producción, y sólo se toca con tu sí. Propuesta, **sin aplicar**, para el trabajo `humo`:

```yaml
      - name: Cabeceras y reparto de las dos direcciones
        run: |
          if [ ! -f scripts/comprobar_cabeceras.py ]; then
            echo "Etiqueta anterior a esta comprobación: sólo la prueba de humo."
          else
            python3 scripts/comprobar_cabeceras.py \
              --carta https://carta.cooking --panel https://panel.carta.cooking
          fi
```

Además, `humo` descarga el código de la etiqueta que se publica, y por eso pasa a depender también de `verificar`. Así, volver a una etiqueta anterior no da un rojo falso.
- **Sí (recomendada):** cada versión se revisa sola en producción.
- No: la corre la maestra a mano. Un olvido no se nota.

**[ACLARAR-4] ¿Y si Railway no admite el segundo dominio?** El plan Hobby [permite dos por servicio](https://docs.railway.com/networking/domains/working-with-domains), y la documentación no dice si cuenta por separado staging y producción. Lo sabrás en el paso C.
- **Subir a Pro (recomendada, sólo si hace falta):** [20 USD al mes con 20 de uso incluidos](https://docs.railway.com/pricing/plans), contra 5 con 5. Con el consumo estimado al arrancar, de 5 a 10 USD (`docs/plan/06_Hosting.md`), son de 10 a 15 USD más. Desde 20 USD de uso cuestan lo mismo.
- Un segundo servicio en Hobby: unos 1.8 USD al mes de memoria [cálculo en el ADR-023], a cambio de dos despliegues que mantener iguales.

### Datos por conseguir

| Dato | Cómo se consigue |
|---|---|
| Si el tope de dominios de Hobby cuenta por *environment* | Paso C.1 en staging |
| Si Railway conserva el nombre con que llega la petición | `/health` en las dos direcciones de staging, antes de tocar producción |
| La ventana de Google con una cuenta real, con la política nueva | 6.3, punto 2 |
| Si *Allowed Domains* de Sentry cubre subdominios: la documentación no lo dice | Se añaden las dos direcciones y se manda un error de prueba (6.2) |
| Trusted Types en Safari y Firefox: aquí sólo hay Chromium | El iPhone de Calvin en 6.3; WebKit, si sale D14 |
| Cuánto vive un enlace de acceso por correo: Firebase no lo documenta | No detiene nada: la redirección no caduca |

## 9. Tareas propuestas

IDs provisionales. **T-4.38, T-4.39 y T-4.40 entran juntas a `master`**: por separado, el panel o la CI se quedan rotos.

```mermaid
flowchart LR
    A[T-4.38 El servidor reparte] --> I{Juntas a master}
    B[T-4.39 La entrada del panel] --> I
    C[T-4.40 Guiones y CI] --> I
    I --> D[T-4.41 XSS y Trusted Types]
    I --> E[T-4.42 Comprobar cabeceras]
    D --> V[v0.3.0]
    E --> V
```

### T-4.38 — Cada dirección sirve sólo lo suyo (servidor)
**Depende de:** esta spec aprobada · **Carriles:** I (`app/core/`, `deploy/`), A (`app/api/admin/`) · **Modelo:** Opus `xhigh` (decisión 10: seguridad; un error deja todo en 404 o abre el panel) · **Cuándo:** antes de v0.3.0
**Criterios:** AC-43.1 a AC-43.5, AC-43.7, AC-43.9, AC-43.10, AC-43.11
**Entregable:**
1. `DOMINIO_PANEL` en `Settings`, validada como `DOMINIO`. En desarrollo, `panel.localhost`; en pruebas, dos nombres propios. **El filtro está encendido en todos los entornos.**
2. La tabla y el filtro del ADR-023 §2. La prueba recorre las rutas de la aplicación y los archivos de la raíz del build, **`/index.html` incluido**: sin él, el worker de los comensales no se instala.
3. `RespaldoSpa` entrega `panel.html` a toda ruta de `/admin` en el panel; hoy sólo conoce `index.html`, también para el tipo de contenido y la marca de la cámara (`app/core/estaticos.py`). Con prueba del build sin `panel.html`.
4. Cabeceras y CSP por dirección (ADR §5), también en el 500, sin Trusted Types todavía. `/health` con `sitio`.
5. La redirección 302 y el 410 `PANEL_EN_OTRA_DIRECCION`, los dos con `no-store`.
6. El enlace del personal en la respuesta del restaurante, desde `enlaces.py`.
7. La línea del panel prueba todas las cookies con su nombre y acepta la que valide (ADR §3).
8. El cliente de `tests/conftest.py` elige el nombre por el prefijo de la ruta: 40 archivos de prueba llaman a `/api/v1/admin` [contados con `grep`].
9. La guía (`deploy/railway/README.md`; `deploy/README.md` §4 con el paso de Firebase y la variable tras un *Rollback*; `deploy/vps/` con sus dos nombres), y `DOMINIO_PANEL` en las variables que `scripts/railway.py` vigila.

**Límites:** ninguna credencial cambia de forma, vida ni `Path`. `X-Forwarded-Host` no se lee.
**Verificar:** `uv run pytest tests/unit/test_sitios.py tests/integration/test_sitios.py tests/integration/test_seguridad_headers.py`; mutaciones: quitar una fila de la tabla, aceptar un nombre con punto final o repetido, y cambiar 302 por 301; puerta de calidad.
**Marcha atrás:** revertir el PR de las tres.

### T-4.39 — La entrada propia del panel (frontend)
**Depende de:** el contrato de T-4.38 (puntos 5 y 6) · **Carriles:** C, y `frontend/src/{App,main}.tsx`, `src/pwa/`, `vite.config.ts` · **Modelo:** Sonnet `high` · **Cuándo:** antes de v0.3.0
**Criterios:** AC-43.8, AC-43.9, AC-43.12, AC-43.13, AC-43.14, AC-43.20
**Entregable:**
1. `panel.html` y su entrada: sin manifiesto, sin registrar el worker y quitando el que encuentre. `App.tsx` pierde `/admin`; `admin` sale de `RUTAS_SPA`.
2. La limpieza de la sesión vieja al arrancar la carta: vaciar el almacén de Firebase, nunca borrar la base (se bloquea con otra pestaña abierta), sin esperarla para pintar y sin crear la base donde no existe.
3. El aviso en la pantalla de acceso, una versión.
4. El motivo cuando la cámara falta: permiso negado, sin cámara o navegador sin lector (Safari de iPhone [no lo trae activado](https://caniuse.com/mdn-api_barcodedetector)).
5. `entornoDe` (`observabilidad/limpieza.ts`) reconoce `panel-staging.`: hoy lo tomaría por producción.
6. `npm run dev` con `localhost:5173` y `panel.localhost:5173`; Vite [admite `.localhost` por omisión](https://vite.dev/config/server-options.html), pero el proxy de `/api` escrito como texto cambia el `Host` por el del destino, y el filtro contestaría 410 a todo el panel: pasa a `{ target, changeOrigin: false }`.
7. `presupuesto.mjs` para las dos entradas. En el prototipo la carta pasó de 2 a 7 archivos iniciales: hay que juntarlos o medir otra vez AC-01.1.

**Verificar:** `npm --prefix frontend test && npm --prefix frontend run build && node frontend/scripts/presupuesto.mjs`; `node frontend/scripts/verificar-pwa.mjs`.
**Marcha atrás:** con T-4.38.

### T-4.40 — Los guiones y la CI con dos direcciones
**Depende de:** las ramas de T-4.38 y T-4.39 · **Carriles:** I (`frontend/scripts/`, `scripts/`, `.github/workflows/ci.yml`) · **Modelo:** Sonnet `high` · **Cuándo:** antes de v0.3.0
**Criterios:** AC-43.6, AC-43.8, AC-43.10, AC-43.12, AC-43.14
**Entregable:**
1. `comun.mjs` con las dos direcciones. Node no resuelve `panel.localhost`: se llama a `127.0.0.1` con el `Host` escrito.
2. `verificar-panel.mjs`: los ataques de §7, la cookie falsa con `Path=/`, la mudanza con el worker de v0.2.0 instalado, la red lenta y la marcha atrás. La CI trae la etiqueta `v0.2.0` como ya trae `v0.1.0` y construye su frontend. **Con dos nombres del mismo sitio y HTTPS** (certificado desechable y `--host-resolver-rules`), porque `localhost` y `panel.localhost` son sitios distintos para el navegador.
3. `verificar-camara.mjs` contra el panel, también al recargar con 304.
4. `verificar-pwa.mjs` con el filtro encendido: el worker se instala y el menú abre sin red.
5. `probar_contrato.py`, `capturas-*.mjs` y `pruebas/carga/` al día.

**Verificar:** `node frontend/scripts/verificar-todo.mjs`; cada comprobación nueva en rojo con una mutación (skill `/pruebas`).
**Marcha atrás:** con T-4.38.

### T-4.41 — Revisión de XSS y Trusted Types (C6.1)
**Depende de:** las tres anteriores, integradas · **Carriles:** I, C y E · **Modelo:** Opus `xhigh` (seguridad) · **Cuándo:** antes de v0.3.0 y de la prueba de teléfonos
**Criterios:** AC-43.15, AC-43.16, AC-43.17
**Entregable:**
1. Revisión escrita en `docs/plan/seguridad/`: cada sitio donde entra texto de una persona o de un PDF, y cada pantalla que lo pinta, con las URL (logo, fotos, enlaces).
2. Prueba que falla si aparece una función que convierte texto en página.
3. La política `carta` para registrar el worker, y las políticas del ADR §5. `TRUSTED_TYPES` con `exigir`, `informar` y `apagado`; la comprobación de cabeceras avisa si producción no exige.
4. Los avisos por Sentry, sin dirección, sin texto, y uno por regla y carga. En staging se provoca uno en cada dirección y se confirma que llega: sin eso, «cero avisos» no dice nada.
5. Un guion que guarda textos maliciosos en todos los campos y visita todas las pantallas con la política exigida.

**Verificar:** el guion nuevo y `verificar-todo.mjs` con `TRUSTED_TYPES=exigir`, sin avisos; una mutación con `innerHTML` los pone en rojo.
**Marcha atrás:** `TRUSTED_TYPES=informar`, sin código.

### T-4.42 — Las cabeceras, comprobadas tras cada despliegue (C6.4)
**Depende de:** T-4.38 a T-4.40, integradas; `deploy.yml`, del sí a ACLARAR-3 · **Carriles:** I · **Modelo:** Sonnet `high` · **Cuándo:** antes de v0.3.0
**Criterios:** AC-43.18, AC-43.19
**Entregable:** `scripts/comprobar_cabeceras.py`, sólo con la biblioteca estándar y con su propia tabla:
- **tipos de respuesta:** documento, estático, archivo suelto, API privada, error 404 y redirección;
- **reparto:** la API del dueño en la carta, la del comensal en el panel, `/index.html` en la carta y `panel.html` en ninguna;
- **dónde:** en la CI contra el servidor local, en `/desplegar` para staging y, con el sí, en `deploy.yml`.

El 500 no se puede provocar en un sitio publicado: lo cubre la prueba de T-4.38.

**Verificar:** en verde contra el servidor local; en rojo con cada cabecera cambiada en un proxy de prueba.
**Marcha atrás:** quitar el paso; no toca la aplicación.

## 10. Qué se comprobó, y cómo

22 de diciembre de 2026, con guiones fuera del repositorio: el build de `313c60d` con una configuración de Firebase de mentira, uvicorn con dos workers y la semilla, y un proxy HTTPS local que hacía de `carta.test` y `panel.carta.test` con el filtro y las cabeceras propuestas. Navegador: el Chromium del entorno.

| Se probó | Se vio |
|---|---|
| Script en la carta, hoy | Lee el token de renovación; abre `/admin/personal`, lee su texto y la cámara está permitida; la API le contesta (401 con un token inventado) |
| Lo mismo con dos direcciones | No hay sesión que leer; la ventana le consta como cerrada; la petición falla |
| Lo mismo sin `Cross-Origin-Opener-Policy` | Tampoco lee nada, pero conserva la ventana (y con ella, según la norma, podría llevarla a otra página) |
| Marcador y enlace de correo viejos, con el worker de hoy instalado | Llegan al panel nuevo con su consulta y su fragmento; el enlace pide confirmar el correo |
| Marcador viejo con la red a 4.5 s | El worker enseña a los 3 s el panel viejo, que dice la dirección nueva |
| Marcador viejo sin red | «No pudimos cargar tu panel» |
| Pestaña vieja | Menú, Mesas y Personal dicen la dirección nueva. Pedidos sólo dice «Reintentando…» (v0.2.0 no trae esa pantalla) |
| Borrar la base de Firebase con una pestaña vieja abierta | Se queda bloqueado. Vaciar el almacén tarda 2 ms, y quien lea en ese instante encuentra cero sesiones |
| Marcha atrás | El panel sigue abierto en su dirección; la versión vieja instala ahí su worker, y la entrada nueva lo quita |
| Pedidos en vivo en la segunda dirección | El canje y la línea funcionan; la cookie es sólo del panel |
| Cookie de línea falsa para todo el dominio, con `Path=/` | Pedidos se queda sin línea, también después de canjear otra vez. Con el arreglo de T-4.38 puesto en la copia, la línea abre |
| `/index.html` negado en la carta | El worker no se instala (0 registros); servido, se activa |
| 60 cookies de 3.9 KB puestas desde la carta | El panel no abre en ese navegador |
| Trusted Types en modo informe | En la carta, el personal y cinco pantallas del panel sólo avisa el registro del worker. El botón de Google pide tres políticas |
| Trusted Types exigido, con esas tres | La ventana de Google se abre y conserva su vínculo con el panel (con un Firebase simulado y el cargador real de Google) |
| Trusted Types exigido, con Sentry cargado (DSN de mentira) y con el worker en la carta | Ningún aviso en las dos direcciones; el error de prueba sale hacia Sentry; el worker se activa y la carta abre sin red igual que hoy |
| Build con dos entradas | Carta 117.8 KB gzip (hoy 114.4), panel 63.1 KB; nada del panel en la precarga |

La mudanza y la marcha atrás se probaron con `313c60d` haciendo de versión vieja. v0.2.0, la de producción, tiene el mismo acceso y el mismo worker (`git diff` sin cambios en `admin/acceso`, `sw.ts` y `pwa/`); T-4.40 lo repite con su etiqueta.

**No se probó:** Google con una cuenta real, Safari ni Firefox, ni nada en Railway, Cloudflare, Firebase o Sentry.

Tres lecturas independientes revisaron el borrador: dos sólo con §0 y §6, como las leería Calvin, y una intentando romper el diseño contra el código. De ésta salieron `/index.html`, la cookie con `Path=/`, `panel.html` sin quien lo entregue, las listas de Sentry y de la llave de Firebase, y el proxy de desarrollo.

## 11. Fuera de alcance

- Mover la app del personal (ACLARAR-2).
- Instalar el panel como app en la pantalla de inicio. Hoy tampoco abre el panel: el icono abre la portada de la carta (`manifest.webmanifest`).
- Separar el servidor en dos procesos o dos bases.
- Los puntos 2, 3 y 5 de C6, que son tareas propias.

## 12. Impacto en el plan (propuesta)

Cuando Calvin apruebe: US-43 y sus criterios en 01 §6; 02 §11 y §12; las cinco tareas en 04 §8; `docs/legal/inventario-de-datos.md` (dónde vive la sesión del dueño); el mapa de arquitectura (borde y PWA); los índices de specs y de ADR; y la línea de estado del ADR-016.

## 13. Lecturas que Calvin aprueba al fusionar

1. «Ninguna otra página puede abrirlo» se lee como «ninguna puede verlo, manejarlo ni leer lo que guarda».
2. Los dueños entran una vez más, sin versión de gracia en la que el panel funcione en las dos direcciones.
3. La dirección vieja redirige sin fecha de retiro.
4. Trusted Types se exige en las dos direcciones desde v0.3.0, con una variable para bajarlo a «sólo avisar».
5. Los dos pendientes de T-4.17 quedan así: la prueba de la cámara al recargar (304) va en T-4.40, y el plazo de 3 s del worker ya no aplica, porque el panel no tiene; que la pantalla diga por qué falta la cámara va en T-4.39.
6. Una comprobación de cabeceras en rojo avisa y no deshace el despliegue: la marcha atrás la decide Calvin.
