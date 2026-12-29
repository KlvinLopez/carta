# Inventario de datos personales de Carta v1

> **De aquí sale cada afirmación sobre datos** de los avisos, los términos y el acuerdo ([LEEME](LEEME.md)). No es asesoría legal: lo escribió un agente de desarrollo a partir del código y los documentos del repositorio, y nadie de legal lo ha revisado. **Al día el 26 de diciembre de 2026** (T-4.101).
>
> **El repositorio es público.** Aquí no hay nombres, domicilios, correos ni teléfonos de personas: el responsable va como `[NOMBRE DEL RESPONSABLE]` y `[DOMICILIO]`. El único correo es el de Carta, `hola@carta.cooking`.
>
> **Cómo leerlo.** Cada fila cita el archivo que la sostiene. Lo que **no** está en el repositorio se marca **[supuesto]**. Lo que falta saber está al final.

---

## 1. Resumen en diez líneas

1. Carta es una aplicación web (PWA) con tres audiencias: el **comensal** (anónimo, sin cuenta), el **personal** (mesero o capitán, con PIN en un aparato autorizado) y el **operador** (dueño o gerente, con cuenta de Google o enlace por correo).
2. **El servidor no guarda nada que identifique al comensal** más allá de un alias que él mismo escribe y de lo que pide (CLAUDE.md, regla dura 10; [02 §12](../plan/02_Arquitectura_v1.md)). Los filtros de alérgenos y la propina por defecto viven sólo en su teléfono.
3. Hay **un campo de texto libre del comensal** que sí llega al servidor y puede contener datos de salud sin que Carta lo pida: la nota al platillo de hasta 140 caracteres (`item_orden.notas`). Se vacía sola a los 30 días (T-4.108). Ver §3.2 y el punto 2 de la [hoja para quien revise](hoja-para-revisar.md).
4. Del **personal** se guarda nombre, rol y el PIN **sólo como hash Argon2id** (regla dura 11).
5. Del **operador** se guarda un identificador de Firebase, el proveedor de acceso y un nombre para mostrar; el correo vive en Firebase (Google), no en la base de Carta (§4.3).
6. Del **restaurante** (persona moral o física) se guardan datos de contacto del negocio y su carta.
7. Los **terceros** que tratan datos son: Railway, Cloudflare, Google (Firebase), Anthropic, Sentry y, si alguien activa los avisos, el servicio de avisos de su navegador (§5).
8. La **IP** nunca se guarda en claro en la base. La analítica no guarda ni la IP ni su huella desde T-4.28 ([ADR-022](../mvp/adr/ADR-022-analitica-por-visita.md)): la migración `0014` vació las de `evento_analitica.ip_hash` y un disparador deja vacía cualquiera nueva; los respaldos anteriores a la `0014` las conservan hasta que caducan (30 días, §5). Quedan huellas de IP con sal diaria fuera de la analítica (`codigo_aparato.ip_hash`, `aparato_personal.red_hash`). Sí aparece en los registros del borde (Cloudflare, hasta 31 días; §6).
9. El **historial** de sesiones, órdenes y comandas se conserva 24 meses en la v1 ([03 §7](../plan/03_Datos_v1.md), [ADR-020](../mvp/adr/ADR-020-historial-del-plan-gratuito.md)); todavía **no hay código de purga**. Lo que dice quién es una persona se quita antes si lo pide, cuando el restaurante libera su mesa: qué, tabla por tabla, está en [03 §5.2](../plan/03_Datos_v1.md), y cómo, en [05 §11](../plan/05_Operacion.md).
10. **La baja de un restaurante no borra nada** (T-4.47, [ADR-024](../mvp/adr/ADR-024-baja-de-un-restaurante.md)): lo apaga (`activo = false`, regla dura 9), y su dueño lo puede volver a abrir. `baja_restaurante` guarda sólo ids y horas. El borrado es la segunda mitad de la tarjeta E2 del registro; ver el punto 6 de la [hoja](hoja-para-revisar.md).

---

## 2. Roles de las personas

| Rol | Quién es | Cómo entra | Qué ve de los demás |
|---|---|---|---|
| **Comensal** | Persona que come en una mesa; anónima | Escanea el QR de la mesa; recibe una cookie de invitado (`carta_invitado`) | Los alias y lo pedido por los demás de **su** mesa |
| **Personal** | Mesero o capitán de un restaurante | Elige su nombre y escribe un PIN de 4 a 6 dígitos, desde un aparato que el dueño autorizó (ADR-019) | Las mesas de **su** restaurante: alias, orden, cuenta, propina declarada |
| **Operador** | Dueño (`propietario`) o gerente | Firebase (Google o enlace por correo) | Todo lo de **su** restaurante: menú, mesas, personal, pedidos en vivo, aparatos |
| **Carta** (quien opera el servicio) | `[NOMBRE DEL RESPONSABLE]` | Acceso a la base y a los registros | Todo, en principio. Es responsable de los datos del comensal y del dueño, y encargada de los del personal ([hoja](hoja-para-revisar.md), punto 1) |

Fuente: CLAUDE.md («Qué es Carta v1» y «Arquitectura en 10 líneas»); [ADR-013](../mvp/adr/ADR-013-personal-con-pin.md); [ADR-019](../mvp/adr/ADR-019-aparatos-del-personal.md).

---

## 3. Datos del comensal

### 3.1 Lo que se guarda en el servidor

| Dato | Tabla / lugar | Para qué | Cuánto tiempo | Fuente en el repositorio |
|---|---|---|---|---|
| **Alias** (texto libre que escribe el comensal; por defecto «Comensal N»; pasa por una lista de bloqueo de palabras) | `miembro_sesion.alias`; `solicitud_entrada.alias` (sólo las filas de antes de T-4.22: desde la Spec 004 ya no se piden solicitudes de entrada) | Que los de la mesa se distingan y que el personal sepa a quién atiende | Sesión y orden: 24 meses ([03 §7](../plan/03_Datos_v1.md)), o antes si la persona lo pide. Solicitud de entrada: 24 h tras vencer | `app/db/models.py` (`MiembroSesion`, `SolicitudEntrada`); `app/services/sesion.py` (`alias_permitido`) |
| **Color de avatar** | `miembro_sesion.color_avatar` | Pintar la avatar | Igual que la sesión | `app/db/models.py` |
| **Lo que pide** (platillo, cantidad, precio congelado, estado, a qué hora llegó cada platillo a su orden y a qué hora la confirmó; lo que armó antes de unirse llega al unirse) | `orden_personal`, `item_orden`, `comanda`, `comanda_orden`, `reparto_cargo`, `movimiento_cargo` | Que el mesero reciba la comanda y se arme la cuenta. La hora de cada platillo, para enseñarlos en el orden en que se pidieron | 24 meses desde el `fin` de la sesión o, sin `fin`, desde su última acción ([03 §7](../plan/03_Datos_v1.md), ADR-020 punto 3) | `app/db/models.py`; 03 §2.4 y §3 |
| **Nota para la cocina** (texto libre, ≤ 140 caracteres) | `item_orden.notas` | Indicaciones de preparación | **30 días** desde que se confirmó el pedido o, si nadie lo confirmó, desde que la persona se fue o dejó su cuenta en la mesa ([03 §7](../plan/03_Datos_v1.md)); antes, si lo pide. Después el pedido se queda sin su nota | `app/db/models.py` (`ck_item_orden_notas`); `app/services/derechos.py` (`DIAS_DE_NOTAS`); [ADR-026](../mvp/adr/ADR-026-una-nota-se-vacia-nunca-se-escribe.md) |
| **Propina declarada** (monto en centavos que el comensal elige al cerrar su cuenta) | `miembro_sesion.propina_centavos` | Calcular «lo que hay que cobrar» y anotar la propina a quien valida el pago (US-37). **Carta no cobra, custodia ni reparte propinas** | Igual que la orden | `app/db/models.py`; [01 §4](../plan/01_Alcance_v1.md) |
| **Marcas del ciclo** (cuándo cerró su cuenta, cuándo avisó «ya pagué», cuándo se validó su pago, y qué persona del personal lo hizo) | `miembro_sesion.*_en`, `marca_ciclo` | Llevar la mesa de punta a punta y poder explicar qué pasó | Igual que la sesión | `app/db/models.py`; `app/services/marcas.py` |
| **Llamadas al mesero** (hora y mesa; sin texto libre) | `llamada_mesero` | Atender la solicitud | Sin regla escrita en 03 §7 **[supuesto: igual que la sesión]** | `app/db/models.py` |
| **Cómo entró y cuánto miró el menú**: con las cifras, con el QR o sin llave (variante cómoda), y sólo de quien abre la mesa, los minutos que su teléfono dice que miró el menú (0 a 120; no se mandan con «Contar cómo uso el menú» apagado, sección 3.4) | `miembro_sesion.via_entrada`, `miembro_sesion.minutos_menu` | Medir si la entrada con llave funciona (AC-42.23, AC-42.24) | Igual que la sesión | `app/db/models.py`; `app/services/entrada.py` (`_minutos_menu`) |
| **Avisos de «No lo conozco»**: qué lugar de la mesa no reconoce a cuál y a qué hora | `duda_mesa` | Que el personal o la mesa saque a quien no es de ahí | Igual que la sesión | `app/db/models.py` (`DudaMesa`); [03 §7](../plan/03_Datos_v1.md) |
| **Llave que da un comensal**: qué lugar de la mesa la dio, el HMAC de las cifras y el SHA-256 del secreto del QR | `llave_mesa.miembro_id`, `llave_mesa` | Que un compañero entre a la mesa | Sin purga [supuesto de [03 §7](../plan/03_Datos_v1.md)] | `app/db/models.py` (`LlaveMesa`) |
| **Llave de idempotencia** (SHA-256 de la cabecera que manda el teléfono, más la respuesta guardada) | `clave_idempotencia` | Que repetir un envío no duplique una orden y que, al cambiarse de mesa, una respuesta perdida no deje a la persona sin lugar (una fila une su lugar de antes con el nuevo, sólo con ids) | 24 h, también si nadie vuelve a usar el restaurante; la fila que une los dos lugares se vacía antes, en cuanto el teléfono lee la mesa nueva: queda sólo que ese lugar de antes se cambió, no a cuál | [03 §2.3 y §7](../plan/03_Datos_v1.md) |
| **Analítica de uso** (desde T-4.28, [ADR-022](../mvp/adr/ADR-022-analitica-por-visita.md)): **la visita**, una fila por miembro y día del restaurante con cuántas veces abrió el menú, abrió un platillo, buscó y filtró (**sin** el término buscado, los filtros elegidos ni la hora), y **el conteo** de cuántas veces se abrió cada platillo ese día. **La visita queda ligada al miembro y, por él, a su alias** (`miembro_sesion`), y cae con él. Para no contar dos veces un envío repetido se guarda 24 h el id al azar de cada lote, con el miembro que lo mandó y la hora en que llegó (`lote_analitica`, sin los eventos). `evento_analitica` (una fila por evento, con `mesa_id`, `sesion_id`, `miembro_id`, `platillo_id` y la hora) ya no se escribe; sus filas se quedan hasta que una migración retire la tabla. Con «Contar cómo uso el menú» apagado (sección 3.4) el teléfono no manda nada de esto (T-4.109) | `visita_analitica`, `conteo_platillo_dia`, `lote_analitica`; `evento_analitica` (sólo filas viejas) | Medir uso del piloto (US-24) | La visita y el conteo, 24 meses desde su día, o antes la visita si la persona pide que no la contemos (`scripts/derechos.py`, AC-48.13); el día es el de la zona del restaurante; los lotes, 24 h; las dos purgas corren en `sesion.TrabajoPeriodico` ([03 §7](../plan/03_Datos_v1.md)). Las filas viejas de `evento_analitica`, hasta su retiro (sin purga propia) | `app/services/analitica.py`; `app/schemas/eventos.py` |
| **Huella de IP** (`ip_hash`: HMAC-SHA256 de la IP con una sal que cambia cada día UTC y se deriva de `SECRET_KEY`). **Ya no está en la analítica** (T-4.28): la migración `0014` vació `evento_analitica.ip_hash` reescribiendo la tabla (sin copias viejas de la fila en el disco de la base) y `tr_evento_analitica_sin_ip` deja vacía la que escriba el código de antes durante un despliegue. **Los respaldos hechos antes de aplicar la `0014` la conservan hasta que caducan: 30 días** (ciclo de vida del bucket, [03 §7](../plan/03_Datos_v1.md)) | ninguna tabla de analítica (sí en los respaldos anteriores a la `0014`, hasta 30 días) | — | — | `migrations/versions/0014_analitica_en_dos_tablas.py` |
| **Familia de navegador** (valor de una lista cerrada de 15; nunca el *user agent* completo): la primera del día de cada visita | `visita_analitica.familia_navegador` (y `evento_analitica.user_agent_fam`, sólo filas viejas) | Saber qué navegadores usan | La de la visita, 24 meses | `app/services/analitica.py` (`FAMILIAS`) |
| **Cookies** (cinco; todas del propio sitio, `HttpOnly`, `Secure`) | navegador | Cookie por cookie, con su duración, `Path` y `SameSite`: tabla de §3.3 | Ver §3.3 | `app/core/seguridad.py`; ADR-017 punto 4 |

### 3.2 Lo que **sí** puede llegar al servidor sin que Carta lo pida

- **Notas para la cocina y alias en texto libre.** El comensal puede escribir «alérgico a las nueces» o su nombre completo. Carta no pide ese dato ni lo busca, pero **queda guardado**: la nota, 30 días; el alias, 24 meses junto con la orden. Lo ven el personal y, mientras se arma la orden, las demás personas de la mesa (decisión de Calvin del 23 de diciembre de 2026, B27; la app lo dice junto al campo: T-4.65). Es el hueco más claro entre «Carta no guarda datos sensibles» y lo que el código permite: punto 2 de la [hoja](hoja-para-revisar.md).
- **Orden de un comensal que se queda sin nombre real**: si el alias es «Comensal 3», el dato sigue siendo una persona identificable **para el restaurante** (la ve en la mesa) aunque no lo sea para Carta. Ver el punto 1 de la [hoja](hoja-para-revisar.md).

### 3.3 Cookies que pone Carta

Todas las pone `app/core/seguridad.py` con `Secure` y `HttpOnly`, y son del propio sitio. Ninguna es de publicidad ni de terceros.

| Cookie | La recibe | Duración (`max_age`) | `Path` | `SameSite` | Para qué |
|---|---|---|---|---|---|
| `carta_invitado` | Comensal | 24 h sin usarse + 5 min de margen del pase, más 7 días para que `entrar` lea un pase caducado (`CONSERVAR_PASE_CADUCADO`); se renueva al usarla | `/api/v1/p` | `Lax` | Pase JWT del comensal: su lugar en la mesa |
| `carta_personal` | Mesero o capitán | 12 h | `/api/v1/op` | `Lax` | Sesión de la persona tras el PIN |
| `carta_aparato` | Aparato del personal autorizado | 400 días en el navegador; el servidor la vence a los 3 días sin uso | `/api/v1/op` | `Strict` | Credencial opaca del aparato (la base guarda su SHA-256) |
| `carta_aparato_codigo` | Aparato que pide autorización | 20 min | `/api/v1/op` | `Strict` | Espera del código de un solo uso |
| `carta_linea_panel` | Operador (dueño) | 30 min | `/api/v1/admin/eventos/<id del restaurante>` | `Strict` | Pase de la línea de avisos del panel |

(Valores de `RUTA_COOKIE_*`, `VIDA_COOKIE_*`, `VIGENCIA_PERSONAL`, `VIDA_PASE_LINEA` y `samesite=` del archivo, leídos el 18 de diciembre de 2026.) `carta_renovar_invitado` que aparece en el código **no es una cookie**: es una marca interna de la petición (`app/core/seguridad.py`, `_RENOVAR`).

En el teléfono del personal, además de sus cookies, queda `carta:personal:v1` (`localStorage`): el `slug` del restaurante y la hora en que se entró con PIN en ese aparato, para abrir el piso sin preguntar de más; nunca quién ni el PIN, y no autoriza nada. Deja de usarse a las 12 h y se borra al salir o cuando el servidor la contradice (`frontend/src/personal/entradaEnEsteTelefono.ts`, T-4.69).

### 3.4 Lo que se guarda **sólo en el teléfono** del comensal

| Dato | Clave | Contenido | Fuente |
|---|---|---|---|
| Filtros de alérgenos y etiquetas | `carta:filtros:v1` | Qué alérgenos quiere evitar y qué etiquetas pide (**dato de salud potencial; nunca sale del teléfono**). Sin caducidad; se borra al quitar todos los filtros | `frontend/src/comensal/menu/filtros.ts`; regla dura 10 |
| Propina por defecto | `carta:propina:v1` | Porcentaje elegido. Sin caducidad | `frontend/src/comensal/cuenta/propina.ts` |
| «Contar cómo uso el menú» (sólo si la persona toca el interruptor de «Mis ajustes»; viene encendido). Hoy apaga sólo el conteo del menú; **con T-4.119, que todavía no existe,** apaga también el de la red del local, y cambia de nombre | `carta:conteo:v1` | Si se cuenta, cuántas veces se ha apagado (para que otra pestaña tire lo que tenía sin mandar) y cuándo se volvió a encender; nada de la persona ni del restaurante. Vale en cualquier restaurante. Sin caducidad | `frontend/src/comensal/analitica/preferencia.ts` |
| Espejo de la sesión | `carta:invitado:v1` | Ids opacos del comensal y de la sesión de la mesa, `slug` público del restaurante y huella de la mesa (nunca su código); sin alias. Sin caducidad; se borra al salir de la mesa, al cerrarse o perder el lugar, o si el código ya no vale | `frontend/src/comensal/entrada/espejo.ts` |
| Lo armado antes de unirse | `carta:armado:v1` | `slug` público del restaurante; huella de la última mesa escaneada (nunca su código); hora en que empezó a mirar el menú; hora del último guardado y, si armó algo, su orden (platillos, cantidades, precios del menú y **nota para la cocina**, texto libre que puede decir una alergia). Una sola por teléfono. Deja de usarse a las 12 h y se borra físicamente cuando algo vuelve a leerla. Al unirse a la mesa se quitan la orden y la hora de inicio | `frontend/src/comensal/armado/` |
| Orden en armado, ya en la mesa | `carta:orden:v1:<sesión>` | Lo que arma con sus notas (desde T-4.97, también la que está a medio escribir). 12 h de caducidad; se borra al confirmar, al salir y al cerrarse la mesa. Si la app estaba cerrada entonces, se borra al volver a abrir Carta en ese navegador: lo vencido siempre, y la de esa misma mesa en cuanto se sabe que ya no se está en ella | `frontend/src/comensal/orden/almacenOrden.ts` |
| Cierre de cuenta ya visto | `carta:cierre:v1:<sesión>` | A qué hora cerró el personal la cuenta, si la persona ya lo vio, si algo quedó sin pedir y cuándo se guardó; sin nombres, alias ni código de mesa. Se borra al cerrarse la mesa con la app abierta, al entrar a otra mesa o al leerse pasadas 24 h; si no se vuelve a abrir Carta en ese navegador, se queda | `frontend/src/comensal/cuenta/almacenCierre.ts` |
| Espera para volver a llamar | `carta:llamada:v1:<sesión>` (en `sessionStorage`: se va al cerrar la pestaña) | Hasta cuándo no se puede volver a llamar al mesero | `frontend/src/comensal/orden/useOrden.ts` |
| Qué versión del aviso de privacidad ya se le enseñó (**todavía no se guarda: T-4.114**) | la pone T-4.114 | Un número de versión; nada de la persona ni del restaurante | [ADR-027](../mvp/adr/ADR-027-los-textos-legales.md) §4 |
| Marca de recarga | `carta:recargado:<huella de la dirección>` (en `sessionStorage`) | La hora de la recarga, para recargar una sola vez por dirección; la clave no lleva la dirección ni el código de la mesa | `frontend/src/recarga.ts` |

Además, el *service worker* guarda una copia del **menú público** del restaurante (12 h, 20 menús como máximo; sin el código de mesa en ninguna clave) para que funcione sin red (`frontend/src/sw.ts`, ADR-016).

### 3.5 Lo que **no** se guarda del comensal (regla dura 10)

Nombre real obligatorio, correo, teléfono, cuenta, perfil, historial entre visitas o entre restaurantes, filtros de alérgenos, el término que buscó, qué filtros usó, IP en claro, *user agent* completo, identificadores publicitarios, ubicación, datos de pago (Carta no cobra), dirección ni edad. El comensal **no tiene cuenta** (CLAUDE.md, «Qué NO construir»). Un comensal que vuelve en otra visita **no se reconoce**: el pase caduca a las 24 h sin usarse y no hay historial del comensal.

> **Discrepancia con un documento antiguo.** [`docs/mvp/08_Security_Compliance.md`](../mvp/08_Security_Compliance.md) §2 (agosto de 2026) describe un «perfil alimentario» con rutas `/p/perfil` y consentimiento expreso para datos sensibles. **Esa capa no existe en la v1**: los filtros de alérgenos nunca salen del teléfono. El 08 se lee como anterior a la v1; ver la lista de huecos.

---

## 4. Datos del personal y del operador

### 4.1 Personal (mesero o capitán)

| Dato | Dónde | Para qué | Cuánto tiempo | Fuente |
|---|---|---|---|---|
| **Nombre** (lo escribe el dueño) | `personal_restaurante.nombre` | Aparece en la pantalla de entrada del aparato, en la comanda atendida y ante el comensal que cierra o valida con esa persona (decisión B3) | Mientras exista el registro; la baja es lógica (`activo = false`, regla dura 9). Ya dada de baja, si se pide, queda «Alguien que ya no trabaja aquí» (T-4.108) | `app/db/models.py`; `app/services/personal.py`; `app/services/derechos.py` |
| **Rol** (`mesero` o `capitan`) | `personal_restaurante.rol` | Permisos | Igual | `app/db/models.py` |
| **PIN** | `personal_restaurante.pin_hash` | Entrar. **Sólo hash Argon2id** (t=3, m=64 MiB, p=4); nunca en claro, nunca devuelto, nunca en el registro (regla dura 11) | Igual | `app/services/personal.py` |
| **Intentos fallidos y bloqueo** | `intentos_fallidos`, `bloqueado_hasta` | Frenar a quien adivina PINs | Igual | `app/db/models.py`; T-3.4 |
| **Último acceso** | `ultimo_acceso_en` | Control del dueño | Igual | `app/db/models.py` |
| **Marcas de su actividad** (qué comanda atendió o sirvió, qué cuenta cerró o validó, qué propina anotó) | `comanda.atendida_por_personal_id`, `marca_ciclo.autor_personal_id`, `miembro_sesion.*_por_personal_id`, `sesion_grupal.cerrada_por_personal_id`, `llamada_mesero.atendida_por_personal_id`, `item_orden.cancelado_por_personal_id`, `movimiento_cargo.propuesto_por_personal_id`, `mesa.marcada_por_personal_id`, `platillo.no_disponible_por` | Saber qué pasó en la mesa; anotar la propina a quien valida | Igual que el historial de sesiones (24 meses) | `app/db/models.py`; US-37 |
| **Cookie de persona** (`carta_personal`) y **cookie de aparato** (`carta_aparato`, opaca; la base guarda sólo su SHA-256); ver §3.3 | navegador / `aparato_personal.secreto_hash` | Autenticación | 12 h la persona; el aparato vence a los 3 días sin uso | ADR-019; `app/core/seguridad.py` |
| **Aparato autorizado**: nombre que le pone el dueño, hora de autorización, último uso, última persona que lo usó y a qué hora entró si su sesión sigue abierta (T-4.70) | `aparato_personal` | Que el dueño sepa qué aparatos operan su piso | Sin purga: la baja conserva el registro (regla dura 9; [03 §7](../plan/03_Datos_v1.md)) | `app/db/models.py`; ADR-019 |
| **Huella de la red del aparato**: HMAC de la IP con sal diaria. Sirve para contar cuántas personas entraron a una mesa desde la red del local; el conteo (`entrada_por_red`) son sólo números por restaurante y día | `aparato_personal.red_hash` | Medir si hace falta la llave (AC-42.25) | Se reemplaza con el uso del aparato; sin purga | `app/services/aparatos.py`; `app/services/entrada.py` (`_contar_red`) |
| **Quién dio una llave** a una mesa y desde qué aparato | `llave_mesa.personal_id`, `llave_mesa.aparato_id` | Comprobar al usarla que esa persona siga activa | Sin purga [supuesto de [03 §7](../plan/03_Datos_v1.md)] | `app/services/llaves.py` |
| **Los avisos de un aparato** (T-4.70, si alguien los activa ahí): la dirección que su navegador le da a Carta para escribirle y sus dos llaves, cuándo se activó y cuándo enseñó el último aviso. No dice de quién es: suena a quien tenga su sesión abierta en ese aparato | `suscripcion_personal` | Avisar al personal en turno de una comanda sin atender | Hasta que se quite, se dé de baja o venza el aparato, o su navegador deje de recibir | `app/services/telefonos_personal.py`; [03 §2.12](../plan/03_Datos_v1.md). La dirección no sale en el registro, en Sentry ni en una respuesta (`tests/integration/test_avisos_personal_registro.py`) |
| **Código de aparato** (hash del código, hash de la IP con sal diaria) | `codigo_aparato` | Autorizar un aparato nuevo | 1 día tras vencer su plazo de 10 min [supuesto de [03 §7](../plan/03_Datos_v1.md)] | `app/services/aparatos.py` |
| **Enlace de «Usar este teléfono»** (hash de su secreto, qué dueño lo pidió, y cuándo se creó, vence y se usó) | `pase_aparato` | Autorizar el teléfono del dueño sin escribir un código; sirve una vez y dos minutos | 1 día tras vencer, usado o no [supuesto de [03 §7](../plan/03_Datos_v1.md)] | `app/services/aparatos.py`; T-4.64 |

**No se guarda del personal:** apellidos obligatorios, correo, teléfono, CURP, RFC, datos de nómina ni de pago, modelo o sistema del aparato, ni IP fija (ADR-019 punto 8). **Lo que el repositorio no dice:** si el nombre que el dueño escribe es el nombre real completo o un apodo; eso lo decide cada restaurante.

### 4.2 Operador (dueño o gerente)

| Dato | Dónde | Para qué | Cuánto tiempo | Fuente |
|---|---|---|---|---|
| **Identificador de Firebase** (`firebase_uid`), **proveedor** (`google` o `email_link`) y **nombre para mostrar** | `usuario` | Reconocer su cuenta | Mientras exista la cuenta; baja lógica. Si lo pide, se quitan el nombre y el identificador (T-4.108) | `app/db/models.py` (`Usuario`); `app/services/derechos.py` |
| **Fechas de alta y de último acceso** | `usuario.creado_en`, `usuario.ultimo_login` | Control | Igual | `app/db/models.py` |
| **Relación con el restaurante y rol** (`propietario`, etc.) | `operador_restaurante` | Permisos | Igual | `app/db/models.py`; `app/services/permisos.py` |
| **Importaciones que solicitó** | `importacion_menu.solicitado_por` | Trazabilidad | 90 días tras confirmar; las que nadie confirmó, 30 días tras subirlas ([03 §7](../plan/03_Datos_v1.md)) | `app/db/models.py` |
| **Los teléfonos donde recibe avisos** (T-4.59, si el dueño los activa): la dirección que su navegador le da a Carta para escribirle y sus dos llaves, si es iPhone o Android, cuándo se conectó y cuándo enseñó el último aviso | `suscripcion_aviso` | Avisarle de sus comandas sin atender y de cambios en su cuenta | Hasta que lo quite, salga o el teléfono deje de recibir. Sin terminar de conectar, 10 minutos y la siguiente purga; mientras espera su código, también los códigos con sal diaria de la IP de quien lo pidió y del bloque de redes al que pertenece | `app/services/telefonos_dueno.py`; [03 §2.11](../plan/03_Datos_v1.md). La dirección no sale en el registro, en Sentry, en `/metrics` ni en una respuesta (`tests/integration/test_avisos_dueno_registro.py`) |
| **Qué términos aceptó** (se guarda desde que se publiquen los textos): la versión y su huella, el restaurante, el identificador de la cuenta y la hora de la base. Sin su nombre | `aceptacion_terminos` | Probar el contrato | 10 años, sin cambiarla ni borrarla. Se conserva sin el nombre si la persona pide que se quiten sus datos (AC-49.21, AC-49.22) | [ADR-027](../mvp/adr/ADR-027-los-textos-legales.md) §6 |
| **Cuándo escribió un código, pidió una prueba o cambió el correo de los avisos, y de qué restaurante era ese correo** | `intento_aviso` | Topes contra el abuso | 1 día | `app/services/telefonos_dueno.py` |
| **Token de Firebase** | en memoria del navegador; no se guarda en servidor | Autenticar cada llamada a `/admin` | Vida del token de Firebase | CLAUDE.md (T-1.10) |

### 4.3 Dónde está el correo del operador

Firebase Authentication (Google) guarda el correo y los datos de inicio de sesión. **En la tabla `usuario` de Carta no hay columna de correo** (`app/db/models.py`). Lo que sí se verifica es el ID token (`app/core/firebase.py`, sin SDK). Ese token trae el correo en cada petición del panel, y el servidor lo usa en dos momentos, sólo si Firebase lo da por verificado: **al dar de baja un restaurante** (T-4.47), para avisarle a la persona, y **al abrir el panel** (T-4.58), para saber si es el mismo que ya está en Ajustes. **Verificado:** no se guarda en la base ni sale en el registro, en Sentry, en `/metrics` ni en una excepción (`app/services/{aviso_de_baja,correo_comprobado}.py`; `tests/integration/test_bajas.py` y `test_correo_comprobado.py`). El hueco H5 sigue cerrado, con una precisión: si los dos coinciden, `restaurante.correo_comprobado_usuario_id` anota de qué cuenta es. Quien lea la base sabe entonces que el correo de Ajustes, que está en claro, es también el de esa persona.

### 4.3 bis Lo que el panel del operador guarda en su navegador

Fuente: `frontend/src/admin/almacen.ts` y `frontend/src/admin/acceso/proveedor.ts`. El token propio de la API nunca se guarda: vive en memoria. Todo esto vive en la dirección del panel (`panel.carta.cooking`), aparte de la carta: una página del comensal no puede leerlo (ADR-023, T-4.39). Lo que un panel de antes de la mudanza dejó en `carta.cooking` lo vacía la carta al abrirse (T-4.40).

| Dónde | Clave | Contenido | Duración |
|---|---|---|---|
| `sessionStorage` | `carta.acceso.correo` | **El correo del operador**, mientras completa el enlace por correo | Hasta 15 min (y al cerrar la pestaña) |
| `localStorage` | `carta.admin.restaurante` | Restaurante elegido en el panel | Hasta cerrar sesión |
| `sessionStorage` | `carta.alta.progreso` | Avance del asistente de alta (ids, paso y el nombre del restaurante; nunca el PIN, el correo de los avisos ni el borrador) | Hasta cerrar la pestaña o la sesión |
| `localStorage` | la pone T-4.117 (**todavía no se guarda**) | Qué cambios de los textos legales ya leyó: el texto y su número de versión | Hasta borrar los datos del sitio |
| IndexedDB | (la de Firebase) | **Sesión de Firebase** del operador | La que fije Firebase |
| `localStorage` | `carta.panel.entro` | Que en este navegador ya se entró al panel; nada de quién | Una versión: se retira en la siguiente a v0.3.0 |
| `localStorage` | `carta.avisos.cuenta` | Si activó los avisos ahí: el SHA-256 del correo de la cuenta, nunca el correo, y si falta quitarlo | Hasta quitar el teléfono |
| `localStorage` | `carta.avisos.conectado` | Que ese iPhone llegó a conectarse | Hasta borrar los datos del sitio |
| IndexedDB | `carta-avisos` | El último aviso de comanda que llegó y el último que se tocó: restaurante, mesa y hora | Hasta quitar el teléfono |

El correo no se guarda en el servidor de Carta (§4.3), pero sí pasa por el navegador del operador y por Firebase.

### 4.4 Datos del restaurante

Nombre, `slug`, dirección, teléfono, correo del negocio, logo, tema, horario y zona horaria (`restaurante`); carta (`categoria_menu`, `platillo`: nombres, descripciones, precios, fotos, alérgenos y lo que lleva (`que_lleva`) que declara el restaurante); mesas (`mesa`, `codigo_publico` de 128 bits). **Con T-4.115 (todavía no existe),** el domicilio y el correo de contacto salen también en el aviso que lee el personal, sólo en un aparato autorizado. Son datos de la persona moral o física que contrata (más configuración que no es dato de una persona: `usuario.plan`, `ajuste_restaurante`, `permiso_rol`, y de `importacion_menu` los campos `resultado`, `archivo_url` y `error_mensaje`); **si el restaurante es una persona física, sus datos de contacto son datos personales**. **La dirección (en pantalla, «Domicilio») y el teléfono son públicos** desde T-4.110: si están escritos, salen en el menú público (`GET /api/v1/p/menu/{slug}`, sin cuenta), al pie del menú de cualquiera que escanee una mesa, y van en la copia del menú que guarda su teléfono. Fuente: `app/db/models.py`; [03 §1–§3](../plan/03_Datos_v1.md). **Para qué se usa el correo del negocio** (`restaurante.email`, desde T-4.29, decisión B17): Carta le manda ahí al restaurante el aviso de **sus** comandas sin atender (mesa, ronda y minutos; nada del comensal), como mucho 24 correos en 24 horas corridas por proceso del servidor. Es **opcional**: lo escribe el dueño en Ajustes o al dar de alta el restaurante, la pantalla dice para qué es y vaciarlo apaga los avisos. **Desde T-4.58 sólo se le escribe si está comprobado:** porque es el correo con el que entra un dueño, o porque quien lo recibe tocó «Sí, avísenme aquí» en un correo que Carta le mandó. Ese correo sí puede llegarle a un tercero si el dueño escribe mal la dirección; ahí mismo puede decir «No es para mí», y en 90 días [supuesto] Carta no le vuelve a escribir por ese restaurante **[por revisar antes de encender Resend]**. Para eso se guardan **huellas** de la dirección (HMAC-SHA256 con `SECRET_KEY`), nunca la dirección: la del correo comprobado en `restaurante`, y en `comprobacion_correo` una fila por correo mandado con las huellas, el restaurante, la cuenta que lo pidió, las horas y si dijeron que no. Se borra a los 90 días del envío o del «no», salvo la de la dirección comprobada, que se queda mientras lo esté: su «No es para mí» tiene que seguir sirviendo (`correo_comprobado.purgar`). El menú, las fotos y los demás contenidos son **del restaurante** ([08 §6](../mvp/08_Security_Compliance.md), punto 1, escrito en agosto; verificar que siga vigente).

---

## 5. Terceros que tratan datos

| Tercero | Qué trata | País / región | Qué cubre el repositorio | Fuente |
|---|---|---|---|---|
| **Railway** (hospedaje de la API, de PostgreSQL y del servicio de respaldo) | Toda la base: órdenes, alias, notas, personal (hash de PIN), operadores | **California, Estados Unidos** («US West», leído por Calvin en el panel de Railway el 25 de diciembre de 2026). ADR-015 dice «sin región en México» | ADR-015; [02 §11](../plan/02_Arquitectura_v1.md); `deploy/railway/README.md` | ADR-015 |
| **Cloudflare** (DNS, TLS, caché del menú, límites de tasa, protección) | Todo el tráfico HTTP: **ve la IP del cliente y las rutas** | Global | ADR-012 punto 2; 02 §12 («Cloudflare y Caddy guardan IPs 30 días para investigar abusos») | ADR-012; [02 §12](../plan/02_Arquitectura_v1.md) |
| **Cloudflare R2** (almacenamiento S3 compatible) | Fotos de platillos (públicas), PDF de la carta (bucket privado), **respaldos de la base cifrados con `age`** | Oeste de Norteamérica (`WNAM`), sin jurisdicción fijada; leído por la API de Cloudflare el 24 de diciembre de 2026 en los cuatro buckets. R2 no garantiza el país exacto | ADR-012, ADR-007; [05 §4](../plan/05_Operacion.md) | `app/core/config.py` (`R2_*`) |
| **Firebase Authentication (Google)** | Correo, nombre y credenciales del operador; el inicio de sesión ocurre en el navegador del operador | EE. UU. y global [supuesto] | `app/core/firebase.py`; CLAUDE.md (T-1.2, T-1.10) | `app/core/config.py` (`FIREBASE_PROJECT_ID`) |
| **Anthropic (API de Claude)** | **El PDF de la carta del restaurante** (y su texto) para convertirlo en borrador de menú; devuelve categorías, platillos y precios. Después, en otra petición y sin el archivo, los nombres, las descripciones, las variantes, los alérgenos y las etiquetas de ese borrador; devuelve lo que supone que lleva cada platillo, y el dueño decide. **No se envían datos de comensales** | EE. UU. [supuesto]. Borra lo que recibe y lo que contesta dentro de 30 días, y hasta 2 años si marca una infracción a su política ([plazos](https://privacy.claude.com/en/articles/7996866-how-long-do-you-store-my-organization-s-data), leído el 26 de diciembre de 2026) | ADR-014 puntos 2 y 4; `app/services/importacion_menu.py` | ADR-014 |
| **Sentry** (reporte de errores, API y PWA) | **Sólo errores con excepción.** Cada reporte lleva: tipo y mensaje de la excepción (sólo su primera línea, cortada a 500 caracteres: las demás traen los parámetros de la sentencia, el valor recibido o las notas; sin palabras con la forma de un código de mesa o del secreto de una llave, y **sin lo citado**: se quita todo desde la primera comilla salvo en citas reconocidas que sólo nombran código, y también lo que sigue en los formatos conocidos que citan sin comillas. De la API no sale el `DETAIL` de la base, que trae la fila; de un error de negocio no sale su mensaje, que puede nombrar a alguien; de un `log.exception`, la plantilla y, de sus argumentos, sólo números e ids. De la PWA, de un error de la API salen sólo el estado y el código, y de un texto lanzado, nada), su traza (archivo, función y línea; **sin variables locales**), método y **ruta con su plantilla** (el código de mesa y el secreto de la llave se tachan; sin consulta ni fragmento), versión, entorno y dos etiquetas: `request_id` y, en la API, `restaurante_id` (un id opaco que sale del token); en la PWA, `area` y el `request_id` del error de la API si lo hubo. **No lleva:** IP (se apagan el envío por defecto y, además, el proyecto tiene activada la opción que impide guardarlas, y una regla que borra el país y la región que Sentry deduce de ella), usuario, cookies, cabeceras (tampoco `Referer` ni `User-Agent`), cuerpo de la petición, migas de pan, trazas de rendimiento, *replay* ni sesiones. Un `log.error` sin traza (p. ej. el 503 de `/ready`) no se manda. **Apagado sin DSN.** **¿Hay datos personales?** En el contenido, no por diseño. Queda un riesgo: un mensaje que cite un valor sin comillas en un formato que no conocemos, o un nombre en minúscula y de una palabra citado como si fuera de nuestro código (un apodo «ana» leído como clave, propiedad o argumento; en minúscula no se distingue). Los de Safari y Firefox se revisaron en su código, no en el navegador. En la conexión, sí: el reporte de la PWA sale del teléfono de la persona directo a Sentry, que **recibe su IP y su navegador** aunque esté configurado para no guardar la IP. Por eso hay que aceptar su acuerdo de datos antes de que entre el primer comensal real; sin él, sus términos piden no mandarle datos personales | Estados Unidos (Calvin, 25 de diciembre de 2026) | `app/core/observabilidad.py` (`limpiar_evento`, `iniciar`) y `frontend/src/observabilidad/limpieza.ts`, ambas con pruebas que corren el SDK de verdad y miran el sobre que saldría (`tests/unit/test_observabilidad.py`, `frontend/src/observabilidad/observabilidad.test.ts`); la CSP abre `connect-src` sólo al host de ingesta del DSN (`app/core/cabeceras.py`) | T-4.2; 04 §8 |
| **HetrixTools** (monitoreo de disponibilidad; también el monitor de caídas de **Sentry** sobre producción, decisión B18) | Pregunta `GET /health` de staging y de producción desde fuera cada minuto y avisa a Calvin. **Recibe** `{"status":"ok","borde":…,"sitio":…}` (sin datos de nadie) y deja en su registro la URL, el estado y los tiempos (15 días en el plan gratis). **Los datos de contacto de Calvin** (correo y su chat de Telegram) son de su cuenta, no de ningún comensal ni operador | **[por confirmar]** (proveedor externo, cuenta de Calvin) | `app/api/salud.py`; guía en `deploy/railway/README.md` | T-4.2 |
| **Resend** (correo de las alertas G1, de la baja de un restaurante y para comprobar una dirección). **Apagado: no se ha abierto la cuenta (B31, 25 de diciembre de 2026)** | **Dos correos de las alertas** (T-4.29, decisión B17). **A cada restaurante:** la dirección comprobada de Ajustes (destino) y el texto con el nombre del restaurante y su `slug`, número de mesa, ronda y minutos de espera de **sus** comandas. **A Carta:** la dirección de operación (destino) y un resumen con cuántos restaurantes y cuántas comandas, sin mesas ni nombres. **Ninguno lleva un dato del comensal**: ni alias, ni platillos, ni notas, ni IP. **Al dar de baja un restaurante** (T-4.47): a la cuenta del dueño (el correo con que entra al panel, como destino) y al correo del restaurante, si está comprobado, el nombre del restaurante y cómo volver a abrirlo; y a la dirección de operación, el id del restaurante y la hora, si recibió alguna comanda. **Para comprobar una dirección** (T-4.58): esa dirección, que puede ser de un tercero si el dueño la escribió mal, el nombre del restaurante y su `slug`, y un enlace que sirve 24 horas para decir que sí. **Al conectar un teléfono a sus avisos** (T-4.59): al correo comprobado de cada restaurante de esa persona, el nombre del restaurante y que se conectó uno | **[por confirmar]** (proveedor externo; dominio `carta.cooking` verificado en su cuenta) | `app/services/alertas.py` (`redactar` y `redactar_resumen`); `tests/integration/test_g1.py` mira que cada correo lleve sólo lo de su restaurante y nada del comensal, y que ninguna dirección llegue al log, a Sentry ni a `/metrics`; la llave es una variable sellada (`RESEND_API_KEY`), nunca se registra ni va al correo; `app/services/{aviso_de_baja,correo_comprobado}.py` | T-4.2, T-4.29, T-4.47 y T-4.58 |
| **Google, Apple y Mozilla** (los servicios de avisos del navegador: `fcm.googleapis.com`, `*.push.apple.com`, `updates.push.services.mozilla.com`). **Apagados mientras no exista `AVISOS_LLAVE`** | La dirección del aparato y el texto del aviso **cifrado**: el servicio no lo puede leer. Sólo si el dueño, o quien usa un aparato del personal, activa los avisos | No se leyeron sus términos | `app/core/webpush.py` (`leer_destino`) | ADR-025 |
| **Cloudflare Email Routing** y el proveedor de correo de quien opera Carta | Los mensajes que alguien mande a `hola@carta.cooking` (decisión B28) o conteste a un aviso: su dirección, su nombre si lo escribe, lo que cuente y lo que adjunte. Ahí llegan las solicitudes sobre datos personales; al comensal no se le pide identificación (aviso §8). Cloudflare los recibe y los reenvía; **quedan en la bandeja de quien opera Carta, fuera de la base y de sus purgas**. Se borran 12 meses después de cerrar el asunto [supuesto: propuesto a Calvin], a mano ([cómo](como-contestar-una-solicitud.md)) | **[por confirmar]** | Paso P14 del registro de decisiones; `deploy/railway/README.md` §L. Encendido desde el 25 de diciembre de 2026 | [registro](../plan/decisiones/registro.json), B28 |
| **GitHub** (código y CI) y **GHCR** (imágenes) | Ningún dato de comensales ni del personal; el repositorio es público y no contiene datos personales (escaneo de secretos en CI) | EE. UU. | `.github/workflows/`; `scripts/escanear_secretos.py` | CLAUDE.md |

**Lo que Carta no usa:** Google Fonts ni otra red de fuentes (las fuentes van dentro de `frontend/public/fonts`; la CSP es `'self'`, ver [02 §12](../plan/02_Arquitectura_v1.md)), anuncios, píxeles de seguimiento, Google Analytics ni Google Maps en la v1. La tarjeta D5 menciona los términos de Google Maps: **la v1 no usa Google Maps en el código** (sin coincidencias en `app/` ni en `frontend/src/`); es un tema de la visión futura.

---

## 6. Registros técnicos, copias y retención

| Qué | Contenido | Cuánto tiempo | Fuente |
|---|---|---|---|
| **Registros de la API** (JSON por línea) | `request_id`, método, ruta, **plantilla de la ruta** (`/api/v1/p/menu/{slug}`), estado, latencia, código de error y, cuando la petición trae credencial, el `restaurante_id` (T-4.2); **el código de mesa se tacha** en la ruta; **sin cuerpos de petición**; sin PIN; sin IP en el campo `extra` | **7 días** en el plan Hobby de Railway ([registros](https://docs.railway.com/observability/logs), leído el 26 de diciembre de 2026). Railway registra además, en su borde, cada petición HTTP; su página no dice si guarda la IP | `app/core/registro.py` (`CAMPOS_EXTRA`); `app/core/peticion.py` |
| **Registros del borde (Cloudflare)** con IP | IP, ruta, país, etc. | **Hasta 31 días** lo que Calvin puede consultar en el panel, y en el plan *Free* es una muestra de las peticiones que detuvo o marcó una regla ([Security Events](https://developers.cloudflare.com/waf/analytics/security-events/), 2 de octubre de 2026). Cuánto guarda Cloudflare por dentro **no lo dice con una cifra ninguna de sus páginas** (H2) | 02 §12; 04 §8 T-4.5 |
| **Respaldos de la base** (`pg_dump` cifrado con `age`) | **Copia completa**, incluidos alias, notas y orden | **30 días** (la poda de `deploy/respaldo/respaldar.sh`; si dejara de correr, el ciclo de vida del bucket los borra a los 90) | [03 §7](../plan/03_Datos_v1.md); [05 §4](../plan/05_Operacion.md) |
| **Fotos de platillos** (original y variantes) | Fotos de platillos | Mientras las use un platillo, activo o dado de baja, o el logo de un restaurante, y 35 días más desde que nadie las usa | 03 §7; las borra solo `app/services/fotos_sin_uso.py` (T-4.44). Las que ya estaban sueltas antes de T-4.44 siguen ahí: falta decidir qué se hace con ellas |
| **PDF original y fila de importación** | La carta del restaurante | 90 días tras confirmar. Las que nadie confirmó, 30 días tras subirlas | 03 §7; las borra solo `app/services/purga_importaciones.py` (T-4.72 y T-4.80). Un archivo cuya fila no llegó a guardarse queda fuera: la subida lo borra, y si no puede, nadie más lo hace |
| **Historial de mesas, órdenes y comandas** | Ver §3.1 | **24 meses** (v1). El plan gratuito, cuando exista, 30 días (ADR-020); la v1 no tiene planes | 03 §7; ADR-020 |
| **Analítica** | Ver §3.1 | 24 meses (ADR-022); la borra sola `sesion.TrabajoPeriodico` | 03 §7 |
| **Analítica de antes** (`evento_analitica`: qué persona de la mesa, qué hizo y a qué hora) | Las filas escritas antes de T-4.28. Producción las escribe mientras corra una versión anterior a la v0.3.0 | **Sin purga.** La retira una migración de contracción que no tiene tarea ([LEEME](LEEME.md), fila 10) | 03 §7; `app/db/models.py` (`EventoAnalitica`) |

**Aunque se quite un dato de la base, existe en los respaldos hasta 30 días más.** El aviso lo dice (§8).

---

## 7. Lo que el código impide y lo que sólo dice el documento

| Garantía | ¿La hace cumplir el código? | Dónde |
|---|---|---|
| El PIN nunca en claro | Sí: `pin_hash` con CHECK de forma Argon2id | `app/db/models.py`; `0001_base_v1` |
| El comensal no manda el precio | Sí | regla dura 4; `app/services/orden.py` |
| `restaurante_id` sale del token | Sí; prueba de aislamiento sobre todas las rutas | `tests/integration/test_aislamiento.py` |
| La IP no se guarda en claro en la base | Sí | `app/services/analitica.py`, `app/services/aparatos.py` |
| Los filtros de alérgenos no salen del teléfono | Por diseño; **no hay prueba que impida** que una versión futura los mande | regla dura 10 |
| El texto libre no contiene datos de salud | **No** (no se puede garantizar) | §3.2 |
| El historial se purga a los 24 meses | **No hay código de purga todavía** | 03 §7; ADR-020 |
| Las notas para la cocina se vacían a los 30 días | Sí (T-4.108). Si la base falla, se reintenta en cada vuelta | `app/services/derechos.py`; `tests/integration/test_derechos_notas.py` |
| Lo que dice quién es se puede quitar si la persona lo pide | Sí: a mano, con `scripts/derechos.py`, y lo de quien comió cuando el restaurante libera su mesa. Una tabla o una columna nueva hace fallar una prueba hasta que se decide qué se hace con ella | [03 §5.2](../plan/03_Datos_v1.md); `tests/integration/test_derechos_clasificacion.py` |
| El PDF de una carta confirmada se borra a los 90 días, y el de una que nadie confirmó, a los 30 de subirla; su fila, con él | Sí (T-4.72 y T-4.80). Si el almacén falla, se reintenta en cada vuelta | `app/services/purga_importaciones.py`; `tests/integration/test_purga_importaciones.py` |

---

## 8. Fuentes

- **Código y documentos del repositorio** citados en cada fila (26 de diciembre de 2026): [`CLAUDE.md`](../../CLAUDE.md), [`02_Arquitectura_v1.md`](../plan/02_Arquitectura_v1.md), [`03_Datos_v1.md`](../plan/03_Datos_v1.md), [`05_Operacion.md`](../plan/05_Operacion.md), [ADR-012](../mvp/adr/ADR-012-un-servidor-portable.md), [ADR-013](../mvp/adr/ADR-013-personal-con-pin.md), [ADR-014](../mvp/adr/ADR-014-importacion-menu-con-llm.md), [ADR-015](../mvp/adr/ADR-015-primer-despliegue-railway.md), [ADR-019](../mvp/adr/ADR-019-aparatos-del-personal.md), [ADR-020](../mvp/adr/ADR-020-historial-del-plan-gratuito.md), `app/db/models.py`, `app/services/analitica.py`, `app/core/observabilidad.py` y `app/services/alertas.py` (T-4.2).
- **Ley y contratos de los proveedores:** [Qué le exige la ley a Carta](../research/2026-12-26-marco-legal-de-carta.md).

---

## 9. Lista de huecos (datos por conseguir)

Cerrados, con su respuesta ya en las tablas de arriba: H1 (región de Railway), H3 (Sentry), H4 (cuánto guarda Anthropic), H5 (el correo del dueño no se copia) y H12 (cartas sin confirmar).

| # | Hueco | Cómo se obtiene |
|---|---|---|
| H2 | Retención real de los registros de Railway y de los registros con IP de Cloudflare (¿30 días?) | Documentación del plan contratado y el panel; anotar plan y fecha. Cloudflare es el plan *Free* (leído por su API el 24 de diciembre de 2026); el de Railway es **Hobby** (Calvin, 25 de diciembre de 2026): sus registros duran **7 días** (3 en Free, 30 en Pro; [railway.com/pricing](https://railway.com/pricing), «Log history», leído el 25 de diciembre de 2026). **Cloudflare, leído el 25 de diciembre de 2026:** en el panel, hasta 31 días (§5); por dentro, su [acuerdo de datos](https://www.cloudflare.com/cloudflare-customer-dpa/) (3 de abril de 2026) sólo dice que los borra al terminar el contrato o cuando ya no los necesita. Su política de privacidad cambia el 15 de enero de 2027: leer la nueva antes de publicar el aviso |
| H6 | Retención de `llamada_mesero`, `marca_ciclo`, `llave_mesa`, `aparato_personal` y `baja_restaurante`: 03 §7 no les da plazo o dice «sin purga» | Con la tarea de purga ([LEEME](LEEME.md), fila 13) |
| H7 | Que exista el código de purga del historial (la de la analítica existe desde T-4.28 y la del PDF, desde T-4.72) | La misma tarea. Producción empezó en noviembre de 2026: ningún registro llega a los 24 meses antes de noviembre de 2028 |
| H8 | Responsable legal de Carta (persona física o moral, y su domicilio). El correo ARCO ya está: `hola@carta.cooking` (B28) | Calvin; no va en este repositorio |
| H11 | Si los correos de `hola@carta.cooking` se borran a los 12 meses, como dice el aviso | Decisión de Calvin (propuesta en T-4.101) |
| H9 | Si el nombre del personal es real o apodo (lo decide cada restaurante) | Acuerdo de piloto, §4 |
| H10 | `docs/mvp/08_Security_Compliance.md` está desactualizado respecto de la v1 (perfil alimentario) | Actualizar el 08 o archivarlo (tarea de documentación) |
