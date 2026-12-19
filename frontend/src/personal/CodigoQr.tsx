import { useEffect, useState } from 'react';

import estilos from './Personal.module.css';

const MARGEN = 4; // módulos de zona de silencio que pide el estándar

/**
 * El QR del código, dibujado en el teléfono. Lleva el texto **tal cual** (`XXXX-XXXX`), nunca una URL: leído con una
 * cámara no abre nada, y el panel del dueño sólo acepta un QR cuyo texto sea exactamente el código. El generador entra
 * por `import()` (sólo en el trozo de `/staff`) y, mientras llega, el código escrito ya se ve.
 */
export function CodigoQr({ codigo, modo = 'Alphanumeric', etiqueta }: { codigo: string; modo?: 'Alphanumeric' | 'Byte'; /** Lo que lee el lector de pantalla: sin él, «Código QR de <código>». Un texto secreto (la llave de la mesa) lleva siempre la suya. */ etiqueta?: string }) {
  const [trazo, setTrazo] = useState<{ lado: number; d: string } | null>(null);
  useEffect(() => {
    let vivo = true;
    setTrazo(null);
    void import('qrcode-generator')
      .then(({ default: qrcode }) => {
        if (!vivo) return;
        const qr = qrcode(0, 'M');
        qr.addData(codigo, modo);
        qr.make();
        const n = qr.getModuleCount();
        let d = '';
        for (let f = 0; f < n; f++) for (let c = 0; c < n; c++) if (qr.isDark(f, c)) d += `M${c + MARGEN} ${f + MARGEN}h1v1h-1z`;
        setTrazo({ lado: n + MARGEN * 2, d });
      })
      .catch(() => {
        // Sin QR el código escrito basta: el dueño lo teclea.
      });
    return () => {
      vivo = false;
    };
  }, [codigo, modo]);
  if (!trazo) return null;
  return (
    <svg className={estilos.qr} viewBox={`0 0 ${trazo.lado} ${trazo.lado}`} role="img" aria-label={etiqueta ?? `Código QR de ${codigo}`} shapeRendering="crispEdges">
      <rect width={trazo.lado} height={trazo.lado} fill="#ffffff" />
      <path d={trazo.d} fill="#1a1a1a" />
    </svg>
  );
}
