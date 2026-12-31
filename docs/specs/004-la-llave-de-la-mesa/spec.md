# Spec 004 — La llave de la mesa

**Fecha:** 2026-12-18 · **Estado:** aprobada (Calvin, 18 de diciembre de 2026, con sus 13 lecturas de §8; enmendada con A16 el 19 de diciembre de 2026: AC-42.27) · **Pedida por:** Calvin (tarjetas A11 a A15 del registro de decisiones, contestadas el 18 de diciembre de 2026, y A16, el 19) · **Historia:** US-42 (nueva) · **Enmienda:** la [Spec 001](../001-ciclo-de-la-mesa/spec.md) (AC-29.1, AC-29.5, AC-29.13 a AC-29.15, AC-30.5, AC-30.9, AC-31.1, US-33, AC-34.1, AC-38.2, AC-38.3, AC-38.7 y AC-38.8) · **ADR:** [ADR-021](../../mvp/adr/ADR-021-la-llave-de-la-mesa.md), que enmienda el ADR-017 · **Insumo:** `docs/research/2026-12-18-entrada-segura-por-qr.md` (diseños, ataques y medidas), el prototipo (`prototipo/js/comensal-onboarding.jsx`, P17a; `prototipo/js/mesero.jsx`, P07) y `docs/plan/decisiones/registro.json` (A1, A5, A11, A12, A13, B14)

---

## 0. En una página

**Qué pide Calvin.** Hoy la foto del QR de una mesa es una llave: quien la tiene entra a esa mesa desde cualquier sitio, abre una mesa vacía a las 3 a.m. o se cuela en una ocupada. Con esta spec **el QR enseña el menú y nada más**. A la mesa se entra con una llave que alguien de la sala enseña en su pantalla: el mesero una vez por mesa, con «Dar entrada», o un compañero de mesa, con «Agregar a alguien». Mientras tanto, quien escaneó va armando su orden en su teléfono.

```mermaid
flowchart TD
    E[Alguien escanea el QR de la mesa 7] --> M[Ve el menú y arma su orden en su teléfono]
    M --> Q{¿Alguien de la sala le enseñó su pantalla?}
    Q -->|El mesero: Dar entrada| U[Teclea 6 cifras o abre el QR con su cámara]
    Q -->|Un compañero: Agregar a alguien| U
    Q -->|Nadie| N[Sigue viendo el menú. No le llega nada a nadie]
    U --> D[Es comensal de la mesa 7 y su orden sube con él]
```

**Decidido por Calvin** (A11, A12 y A13, 18 de diciembre de 2026):
1. El QR impreso enseña el menú, a cualquiera y al instante. Quien escanea arma su orden en su teléfono, pero no es comensal de la mesa ni detiene a nadie (**ver no es entrar**).
2. A la mesa se entra con una llave que alguien de la sala enseña en su pantalla. El mesero toca «Dar entrada» una vez por mesa: un QR y seis cifras por 3 minutos, para tantas personas como lugares tiene la mesa. Después, cualquier comensal mete al que llega tarde con «Agregar a alguien»: una persona, 2 minutos.
3. Se entra tecleando las seis cifras o apuntando la cámara al QR, y lo que traía armado sube con él. La mesa se abre cuando entra la primera persona. El anfitrión es quien entra con la llave del mesero.
4. Cinco códigos equivocados apagan las cifras de esa llave, nunca su QR. Nadie recibe aviso, y la pantalla de quien no es comensal es siempre la misma.
5. Si el mesero no trae su teléfono, da la entrada cualquier aparato autorizado o el panel del dueño.
6. La **variante cómoda** es un ajuste del restaurante con el mismo mecanismo: se entra escaneando mientras la mesa es nueva, hasta la primera comanda atendida o 20 minutos. El piloto alterna días entre las dos variantes. Si pedir por teléfono cae más de lo aceptable, la cómoda queda por omisión. Los tiempos y los intentos son supuestos que fija el piloto.
7. No se construyen el captcha, las solicitudes a distancia, la puerta que se cierra, la marca en el navegador ni el castigo por red (A12, que absorbe A10). El Wi-Fi no da entrada. El piloto cuenta cuántas entradas llegan por la red del local, sin guardar direcciones.
8. Seis arreglos de fondo (A13):
   - se es comensal al unirse, no al escanear;
   - «Entró Comensal 5» a la mesa, con «No lo conozco»;
   - sacar a alguien lo confirman dos de la mesa o el mesero, nunca uno solo;
   - «No había nadie» al liberar marca la mesa hasta que el dueño la regrese;
   - «Confirma en la mesa» en una comanda fuera de lo normal, y un tope de platillos por orden;
   - la tarjeta de la comanda dice cuántos teléfonos hay en la mesa.

**Decidido por Calvin después** (A14 y A15, 18 de diciembre de 2026, las dos con la opción recomendada):
9. Lo ya construido que se enciende desde fuera pide la llave en las dos variantes: las solicitudes de entrada (entrada cerrada, 2 h en rojo, tope por red, fuera de horario) y el aviso de la mesa por limpiar ya no se crean, y T-4.26 retira lo construido (A14).
10. Fuera de horario vale la llave del personal, y el ajuste «fuera de horario» sale del panel con T-4.26 (A15).

**Abierto:** nada. Calvin aprobó la spec y sus 13 lecturas el 18 de diciembre de 2026; sus tareas están en `docs/plan/04_Fases_y_Tareas.md` §8.

**Tamaño [supuesto, por comparación con la Spec 003 y la Fase 3]:** cinco tareas: dos de servidor en Opus, dos de pantallas en Sonnet y el retiro de lo que A14 deja sin uso (§9).

---

## 1. Problema

Un viernes a las 21:00 en La Ceiba, alguien que comió el martes en la mesa 7 guardó la foto de su QR. Desde su casa abre la mesa 7 vacía y pide una hamburguesa. Si la mesa está ocupada, entra con la familia que cena ahí, pide a su nombre y nadie sabe quién es «Comensal 5». La investigación del 18 de diciembre (`docs/research/2026-12-18-entrada-segura-por-qr.md` §1) lo comprobó en el código: escanear llama a `entrar` al montarse la pantalla (`frontend/src/comensal/entrada/useEntrada.ts`) y eso abre la mesa o mete a la persona. Lo que hay hoy (cerrar la entrada, solicitudes, tope por red) actúa cuando alguien del local ya se dio cuenta. Y todo lo que se enciende desde fuera (un aviso, una solicitud, una puerta que se cierra) lo puede encender quien ataca, cuando quiere.

Hay además un daño sin atacante: quien sólo quería ver el menú queda como miembro y detiene la ronda 1 hasta que alguien lo quita o el personal manda la ronda (AC-11.5, AC-12.6).

## 2. Resultado esperado

- Una foto del QR sólo sirve para ver el menú. Nunca hace falta reimprimir un QR por una foto.
- A una mesa sólo entra quien recibió la llave de alguien que está en la sala. Cuando alguien entra, la mesa lo ve.
- Nada que llegue de fuera (un escaneo, un código equivocado, un tope alcanzado) llega a una persona ni la bloquea.
- Quien sólo mira el menú no detiene a nadie.
- **Señales:**
  - D2 del informe: qué parte de las sentadas pide por teléfono, con una y otra variante.
  - D3: de sentarse a la primera comanda atendida.
  - D6: toques y segundos del mesero por sentada.
  - D7: cuántas veces el personal manda la ronda o quita a alguien que no pidió.
  - Una mesa abierta sin que nadie de la sala diera la entrada (en la variante segura): cero.

## 3. Historia

> Como comensal, quiero ver el menú al instante y entrar a mi mesa cuando alguien de la sala me da la entrada, para pedir desde mi teléfono sin que un desconocido pueda pedir a nombre de mi mesa.
>
> Como mesero, quiero dar la entrada a una mesa con un toque al pasar a saludar, para que sólo pida desde su teléfono quien está sentado ahí.

**Glosario.**

| Término | Qué es | Piloto |
|---|---|---|
| **Llave** | Un QR y un código de seis cifras que se ven en una pantalla y meten a una mesa. Vale unos minutos y para un número de personas | — |
| **Dar entrada** | La llave que enseña el personal: tantas personas como lugares tiene la mesa (`mesa.capacidad`, 4 por omisión, `app/db/models.py:476`; se ajusta antes de enseñarla) | 3 min [supuesto] |
| **Agregar a alguien** | La llave que enseña un comensal: una persona | 2 min [supuesto] |
| **Unirse** | Tocar «Unirme a la mesa» (o «Enviar mi orden», que lo pide) y dar la llave. Desde ahí se es comensal de la mesa | — |
| **Variante segura** | Sólo la llave mete a una mesa. Valor por omisión | — |
| **Variante cómoda** | Se une con sólo tocar «Unirme» mientras la mesa es nueva; después, con la llave | 20 min o la primera comanda atendida [supuesto] |
| **Mesa marcada** | La que el personal liberó con «No había nadie». Pide la llave también en la variante cómoda hasta que el dueño la regrese | — |
| **Anfitrión** | Quien entra primero con la llave del personal. Hoy no tiene poderes de más | — |

## 4. Criterios de aceptación (EARS)

**Ver no es entrar**
- **AC-42.1** — CUANDO alguien escanee el QR de una mesa, EL sistema DEBERÁ mostrarle el menú del restaurante sin abrir la mesa, sin hacerlo comensal y sin avisar a nadie, y DEBERÁ dejarle armar una orden que se guarda sólo en su teléfono.
- **AC-42.2** — MIENTRAS alguien vea el menú sin haberse unido, EL sistema NO DEBERÁ contarlo en la mesa: ni en «N de M listos», ni en el máximo de comensales, ni para enviar una ronda.
- **AC-42.3** — EL sistema DEBERÁ mostrar a quien no es comensal de una mesa la misma pantalla, esté la mesa libre, abierta, con la cuenta cerrada o con una llave en curso, y DEBERÁ responder igual a todo código de seis cifras que no meta a nadie.

**La llave**
- **AC-42.4** — CUANDO el personal toque «Dar entrada» en una mesa, EL sistema DEBERÁ enseñar en su pantalla, durante 3 min [supuesto], un QR y un código de seis cifras para tantas personas como lugares tiene la mesa, con el conteo «Entraron N de M»; una llave nueva del personal DEBERÁ sustituir a la anterior de esa mesa. *Enmienda del 29 de diciembre de 2026 (decisión B60 de Calvin):* ese conteo sale sólo en la pantalla de la llave, no en la lista de mesas.
- **AC-42.5** — CUANDO un comensal de una mesa abierta toque «Agregar a alguien», EL sistema DEBERÁ enseñar en su pantalla, durante 2 min [supuesto], un QR y un código de seis cifras para una persona; una llave nueva del mismo comensal DEBERÁ sustituir a la suya anterior. *Enmienda del 30 de diciembre de 2026 (Spec 012, T-4.147):* «Agregar a alguien» es el círculo con una persona y un «+» al final de la fila de la gente en «Mi mesa»; debajo se lee «Agregar» y su nombre para quien usa lector de pantalla sigue siendo «Agregar a alguien».
- **AC-42.6** — CUANDO alguien se una con una llave vigente, EL sistema DEBERÁ hacerlo comensal de la mesa de quien dio la llave, subir a su orden lo que traía armado y descontar un lugar de la llave. Con las cifras, la llave DEBERÁ ser de la mesa cuyo QR escaneó; con el QR de la llave, DEBERÁ valer sin importar el QR escaneado.
- **AC-42.7** — CUANDO alguien se una, EL sistema DEBERÁ aplicar las reglas de hoy para entrar:
  - el candado de la cuenta cerrada (AC-29.5);
  - el máximo de comensales (AC-33.7);
  - una mesa a la vez (AC-34.1);
  - la entrada cerrada por el personal (AC-33.1), que desde esta spec deja entrar sólo con la llave del personal.
  Además, DEBERÁ abrir la mesa si está libre (AC-29.1). Quien entre primero con la llave del personal DEBERÁ quedar como anfitrión.
- **AC-42.8** — SI se teclean 5 [supuesto] códigos equivocados en la mesa de una llave del personal o de un comensal mientras está vigente, ENTONCES EL sistema DEBERÁ dejar de aceptar las cifras de esa llave y seguir aceptando su QR, sin avisar a nadie y sin cambiar la respuesta a quien teclea.
- **AC-42.9** — CUANDO alguien abra el QR de una llave vencida o sin lugares, EL sistema DEBERÁ decirle que esa entrada ya no vale y que pida otra; a unas cifras que no meten a nadie DEBERÁ responder siempre «Ese código no es» (AC-42.3).
- **AC-42.10** — EL sistema DEBERÁ permitir dar la entrada desde cualquier aparato autorizado del restaurante (Spec 003) y desde el panel del dueño, con las mismas reglas.
- **AC-42.11** — EL sistema NO DEBERÁ guardar en claro una llave: ni en la base, ni en los registros, ni en el teléfono de quien ya se unió.

**Nada de fuera llega a una persona**
- **AC-42.12** — EL sistema NO DEBERÁ avisar a ninguna persona, crear una solicitud ni bloquear a nadie por algo que llegue de fuera de la mesa (un escaneo, un código equivocado o un tope alcanzado). Con la entrada cerrada, la mesa 2 h en rojo, el tope por red alcanzado, fuera de horario o la mesa pagada sin limpiar, la persona necesita la llave (A14).

**La variante cómoda**
- **AC-42.13** — DONDE el restaurante tenga la variante cómoda, EL sistema DEBERÁ unir con sólo tocar «Unirme» a quien escaneó la mesa mientras se cumplan todas estas condiciones:
  - la mesa es nueva: libre, o abierta hace menos de 20 min [supuesto] y sin ninguna comanda atendida;
  - no está marcada (AC-42.20);
  - no tiene la entrada cerrada (AC-33.1);
  - está dentro de horario (US-38);
  - no se pasó el tope por red (AC-33.9).
  Fuera de esos casos, DEBERÁ pedir la llave.
- **AC-42.14** — EL sistema DEBERÁ tener la variante segura por omisión y dejar que el dueño elija la cómoda en sus ajustes; el cambio DEBERÁ aplicar a la siguiente persona que se una, no a quien ya está en la mesa.

**Fuera de horario**
- **AC-42.26** — MIENTRAS el restaurante esté fuera de su horario (US-38), EL sistema DEBERÁ unir a quien use una llave vigente, como dentro de horario, y NO DEBERÁ unir a nadie sólo por escanear, en ninguna variante (A15).

**Lo que ve la mesa**
- **AC-42.15** — CUANDO alguien se una a una mesa, EL sistema DEBERÁ avisar a los demás comensales «Entró <alias>», con un toque «No lo conozco».
- **AC-42.16** — CUANDO un comensal toque «No lo conozco» sobre otro, EL sistema DEBERÁ avisar al personal de esa mesa y preguntar a los demás comensales si lo sacan; un solo comensal NO DEBERÁ poder sacar a nadie.
- **AC-42.17** — CUANDO un segundo comensal de la mesa confirme sacar a alguien, EL sistema DEBERÁ retirarlo con las reglas de AC-31.1 y AC-31.2: si responde por algo de una comanda, NO DEBERÁ retirarlo y la decisión DEBERÁ quedar con el personal.
- **AC-42.27** — MIENTRAS un comensal esté en la mesa, EL sistema NO DEBERÁ ofrecerle ni aceptarle «No lo conozco», ni para avisar ni para confirmar, sobre quien entró a la mesa antes que él o a la vez (A16).

**Lo que ve el personal**
- **AC-42.18** — CUANDO el personal vaya a dar la entrada a una mesa con una sesión pagada o que lleva 2 h en rojo (ajuste por restaurante), EL sistema DEBERÁ ofrecerle primero cerrarla. Con la mesa pagada, la acción es «Mesa limpia»; con la sesión en rojo, «Liberar». Dar la entrada a esa misma sesión, sólo cuando sigue abierta, DEBERÁ quedar como acción secundaria. *Enmienda del 23 de diciembre de 2026 (decisiones A4 y A21 de Calvin):* el plazo son 120 minutos desde la última acción (AC-30.9) y lo primero que se ofrece con la sesión abierta es «Cerrar la cuenta»; con una cuenta que quedó en la mesa (AC-31.8), ir a esa cuenta; y «Liberar» sólo si nadie ha consumido nada.
- **AC-42.19** — EL sistema DEBERÁ mostrar en la tarjeta de cada comanda cuántos teléfonos hay en la mesa.
- **AC-42.20** — CUANDO el personal libere una mesa con el motivo «No había nadie», EL sistema DEBERÁ marcarla y mostrar la marca al personal y al dueño hasta que el dueño la regrese.
- **AC-42.21** — CUANDO salga una comanda que lleva ítems de una sola persona, después de la primera ronda de la sesión y con más de 12 piezas [supuesto], EL sistema DEBERÁ mostrarla al personal con «Confirma en la mesa», sin impedir atenderla.
- **AC-42.22** — SI un comensal intenta tener más de 40 piezas [supuesto] en su orden, ENTONCES EL sistema DEBERÁ rechazar lo que excede con un mensaje que le pida hablar con su mesero.

**Lo que mide el piloto** (sin datos del comensal)
- **AC-42.23** — EL sistema DEBERÁ guardar de cada llave cuándo se dio, quién la dio (persona, dueño o comensal), cuántas personas entraron con ella y por qué vía (cifras o QR), y si perdió sus cifras por códigos equivocados.
- **AC-42.24** — CUANDO alguien abra una mesa, EL sistema DEBERÁ guardar cuántos minutos llevaba su teléfono viendo el menú, según lo diga el propio teléfono, acotado a [0, 120] min.
- **AC-42.25** — EL sistema DEBERÁ contar por día y por restaurante cuántas personas se unen desde la misma red pública que usa alguno de sus aparatos autorizados, sin guardar direcciones ni nada del comensal.

## 5. Escenarios (uno por criterio)

Semilla: La Ceiba, mesa 7 de 4 lugares, Marisol mesera, Doña Lupe dueña, variante segura salvo que se diga.

- **AC-42.1** · Dado la mesa 7 libre · Cuando Ana escanea a las 20:58 · Entonces ve el menú y arma dos tacos; el piso sigue con la mesa 7 libre y nadie recibe aviso.
- **AC-42.2** · Dado Ana y Beto unidos y Dani que sólo mira el menú · Cuando Ana y Beto confirman · Entonces la ronda sale con «2 de 2 listos».
- **AC-42.3** · Dado la mesa 7 abierta con una llave en curso y la mesa 8 libre · Cuando alguien escanea cada una y teclea «111111» · Entonces las dos pantallas y las dos respuestas son idénticas.
- **AC-42.4** · Dado la mesa 7 libre · Cuando Marisol toca «Dar entrada» · Entonces su pantalla enseña un QR, «482 913» y «Entraron 0 de 4» durante 3 min; si vuelve a tocarlo, la llave anterior deja de valer.
- **AC-42.5** · Dado Ana en la mesa 7 abierta · Cuando toca «Agregar a alguien», el círculo al final de la fila de la gente en «Mi mesa» · Entonces su pantalla enseña un QR y seis cifras por 2 min, para una persona.
- **AC-42.6** · Dado Ana con dos tacos armados y la llave de Marisol en pantalla · Cuando Ana teclea las seis cifras · Entonces es comensal de la mesa 7 con sus dos tacos en su orden y la pantalla de Marisol dice «Entraron 1 de 4»; Carla, que escaneó el QR de la mesa 8 (se juntaron), apunta su cámara al QR de Marisol y entra a la 7.
- **AC-42.7** · Dado la mesa 7 con la cuenta cerrada · Cuando alguien da una llave vieja · Entonces no entra y ve «Esta mesa está cerrando su cuenta, habla con tu mesero»; dado la mesa 7 libre, Ana, la primera en entrar con la llave de Marisol, queda como anfitriona.
- **AC-42.8** · Dado la llave de Marisol vigente en la mesa 7 · Cuando un guion teclea cinco códigos equivocados en la mesa 7 · Entonces las cifras de esa llave dejan de valer, Ana entra apuntando su cámara a la pantalla de Marisol, y nadie recibe una alerta.
- **AC-42.9** · Dado una foto del QR de la llave de Marisol de hace una hora · Cuando alguien la abre · Entonces lee «Esta entrada ya no vale. Pide que te den otra».
- **AC-42.10** · Dado el teléfono de Marisol sin batería · Cuando Ernesto da la entrada desde la tablet autorizada, o Doña Lupe desde su panel · Entonces la mesa 7 entra igual.
- **AC-42.11** · Dado la llave «482 913» · Cuando se revisan la base, los registros de la petición y el almacenamiento del teléfono de Ana tras unirse · Entonces «482913» no aparece en ninguno.
- **AC-42.12** · Dado un guion que escanea las 20 mesas y teclea códigos sin parar · Entonces ni el personal ni ningún comensal recibe un aviso, y nadie queda bloqueado para entrar con una llave.
- **AC-42.13** · Dado La Ceiba en la variante cómoda y la mesa 7 abierta a las 21:00 · Cuando Beto escanea a las 21:10 y toca «Unirme» · Entonces entra sin llave; si escanea a las 21:25, o después de que Marisol atendió la primera comanda, se le pide la llave.
- **AC-42.14** · Dado la variante segura · Cuando Doña Lupe elige «cómoda» a las 21:00 · Entonces quien se une a partir de ahí sigue la regla de la cómoda; nadie que ya estaba en una mesa cambia.
- **AC-42.15** · Dado Ana y Beto en la mesa 7 · Cuando entra alguien con la llave de Beto · Entonces Ana ve «Entró Comensal 3» con «No lo conozco».
- **AC-42.16** · Dado «Comensal 3» que Ana no reconoce · Cuando Ana toca «No lo conozco» · Entonces Marisol ve el aviso en la mesa 7 y Beto ve «Ana no conoce a Comensal 3. ¿Lo sacamos?»; «Comensal 3» sigue en la mesa.
- **AC-42.17** · Dado el aviso de Ana · Cuando Beto confirma · Entonces «Comensal 3» queda fuera de la mesa; si ya pidió una cerveza que está en una comanda, no sale y lo decide Marisol.
- **AC-42.27** · Dado Ana, que entró a la mesa 7 con la llave de Marisol, y Beto, que se coló después y metió un segundo teléfono suyo con «Agregar a alguien» · Cuando Beto toca «No lo conozco» sobre Ana, o lo confirma, desde cualquiera de sus dos teléfonos · Entonces no lo puede hacer: Marisol no recibe aviso y Ana sigue en la mesa; Ana sí puede decir «No lo conozco» de Beto.
- **AC-42.18** · Dado la mesa 7 pagada a las 23:30 sin marcar limpia · Cuando Marisol toca «Dar entrada» · Entonces ve primero «Mesa limpia»; dado la mesa 7 con la sesión de ayer 2 h en rojo, ve primero «Liberar». *Desde el 23 de diciembre de 2026:* dado la mesa 7 con 125 min sin acciones y $640 por cobrar, ve primero «Cerrar la cuenta».
- **AC-42.19** · Dado la mesa 7 de 4 lugares con 5 teléfonos · Cuando llega su comanda · Entonces la tarjeta dice «5 teléfonos en la mesa».
- **AC-42.20** · Dado la mesa 7 abierta por alguien que no estaba · Cuando Marisol libera con «No había nadie» · Entonces la mesa 7 sale marcada en el piso y en el panel, y en un día de variante cómoda pide la llave hasta que Doña Lupe la regresa.
- **AC-42.21** · Dado la mesa 7 después de su primera ronda · Cuando sale una comanda de una sola persona con 14 hamburguesas · Entonces la tarjeta dice «Confirma en la mesa»; una cerveza más de Beto no lo dice.
- **AC-42.22** · Dado Beto con 40 piezas en su orden · Cuando agrega una más · Entonces lee «Para un pedido así, habla con tu mesero» y su orden sigue con 40.
- **AC-42.23** · Dado la llave de Marisol con la que entraron 3 (dos con cifras, uno con QR) · Entonces queda guardado cuándo la dio, que la dio Marisol, 3 entradas y sus vías, sin nada de quién entró.
- **AC-42.24** · Dado Ana que miró el menú 6 min antes de unirse a la mesa 7 libre · Entonces queda guardado «6 min» con la apertura de la mesa.
- **AC-42.25** · Dado la tablet autorizada de La Ceiba en el Wi-Fi del local · Cuando Ana se une desde ese Wi-Fi y Beto con datos móviles · Entonces el conteo del día de La Ceiba suma 1 de 2, y no queda ninguna dirección.
- **AC-42.26** · Dado La Ceiba abierta de 13:00 a 23:00 · Cuando a las 23:20 Doña Lupe sienta a unos amigos en la mesa 4 y Marisol toca «Dar entrada» · Entonces entran con su llave y piden desde su teléfono; el mismo día con la variante cómoda, quien escanea la mesa 9 a las 23:20 sólo ve el menú.

## 6. Lo que protege y lo que no

**Lente de abuso: por cada control, quién lo provoca desde fuera y a quién deja fuera.**

| Control | ¿Lo provoca alguien de fuera? | A quién deja fuera | Qué queda |
|---|---|---|---|
| Ver no es entrar (AC-42.1 a 42.3) | No: escanear no escribe nada | A nadie | La foto sólo enseña el menú |
| Cifras que se apagan (AC-42.8) | Sí: un guion gasta los 5 intentos | A quien no puede apuntar su cámara: pide otra llave | El QR de la llave siempre vale. Acertar al azar: 0.0005 % por llave [cálculo del informe, §5 fila 8] |
| Cupo y vigencia de la llave (AC-42.4, 42.5) | No: sólo quien tiene la pantalla | A quien llega tarde: un compañero lo agrega | Quien ve la pantalla del mesero en esos 3 min entra, a la vista de la mesa |
| «No lo conozco» (AC-42.16) | No: sólo un comensal | A nadie: avisa, no saca | Un comensal puede mandar un aviso por persona |
| Sacar entre dos (AC-42.17, AC-42.27) | No | Al sacado, sólo si no responde por nada | Sólo dudan de alguien quienes ya estaban cuando entró: un intruso con dos teléfonos no saca a quien llegó antes (A16). Dos que llegaron antes que un comensal sin cargos sí podrían sacarlo; vuelve con «Agregar a alguien» o el mesero. Al intruso que llegó primero lo quita el mesero (AC-31.1). La protección es por cada entrada a la mesa, no por persona (el comensal no tiene identidad en el servidor, regla dura 10): quien sale y vuelve, o entra de nuevo sin su cookie o con el pase vencido, es un comensal nuevo, y los que ya estaban pueden dudar de él (revisión de T-4.27) |
| Mesa marcada (AC-42.20) | Indirectamente: abrir mesas vacías en un día cómodo lleva al mesero a marcarlas | A nadie: esa mesa pide la llave, como en la variante segura | Por eso la variante segura tiene que ser vivible un sábado entero |
| Tope de piezas (AC-42.22) | No: sólo un comensal | A quien pide mucho: lo hace con el mesero | — |
| «Confirma en la mesa» (AC-42.21) | No | A nadie: es una etiqueta | — |
| Fuera de horario (AC-42.26) | No: escanear no escribe nada a ninguna hora | A nadie: quien está en la sala da la llave | Quien ve la pantalla del mesero después del cierre, como de día |
| Variante cómoda (AC-42.13) | Sí: con la foto se abre una mesa vacía o se entra en los primeros 20 min | — | El que se adelanta y el que entra en la ventana no se impiden. El personal ve sus teléfonos en la tarjeta; «Entró» sólo les sale a quienes ya estaban, y quienes llegan después del que se adelantó no pueden dudar de él (A16): lo quita el mesero (AC-31.1). Riesgo que se acepta si se elige la cómoda |

**No protege, y no lo promete:**
- al que está dentro y ve la pantalla del mesero;
- al cómplice de la mesa que reenvía su pantalla (uno por llave);
- al comensal que se fue sin cerrar su cuenta y pide desde casa: es un miembro legítimo (lo frenan «Confirma en la mesa» y limpiar la mesa).

Los tres necesitan estar o haber estado en la sala y dejan rastro a la vista de la mesa (informe §5).

**Lo que se mide antes de dejar la variante segura fija** (informe §8). Las cifras de alarma son supuestos del ataque operativo y se confirman con Calvin:
- D1: minutos del primer vistazo a la entrada (AC-42.24).
- D2: parte de las sentadas que pide por teléfono, por variante.
- D3: de sentarse a la primera comanda atendida.
- D4: llaves que pierden sus cifras sin ataque, y por qué vía se entra (AC-42.23).
- D5: entradas desde la red del local (AC-42.25).
- D6: segundos del mesero por sentada.

## 7. Fuera de alcance

- Captcha, solicitudes al anfitrión, puerta que se cierra, marca del atacante en el navegador, castigo por red y ubicación (A12).
- El Wi-Fi como pase: sólo se cuenta (AC-42.25).
- Abrir la cámara dentro de la página del comensal: se escanea con la cámara del teléfono; la política `camera=()` del comensal se queda (T-4.17).
- La app nativa, el número verificado, el NFC y el QR que rota en la mesa: visión, B14.
- Poderes del anfitrión: no tiene ninguno más que los demás.
- Invitar al personal por QR: sigue en «Qué NO construir» («invitaciones por QR al personal», `docs/plan/01_Alcance_v1.md` §4).
- Juntar o cambiar de mesa a un grupo ya unido (Spec 001 §14). La llave sólo hace que quien se une entre a la mesa de quien la dio.

## 8. Preguntas abiertas

Ninguna. Las que quedaban las contestó Calvin con la opción recomendada, A14 y A15 el 18 de diciembre de 2026 y A16 el 19; el registro de decisiones guarda las tarjetas:

- **A14 · Lo ya construido que se enciende desde fuera.** En las dos variantes, la entrada cerrada, la mesa 2 h en rojo, el tope por red, el horario y la mesa pagada sin limpiar piden la llave (AC-42.12, 42.13 y 42.18). Ya no se crean solicitudes ni avisos, y T-4.26 retira lo construido. Sustituye lo que decía la tarjeta A12 («lo usa la variante cómoda»): cada una se encendía con la foto del QR y le llegaba a una persona (lente de abuso, §6).
- **A15 · Fuera de horario.** La llave del personal vale fuera de horario, porque quien la da está en la sala, y escanear nunca mete a nadie fuera de horario, en ninguna variante (AC-42.26). El ajuste «fuera de horario» (pedir aprobación o rechazar siempre, AC-38.2) ya no decide nada y sale del panel con T-4.26.
- **A16 · Sacar entre dos.** Sólo se puede decir «No lo conozco», para avisar o para confirmar, de quien entró a la mesa después de ti, y lo exige el servidor, no sólo el teléfono (AC-42.27). Salió de la revisión de T-4.23: un intruso que mete un segundo teléfono suyo con «Agregar a alguien» ya no saca a quien llegó antes. Lo construye T-4.27.

**Lecturas que Calvin aprobó con la spec** el 18 de diciembre de 2026 (no son palabras suyas; completan sus decisiones):
1. **Las cifras se comprueban contra la mesa cuyo QR se escaneó; el QR de la llave, contra la suya.** Así, cinco intentos al azar cuentan contra las llaves de una mesa, y en las mesas juntadas se entra apuntando la cámara (informe §5, filas 8 y 12).
2. **Una llave vigente del personal por mesa y una por comensal.** Dar otra sustituye la anterior.
3. **El QR de la llave es un enlace que abre Carta** (lo lee la cámara del teléfono sin abrir nada dentro de la página), y la llave no queda escrita en ningún registro (AC-42.11).
4. **El anfitrión no tiene poderes de más.** Sacar a alguien lo confirman dos o el personal (AC-42.17). Sustituye lo que A5 y A9 decían del anfitrión.
5. **«No lo conozco» es el camino para sacar entre dos:** el primero avisa y pregunta; el segundo confirma.
6. **«Confirma en la mesa» es una etiqueta, no un bloqueo:** atender la comanda es la confirmación.
7. **La variante la cambia el dueño en sus ajustes** (AC-42.14), como el horario. En el piloto, Calvin acuerda con el dueño qué día va cada una (`docs/piloto/`).
8. **Cerrar la entrada (AC-33.1) se queda con otro sentido:** con la entrada cerrada sólo la llave del personal mete a alguien. «Agregar a alguien» y la ventana de la variante cómoda dejan de valer.
9. **Los minutos que miró el menú los dice su teléfono al unirse** (AC-42.24). Así el servidor no escribe nada por un escaneo; es un dato de piloto, no de seguridad.
10. **La red del local se reconoce por la de sus aparatos autorizados** (AC-42.25), comparada sin guardar direcciones. Por comprobar en la tarea: si los aparatos no están en el Wi-Fi del local, el conteo da 0 y D5 se mide de otra forma.
11. **«Ya estás en otra mesa» sale al unirse, no al escanear** (AC-34.1). Escanear otra mesa sólo enseña su menú, como dice A5. En el mismo cambio entra A5: «Seguir en la mesa N» vuelve con el pase, sin el código.
12. **Una mesa pagada que nadie marcó limpia ya no avisa al escanear.** El mesero se entera al ir a dar la entrada (AC-42.18, que sustituye a AC-29.13 a AC-29.15 por A14).
13. **Fuera de horario vale también la llave de un comensal** («Agregar a alguien», AC-42.26). A15 habla de la del personal; la del comensal la da alguien sentado en una mesa abierta, que el horario no cierra (AC-38.6). El horario sólo apaga la ventana de la variante cómoda.

**Datos por conseguir:**
- D8: precio medio de un platillo y costo de sus insumos en el restaurante piloto. Se le pregunta al dueño, y la carta ya está en la base. Con eso, los dos topes de AC-42.21 y AC-42.22 pasan de piezas a pesos.
- D1, D3 y D4: fijan los 3 min, los 2 min, los 5 intentos y los 20 min.
- D5: decide si el Wi-Fi sirve algún día.

## 9. Impacto en el plan

**Documentos (este PR):**
- ADR-021, que enmienda el punto 1 y la alternativa «código corto por sesión» del ADR-017, y el punto 6 (A14).
- Enmiendas, con una nota en cada criterio, en la Spec 001 y en PRD AC-02.1 y AC-02.2.
- US-42 en `01_Alcance_v1.md` §6.
- La frase «invitaciones por QR al personal» en `CLAUDE.md` y en 01 §4.

**Datos (en la primera tarea, con `/migracion`; 03 se actualiza ahí):**
- la llave: hash, mesa, quién la dio, cupo, usados, vence e intentos;
- la marca de la mesa, con quién y cuándo;
- el ajuste de la variante;
- las marcas de tiempo nuevas.

Es una migración sólo de expansión. Si nace un estado nuevo de sesión o de miembro, se amplían `deploy/rollback/v0.1.0.sql` y su prueba (T-3.22).

**Tareas** (sus briefs, con los criterios de cada una y la regla de integración, están en `docs/plan/04_Fases_y_Tareas.md` §8):

- 🔴 **T-4.22 — La llave y unirse (servidor).**
  - Carriles A y D. Depende de: nada nuevo. Modelo: Opus.
  - Criterios: AC-29.1 (enmendado), AC-42.1 a AC-42.14, AC-42.23 a AC-42.26.
  - Alcance:
    - migración y servicio de la llave;
    - leer el código de una mesa sin escribir nada;
    - unirse con la llave o en la ventana de la variante cómoda;
    - la misma respuesta para cualquier código;
    - contrato de toda la spec;
    - AC-34.1 con A5.
  - Verificar: `uv run pytest tests/integration/test_llave_mesa.py -q` y la trazabilidad `--tarea T-4.22 --estricto`.
- 🔴 **T-4.23 — Lo que hace la mesa y el personal (servidor).**
  - Carriles G y F. Depende de: T-4.22. Modelo: Opus.
  - Criterios: AC-42.15 a AC-42.22.
  - Alcance:
    - «Dar entrada» en `/op` y su gemela en `/admin/…/pedidos`;
    - cerrar primero (AC-42.18);
    - «No había nadie» y regresar la mesa (sólo el dueño);
    - «No lo conozco» y sacar entre dos;
    - «Confirma en la mesa» y el tope de piezas.
  - Toda ruta nueva entra en `CLASIFICACION`, en `test_aislamiento.py` y en `test_admin_pedidos_acciones.py`.
  - Verificar: `uv run pytest tests/integration/test_entrada_personal.py -q`.
- **T-4.24 — El teléfono del comensal.**
  - Carril E. Depende de: el contrato de T-4.22. Modelo: Sonnet.
  - Alcance:
    - ver y armar antes de unirse, sin guardar el código de la mesa;
    - «Unirme» con seis casillas y la ayuda «apunta tu cámara»;
    - «Agregar a alguien» con el QR por `import()` (presupuesto de 250 KB);
    - «Entró…» y «No lo conozco»;
    - los errores nuevos en `claseDeError`.
  - Verificar: `npm --prefix frontend test -- llave` y `node frontend/scripts/presupuesto.mjs`.
- **T-4.25 — La app del personal y el panel.**
  - Carriles H y C. Depende de: el contrato de T-4.22. Modelo: Sonnet.
  - Alcance:
    - «Dar entrada» con cifras grandes, QR y «Entraron N de M»;
    - cerrar primero;
    - «No había nadie» y la mesa marcada;
    - «Confirma en la mesa» y los teléfonos en la tarjeta;
    - los 409 nuevos en `clasificarFallo`;
    - en el panel, la variante y regresar una mesa;
    - el texto del acrílico en el PDF de QR («Escanea y ve la carta. Para pedir desde tu teléfono, tu mesero te da la entrada a tu mesa»; el PDF lo arma `app/services/qr_pdf.py`, carril A, que lo cambia T-4.22).
  - Verificar: `npm --prefix frontend test -- dar-entrada`.
- **T-4.26 — Retiro de lo que se encendía desde fuera** (A14 y A15).
  - Carriles y modelo: los de 04 §8 (la maestra los corrigió el 19 de diciembre de 2026: también A, F, G y C, en Opus). Depende de: T-4.22 a T-4.25.
  - Alcance: las solicitudes de entrada, la espera de la mesa por limpiar (cookie `carta_espera`) y el ajuste «fuera de horario» del panel y de la API. Las filas guardadas se quedan (regla dura 9). Hecha el 19 de diciembre de 2026: AC-33.3, AC-33.8, AC-33.10 y AC-33.11 quedan ELIMINADOS en el PRD.
  - Criterios que retira: AC-33.3, AC-33.8, AC-33.10 y AC-33.11, y el ajuste de AC-38.2 y AC-38.7. AC-29.13 a AC-29.15, AC-33.2, AC-33.4, AC-33.5 y AC-38.3 los marca ELIMINADO T-4.22, que es la que los apaga, y AC-30.9 y AC-33.9 los reescribe a su sentido nuevo (corrección de la maestra del 18 de diciembre de 2026, 04 §11).
  - Verificar: la suite completa y `scripts/probar_contrato.py`.
- 🔴 **T-4.27 — Sólo se duda de quien entró después** (A16).
  - Carriles D (`app/services/dudas.py`) y E (`frontend/src/comensal/llave/`). Depende de: T-4.22 a T-4.25 integradas. Modelo: Opus (es 🔴: decisión 10 del plan). No corre a la vez que T-4.26, que también toca D y E.
  - Criterios: AC-42.27.
  - Verificar: `uv run pytest tests/integration/test_entrada_personal.py -q`, `npm --prefix frontend test -- llave` y la trazabilidad `--tarea T-4.27 --estricto`.

**Piloto (documentos de la maestra):**
- el procedimiento de días alternos;
- las medidas D1 a D7;
- el texto del acrílico en `docs/piloto/`.

**Orden y fechas:**
- T-4.22 primero.
- Después, en paralelo: T-4.23, y T-4.24 y T-4.25 sobre el contrato con datos simulados.
- T-4.26 al final.
- Todo antes del piloto (tarjeta A11).
- v0.3.0 no espera a esto salvo A5, que puede ir sola si v0.3.0 sale antes.
