#!/bin/sh
# Deja en $CRUCE_TRABAJO lo que usan los guiones: el árbol de v0.2.0 con sus propias dependencias.
#   CRUCE_TRABAJO=/tmp/carta-t473 sh preparar.sh [frontend]
# Con `frontend` instala también las del frontend de v0.2.0 y construye los dos builds (cruce 1).
set -eu
aqui=$(cd "$(dirname "$0")" && pwd)
hoy=$(cd "$aqui/../../../.." && pwd)
trabajo=${CRUCE_TRABAJO:-/tmp/carta-t473}
commit=cf12d50be36fa42a5a607c0669bac1c4377067af
[ "$(git -C "$hoy" rev-parse 'v0.2.0^{commit}')" = "$commit" ] || { echo "v0.2.0 no apunta a $commit" >&2; exit 1; }
git -C "$hoy" diff --quiet a4648ab -- app migrations scripts frontend deploy pyproject.toml uv.lock ||
  echo "AVISO: el código de este árbol no es el de a4648ab" >&2
mkdir -p "$trabajo"
if [ ! -d "$trabajo/v020/app" ]; then
  mkdir -p "$trabajo/v020"
  git -C "$hoy" archive "$commit" >"$trabajo/v020.tar"
  tar -x -C "$trabajo/v020" -f "$trabajo/v020.tar"
fi
(cd "$trabajo/v020" && env -u VIRTUAL_ENV uv sync --frozen --quiet)
if [ "${1:-}" = frontend ]; then
  [ -d "$trabajo/v020/frontend/node_modules" ] || npm --prefix "$trabajo/v020/frontend" ci --no-audit --no-fund
  [ -d "$hoy/frontend/node_modules" ] || npm --prefix "$hoy/frontend" ci --no-audit --no-fund
  # Los dos builds con un proveedor de acceso que no existe (los valores de frontend/scripts/frente.mjs).
  export VITE_FIREBASE_API_KEY=clave-falsa-de-guion VITE_FIREBASE_AUTH_DOMAIN=carta-guion.firebaseapp.com
  export VITE_FIREBASE_PROJECT_ID=carta-guion VITE_FIREBASE_APP_ID=1:1:web:guion VITE_SENTRY_DSN= VITE_SW_APAGADO=
  (cd "$trabajo/v020/frontend" && node node_modules/vite/bin/vite.js build --logLevel error) &
  mkdir -p "$trabajo/hoy"
  (cd "$hoy/frontend" && tar -c --exclude=./node_modules --exclude=./dist .) | tar -x -C "$trabajo/hoy"
  [ -e "$trabajo/hoy/node_modules" ] || ln -s "$hoy/frontend/node_modules" "$trabajo/hoy/node_modules"
  (cd "$trabajo/hoy" && node node_modules/vite/bin/vite.js build --logLevel error)
  wait
  [ -f "$trabajo/v020/frontend/dist/index.html" ] && [ -f "$trabajo/hoy/dist/panel.html" ]
  # Como en producción: v0.2.0 se construyó semanas antes (la fecha viaja en Last-Modified).
  find "$trabajo/v020/frontend/dist" -exec touch -d '30 days ago' {} +
fi
echo "listo: $trabajo"
