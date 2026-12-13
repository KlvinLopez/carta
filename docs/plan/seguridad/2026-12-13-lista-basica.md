# Ciberseguridad básica: lo que intenta un atacante contra una app hecha con IA

**Fecha:** 13 de diciembre de 2026 · **Quién:** la sesión maestra, a pedido de Calvin · **Sobre:** `master` en `c05442e`.

**Por qué existe este documento.** Calvin compartió la lista «What a HACKER tries on your vibe-coded app» (14 ataques básicos, una imagen de redes sociales sin autor ni enlace). La tomamos como referencia, pero no nos quedamos sólo con ella. Este documento contrasta cada punto con el código, añade lo esencial que la lista no trae y dice qué tarea cierra cada hueco. Es la entrada de la «sesión de ciberseguridad» que T-4.1 esperaba desde el 12 de noviembre.

**Cómo se leyó.** Cada punto cita el archivo y la línea donde está la defensa (todo con `grep` sobre `c05442e`). Las cifras dicen de dónde salen. Este documento describe el estado de hoy: cuando una tarea cierre un hueco, el hueco se tacha aquí y la historia queda en 04 §11.

---

## 1. Los 14 puntos de la lista

| # | Ataque | Estado | Qué lo frena hoy (evidencia) | Hueco y tarea |
|---|---|---|---|---|
| 1 | Escribir `/admin` en la barra | ✅ | Toda la API `/api/v1/admin` exige un ID token de Firebase verificado en el servidor, como dependencia del router entero (`app/api/admin/__init__.py:29-30`, `app/core/firebase.py`). `/admin` en el navegador sólo pinta la pantalla de acceso. Swagger y ReDoc sólo existen con `ENTORNO=desarrollo` (`app/main.py:90-97`). | La API arranca en desarrollo si falta `ENTORNO` → **T-4.10**. La prueba que recorre todas las rutas con la credencial de otro restaurante → **T-4.1**. |
| 2 | Cambiar el id en la URL | ✅ | `restaurante_id` sale del token y nunca de la petición (regla dura 5); un recurso ajeno da 404 (regla dura 6) con `restaurante_del_operador`, `platillo_del_operador` y `categoria_del_operador` (`app/api/admin/dependencias.py`). El comensal sólo lleva ids en una cookie firmada; el código de mesa tiene 128 bits (T-1.5). | Prueba parametrizada sobre **todas** las rutas `/op` y `/admin` → **T-4.1**. |
| 3 | Llave de API en el navegador | ✅ | El frontend sólo lee `VITE_FIREBASE_{API_KEY,APP_ID,AUTH_DOMAIN,PROJECT_ID}` y `VITE_SW_APAGADO` (`grep -rhoE "VITE_[A-Z_]+" frontend/src`). La configuración de Firebase es pública por diseño. La llave de Claude, R2, Cloudflare y Railway viven sólo en el servidor y en variables de entorno (regla dura 12). | Restringir la llave de Firebase a los dominios de Carta en Google Cloud → **Calvin, panel** (§3). |
| 4 | Editar el precio | ✅ | Ningún cuerpo de entrada lleva precio, monto, descuento ni cupón (`app/schemas/orden.py:3-4`, `app/schemas/ciclo.py:4-5`, AC-37.11). El precio se lee de la base al agregar y se congela al confirmar (regla dura 4). | — |
| 5 | Pedir −1 platillos | ✅ | `cantidad` va de 1 a `MAX_CANTIDAD` (`app/schemas/orden.py:29,36`). La propina va de 0 a su tope y es estricta: no acepta un texto que parezca número (`app/schemas/ciclo.py:34`). El reparto va de 1 a 10 000 puntos base. | — |
| 6 | Fingir un pago | ✅ | La v1 no cobra (regla de alcance). «Ya pagué» es un aviso al personal; sólo el personal marca la mesa como pagada (Spec 001, `app/services/ciclo.py`). | — |
| 7 | Canjear 100 veces | ✅ | Claves de idempotencia en confirmar y en llamar al mesero (`app/core/idempotencia.py`). La comanda se crea bajo `FOR UPDATE` de la sesión: dos confirmaciones simultáneas no dan dos comandas. Una llamada por minuto por mesa. Límites por miembro y por IP (`app/api/publico/limites.py`). | Límite de `/admin` y cuota diaria de importaciones (cada una paga una llamada a Claude) → **T-4.1**. |
| 8 | Hacerse admin al registrarse | ⚠️ | El servidor pone el rol `propietario` al dar de alta (`app/api/admin/restaurantes.py:46`). Todo cuerpo de entrada hereda `Entrada`, que rechaza campos de más (`app/schemas/comun.py:113-117`), así que nadie se añade un `rol`. El rol del personal sólo lo asigna el dueño. | Cualquier cuenta de Google puede crear restaurantes sin tope ni límite de velocidad → **T-4.1** (nota de la revisión de T-1.2). |
| 9 | Adivinar el código de acceso | ⚠️ | PIN con Argon2id, nunca en claro (regla dura 11). Bloqueo progresivo desde el 5.º fallo, hasta 30 min (`app/services/comanda.py:99-100`, ambos **[supuesto]**). Topes por IP y por restaurante (T-3.4). El código de mesa tiene 128 bits; el operador entra con Firebase. | Cualquiera puede bloquear 30 min el PIN de un mesero, porque la lista de nombres es pública. **Lo cierra la Spec 003** (aprobada el 13 de diciembre): sin aparato autorizado no se ven nombres ni se prueba un PIN → **T-3.27**. |
| 10 | Inyectar instrucciones a la IA | ✅ | Las instrucciones declaran el PDF como datos y mandan ignorar lo que parezca una orden (`app/services/importacion_menu.py:128-134`). La salida es JSON validado con Pydantic y el modelo no tiene herramientas. Nada entra al menú sin que el operador lo confirme (regla dura 7, INV-9). | Lo único que un PDF hostil puede lograr es gastar llamadas → cuota diaria en **T-4.1**. |
| 11 | Script en el nombre de usuario | ✅ | React escapa todo el texto y no hay `dangerouslySetInnerHTML` en `frontend/src` (`grep`). La CSP no admite scripts en línea (`app/core/cabeceras.py`, 02 §12). El PDF de QR dibuja con `canvas` y no interpreta marcado. Los nombres pierden los caracteres de formato Unicode (`app/schemas/comun.py`). | — |
| 12 | Subir algo que no es foto | ✅ | La foto se valida por contenido y se recodifica, con 413/415/422 y protección contra imágenes bomba (`app/services/assets.py:116-122,332`). El PDF se abre con `pypdf` con flujos acotados. El logo sólo se descarga por https a una IP pública fijada (`app/services/qr_pdf.py:98-108`). | — |
| 13 | `.env` en Git | ✅ | `.gitignore` excluye `.env`, `.env.local` y `.env.*.local` (`.gitignore:41-43`); sólo se versionan los `.env.example`. **Búsqueda en todo el historial** (`git log --all -p` con patrones de llave de Anthropic, AWS, GitHub, Google, Slack, llaves privadas y URLs de PostgreSQL de Railway con contraseña): **6 coincidencias, todas valores de ejemplo** de `tests/unit/test_railway.py`. Ningún secreto real. | El repositorio es público y no hay escaneo de secretos en la CI → §2 y **T-4.10**. |
| 14 | Consultar tu base | ✅ | Todo pasa por SQLAlchemy con parámetros. Los cuatro `text(f"…")` del código sólo interpolan constantes del módulo (`app/services/analitica.py:110-111`, `app/core/idempotencia.py:181`, `app/db/models.py:587`). | Confirmar que la base de Railway no expone un proxy TCP público → **Calvin, panel** (§3). |

## 2. Lo esencial que la lista no trae

1. **El repositorio es público** (`gh api repos/KlvinLopez/carta`: `visibility: public`). Cualquiera lee el código, el plan, la investigación de precios y de mercado, y cómo razonamos la seguridad. No hay secretos en él (punto 13). **Decisión de Calvin del 13 de diciembre:** se queda público mientras desarrollamos, para no pagar los minutos de Actions; pasa a privado cuando tengamos la primera versión que vamos a sacar (ver §4).
2. **`master` no tiene protección** (`gh api repos/KlvinLopez/carta/branches/master`: `protected: false`). «Todo entra por PR» es una costumbre: un token filtrado podría hacer push directo o forzado y desplegar a staging. Con el repositorio público, las reglas de repositorio son gratis ([precios de GitHub](https://github.com/pricing), fila «Repository rules»: «Free: Public repositories», leída el 13 de diciembre). **Calvin la activa** (13 de diciembre). La regla propuesta: exigir PR con los cuatro jobs de la CI en verde y bloquear el push forzado y el borrado; **sin** exigir aprobación, para que la maestra siga fusionando staging (07 §9).
3. **Dependabot no cubre las librerías.** `.github/dependabot.yml` sólo vigila `github-actions` y `docker`; ni Python (`uv.lock`) ni npm (`frontend/package-lock.json`). `pip-audit` sí corre en la CI (`ci.yml:108-114`); `npm audit` no, aunque 05 §6 lo exige → **T-4.10**.
4. **La API arranca abierta si falta `ENTORNO`.** `Settings.ENTORNO` vale `desarrollo` por defecto (`app/core/config.py:80`). Sin la variable: Swagger, `/almacen` y ninguna validación de `SECRET_KEY` ni del secreto del borde. El `Dockerfile` no fija el valor, y `scripts/predespliegue.py` no lo comprueba → **T-4.10** (anotado en T-4.1 desde T-1.1 y T-1.7).
5. **Las cuentas de las personas** son el eslabón más débil: 2FA en GitHub, Cloudflare, Railway, Google/Firebase, la consola de Claude y el registrador del dominio (05 §6, «Cuentas»). Más un tope de gasto en la consola de Claude.
6. **Ya anotado en T-4.1 y sin hacer:** límite de velocidad de `/admin` (60 por minuto por operador y techo por IP), cuota diaria de importaciones, tope de restaurantes por cuenta, 413 global antes de leer el cuerpo, y la guarda de origen de los `POST` sin cuerpo del comensal (hoy dependen de `SameSite=Lax`).
7. **Lo que ya está y la lista no menciona:** cabeceras de seguridad y CSP sin `unsafe-inline` (T-0.6), cookies `HttpOnly; Secure; SameSite`, guarda de origen en `/op` (`RutaOp`), acciones de la CI fijadas por SHA y las imágenes base por digest, `pip-audit`, logs sin código de mesa ni PIN, IP del cliente sólo con la cabecera secreta del borde (T-2.8), y envoltura de error sin detalles internos.
8. **Planeado en la Fase 4:** avisos y monitoreo (T-4.2), una restauración de respaldo probada (T-4.3) y aviso de privacidad y términos (T-4.5).

## 3. Lo que sólo Calvin puede hacer, en los paneles

| Acción | Dónde | Por qué |
|---|---|---|
| 2FA en todas las cuentas de §2.5 | Cada servicio | Una contraseña robada no basta para entrar. |
| Protección de `master` (§2.2) | GitHub → Settings → Rules → Rulesets | Gratis mientras el repositorio sea público. Esta sesión no puede leer ni escribir reglas: la API se lo niega. |
| *Secret scanning* y *push protection* | GitHub → Settings → Code security | Gratis en un repositorio público; bloquea un push con una llave. |
| Tope de gasto mensual | Consola de Claude | Acota lo que costaría un abuso de la importación. |
| Proxy TCP público apagado en Postgres | Railway → Postgres → Settings → Networking | La base sólo se alcanza por la red interna. |
| Llave de Firebase restringida a los dominios de Carta | Google Cloud → APIs → Credenciales | Nadie usa la llave pública desde otro sitio. |

## 4. Pasar el repositorio a privado (decisión de Calvin del 13 de diciembre)

**Cuándo:** con la primera versión que se vaya a sacar a restaurantes (T-4.8), y antes del primer restaurante real. **Qué cambia, a confirmar en la documentación de GitHub al hacerlo:**

- En un repositorio público los minutos de Actions son gratis. En uno privado cuentan contra lo que incluye el plan: 12 USD al mes en el gratuito, unos 2 000 minutos de Linux a 0.006 USD el minuto. Lo que pase de ahí se cobra con un método de pago registrado, y se bloquea sin él ([facturación de Actions](https://docs.github.com/en/billing/managing-billing-for-your-products/managing-billing-for-github-actions/about-billing-for-github-actions), leída el 13 de diciembre). Con el consumo medido (§5), el mes del 13 de noviembre al 13 de diciembre habría costado unos 26 USD de excedente.
- En privado, las ramas protegidas de una cuenta personal piden GitHub Pro ([planes de GitHub](https://docs.github.com/en/get-started/learning-about-github/githubs-plans)). La página de precios sólo da las reglas de repositorio gratis en público ([precios](https://github.com/pricing)). Lo mismo pasa con el escaneo de secretos ([GitHub Secret Protection](https://docs.github.com/en/code-security/secret-scanning/introduction/about-secret-scanning)). Hay que decidir si se paga o se sustituye por la CI (el escaneo de secretos de T-4.10 ya corre ahí).
- La imagen en GHCR y los enlaces públicos al repositorio (README, informes) dejan de verse sin sesión.

## 5. Datos por conseguir

| Dato | Para qué | Cómo se obtiene |
|---|---|---|
| Minutos de Actions al mes | Saber si el repositorio privado cabe en la cuota gratuita | **Medido el 13 de diciembre:** 738 corridas y 6 326 minutos de jobs en 30 días (API de corridas y jobs, cada job redondeado hacia arriba al minuto; detalle en la fila «Calvin (ciberseguridad básica)» de 04 §11). Es un mes de mucho desarrollo, con la Fase 3 en olas: se vuelve a medir antes de pasar a privado. |
| Que el proxy TCP de Postgres está apagado en staging y en producción | Punto 14 | Calvin en el panel de Railway. |
| Estado de 2FA en cada cuenta | §2.5 | Calvin, cuenta por cuenta. |
