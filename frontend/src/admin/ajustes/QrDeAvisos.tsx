import { useEffect, useState } from 'react';

import estilos from './Avisos.module.css';

const MARGEN = 4; // zona de silencio que pide el estándar

/** El QR de la dirección de la página de avisos, para abrirla con la cámara del iPhone. La dirección no es secreta. */
export function QrDeAvisos({ direccion }: { direccion: string }) {
  const [trazo, setTrazo] = useState<{ lado: number; d: string } | null>(null);
  useEffect(() => {
    let vivo = true;
    void import('qrcode-generator')
      .then(({ default: qrcode }) => {
        if (!vivo) return;
        const qr = qrcode(0, 'M');
        qr.addData(direccion, 'Byte');
        qr.make();
        const n = qr.getModuleCount();
        let d = '';
        for (let f = 0; f < n; f++) for (let c = 0; c < n; c++) if (qr.isDark(f, c)) d += `M${c + MARGEN} ${f + MARGEN}h1v1h-1z`;
        setTrazo({ lado: n + MARGEN * 2, d });
      })
      .catch(() => {
        // Sin QR queda la dirección escrita.
      });
    return () => {
      vivo = false;
    };
  }, [direccion]);
  if (!trazo) return null;
  return (
    <svg className={estilos.qr} viewBox={`0 0 ${trazo.lado} ${trazo.lado}`} role="img" aria-label="Código QR de la página de avisos" shapeRendering="crispEdges">
      <rect width={trazo.lado} height={trazo.lado} fill="#ffffff" />
      <path d={trazo.d} fill="#1a1a1a" />
    </svg>
  );
}
