import { useEffect, useState } from 'react';

const MARGEN = 4; // módulos de zona de silencio que pide el estándar

interface Props {
  /** Lo que lleva el QR, **tal cual**. */
  texto: string;
  /** `Alphanumeric` para un código `XXXX-XXXX`; `Byte` para un enlace. */
  modo: 'Alphanumeric' | 'Byte';
  /** Lo que lee el lector de pantalla. Con un texto secreto (la llave de la mesa) la etiqueta no lo lleva. */
  etiqueta: string;
  className: string | undefined;
}

/**
 * Un QR dibujado en el teléfono (el de la llave de la mesa, AC-42.5, y el del código de un aparato). `qrcode-generator`
 * entra por `import()`: no está en el paquete de entrada y sólo se pide al enseñar un QR. Mientras llega el trazo, lo
 * escrito al lado ya se ve; si no llega, basta con eso. Sólo vive en pantalla: no se escribe en ningún almacén.
 */
export function CodigoQr({ texto, modo, etiqueta, className }: Props) {
  const [trazo, setTrazo] = useState<{ lado: number; d: string } | null>(null);
  useEffect(() => {
    let vivo = true;
    setTrazo(null);
    void import('qrcode-generator')
      .then(({ default: qrcode }) => {
        if (!vivo) return;
        const qr = qrcode(0, 'M');
        qr.addData(texto, modo);
        qr.make();
        const n = qr.getModuleCount();
        let d = '';
        for (let f = 0; f < n; f++) for (let c = 0; c < n; c++) if (qr.isDark(f, c)) d += `M${c + MARGEN} ${f + MARGEN}h1v1h-1z`;
        setTrazo({ lado: n + MARGEN * 2, d });
      })
      .catch(() => {
        // Sin QR basta lo escrito: las seis cifras o el código.
      });
    return () => {
      vivo = false;
    };
  }, [texto, modo]);
  if (!trazo) return null;
  return (
    <svg className={className} viewBox={`0 0 ${trazo.lado} ${trazo.lado}`} role="img" aria-label={etiqueta} shapeRendering="crispEdges">
      <rect width={trazo.lado} height={trazo.lado} fill="#ffffff" />
      <path d={trazo.d} fill="#1a1a1a" />
    </svg>
  );
}
