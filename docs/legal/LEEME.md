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
| [acuerdo del piloto](../piloto/acuerdo.md) | El primer restaurante | Se firma en papel |
| [hoja-para-revisar.md](hoja-para-revisar.md) | La persona de legal | No se publica |
| [como-contestar-una-solicitud.md](como-contestar-una-solicitud.md) | Quien opera Carta | No se publica |
| [inventario-de-datos.md](inventario-de-datos.md) | De dónde sale cada afirmación sobre datos | No se publica |

Las fuentes, con artículo, enlace y fecha, están en [Qué le exige la ley a Carta](../research/2026-12-26-marco-legal-de-carta.md). Las 14 preguntas que esta vuelta contestó o convirtió en posturas están en [el archivo histórico](../historia/2026-12-26-preguntas-para-el-abogado.md).

**Al cambiar qué guarda Carta, por cuánto o quién lo ve,** se cambian el inventario y los avisos en el mismo PR. Dentro de los textos no van notas ni preguntas: una postura va en la hoja. **Antes de encender Resend,** entra en la tabla de la sección 5 del aviso.

## Los datos que faltan

Van como marcadores entre corchetes. **El repositorio es público:** se llenan en el Word o en un archivo local, nunca aquí.

| Marcador | Quién lo da |
|---|---|
| `[NOMBRE DEL RESPONSABLE]`, `[DOMICILIO]`, `[CIUDAD Y ESTADO]` | Quien opera Carta. Nombre y domicilio completos: la ley los pide y quedan públicos |
| `[FECHA DE PUBLICACIÓN]` | Se pone al publicar |
| `[NOMBRE DEL RESTAURANTE]`, `[DOMICILIO DEL RESTAURANTE]`, `[CORREO DEL RESTAURANTE]` | Cada restaurante |
| `[NOMBRE DE QUIEN FIRMA POR EL RESTAURANTE]`, `[NOMBRE DE QUIEN DECIDE]`, `[NÚMERO DE MESAS]`, `[FECHA DE INICIO]`, `[LUGAR DE FIRMA]`, `[FECHA DE FIRMA]` | Se llenan al firmar el piloto |

**Cifras propuestas que ya están escritas** [supuestos, hasta que Calvin conteste]: piloto gratis de 8 semanas; respuesta en un día hábil; Carta avisa 30 días antes de terminar; tope de $10,000 para las dos partes; lo del personal de un restaurante dado de baja, 24 meses como máximo; confidencialidad de un año; correos 12 meses; tres reclamos en 12 meses.

## El paquete en Word

```bash
uv run python scripts/paquete_legal.py --salida <carpeta>                    # con los marcadores
uv run python scripts/paquete_legal.py --salida <carpeta> --datos <archivo>  # rellenos, fuera del repositorio
```

Escribe un Word con todo y uno por documento. Cada uno empieza con la lista de lo que le falta, y los marcadores van resaltados: quien opera Carta los llena en Word, sin mandarlos por ningún chat. La segunda opción es el archivo de datos, JSON, `{"NOMBRE DEL RESPONSABLE": "…"}`. El script se niega si el archivo o la salida están dentro del repositorio.

## Antes de publicar

Lo que un texto dice y Carta todavía no hace, o hace distinto.

| # | Qué falta | Qué texto lo necesita | Propuesta |
|---|---|---|---|
| 1 | **Quitar los datos de un comensal.** La nota de un pedido confirmado no se puede vaciar: la base lo rechaza (INV-3). Buscar y quitar lo demás se haría a mano | Aviso, §8 | Tarea: `scripts/derechos.py`, que busca por restaurante, día, hora, mesa y apodo, enseña lo de una sola persona y, con confirmación, deja el apodo en «Comensal», vacía las notas, los minutos de menú y borra su conteo. Con una puerta en la base sólo para vaciar una nota, como la de T-4.38. Lo mismo para el nombre de una persona del personal o de un dueño |
| 2 | **Decir que no al conteo de uso, en el teléfono.** Hoy sólo por correo, después de contar | Aviso, §2; aviso corto | En T-4.5: un interruptor en «Mis ajustes» y en el aviso corto. Apagado, `cola.ts` no manda nada. El conteo por red (AC-42.25) lo respeta también, o se retira al cerrar el piloto |
| 3 | **Las páginas y los avisos cortos** en su sitio, y cada versión guardada con su fecha | Todos | T-4.5. Una ruta nueva entra en `TABLA` de `app/core/sitios.py`. El aviso del personal lleva nombre y domicilio de su restaurante, y el domicilio y el correo hoy son opcionales |
| 4 | **Guardar la aceptación del dueño:** versión, fecha y cuenta, 10 años | Términos, §1 | En T-4.5: tabla nueva sin borrado físico, y el botón «Acepto» al crear el restaurante |
| 5 | **«Sin cuentas ni datos personales»** en la bienvenida (`Bienvenida.tsx`). Un apodo y una nota pueden ser datos personales | Aviso, §2 | En T-4.5: «Sin cuenta: tu apodo y lo que pides los ven tu mesa y el restaurante, y una cookie recuerda tu lugar en esta mesa.» |
| 6 | **Decir junto a la nota que no se escriban datos de salud.** Hoy dice quién la lee | Aviso, §2 | En T-4.5: «Escribe qué quieres, no el motivo. Si es una alergia, díselo a tu mesero» |
| 7 | **Firmar el acuerdo de datos de Railway y aceptar el de Sentry.** El contrato de Cloudflare no incluye el suyo para datos de personas en México | Aviso, §5; términos, Anexo 1 | Calvin, en sus cuentas. Lo de Cloudflare, según lo que diga legal (hoja, punto 10) |
| 8 | **Un formulario público para reclamar una foto,** listo el 2 de febrero de 2027: es lo más pronto que puede entrar en vigor; lo más probable es el 17 | Términos, Anexo 2 | Con T-4.5: el Anexo 2 como página propia, con un correo ya armado |
| 9 | **Un error de la PWA puede citar un valor.** El mensaje que va a Sentry se corta a 500 caracteres; el de la API, a la primera línea y sin el valor | Aviso, §5 | Antes del primer comensal real: `textoSeguro` (`frontend/src/observabilidad/limpieza.ts`) con la regla de `_limpiar_mensaje` (`app/core/observabilidad.py`), y una prueba que las ate |
| 10 | **Retirar la analítica de antes** (`evento_analitica`), que guarda la hora de cada cosa que hizo una persona y no tiene purga | Aviso, §2 y §8 | Migración de contracción, una versión después de la v0.3.0 (ADR-016) |
| 11 | **Enseñar el domicilio y el teléfono del restaurante** antes de pedir. Hoy son opcionales y el menú no los trae | Condiciones; términos, §6 | En T-4.5: dos campos opcionales en `RestaurantePublico` y una línea al pie del menú; pedirlos al crear el restaurante |
| 12 | **Quitar una foto reclamada.** Si se quita del platillo, su dirección sigue sirviendo 35 días; si el platillo se da de baja, siempre | Términos, Anexo 2 | Un paso en `deploy/README.md`: quitarla del platillo y borrarla de R2 a mano. Un botón, cuando haga falta |

Con fecha, después de publicar:

| # | Qué falta | Para cuándo | Propuesta |
|---|---|---|---|
| 13 | **Borrar lo que cumpla 24 meses** (sesiones, órdenes y comandas) | Antes de noviembre de 2028 | Tarea de purga, que también quita los nombres del personal de un restaurante con 24 meses de baja (términos, Anexo 1). Decide también `llamada_mesero`, `marca_ciclo` y `llave_mesa`, que no tienen plazo |
| 14 | **Vaciar las notas para la cocina a los 30 días** [supuesto]. Baja mucho el riesgo de guardar un dato de salud | Cuanto antes | Con la puerta de la fila 1, un paso más de `TrabajoPeriodico` |
| 15 | **Avisar antes de quitar lo de una baja.** La pantalla lo dice, y la purga de 24 meses no avisará | Con la fila 13 | Decidir si se avisa o si cambia la frase |
| 16 | **Volver a quitar lo ya quitado** si se restaura un respaldo | Con la fila 1 | Un paso en `deploy/README.md` §8 |
