// Lambang Rancang. Bentuk dan alasannya ada di logo-shape.js — berkas ini hanya
// merendernya.
//
// Warna diambil dari tema yang sedang berlaku: balok teratas memakai var(--accent),
// dua di bawahnya currentColor dengan opasitas menurun. Jadi lambang ini ikut
// berganti sendiri saat tema terang/gelap ditukar, tetap terbaca kalau dicetak
// satu warna, dan tidak butuh berkas gambar kedua.

import { BAR, STEPS, VIEWBOX } from './logo-shape.js';

export default function Logo({ size = 24, className = '', title = 'Rancang' }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${VIEWBOX} ${VIEWBOX}`}
      className={className}
      role="img"
      aria-label={title}
      focusable="false"
    >
      {STEPS.map((s) => (
        <rect
          key={s.y}
          x={s.x}
          y={s.y}
          width={BAR.w}
          height={BAR.h}
          rx={BAR.rx}
          fill={s.accent ? 'var(--accent)' : 'currentColor'}
          {...(s.accent ? {} : { opacity: s.opacity })}
        />
      ))}
    </svg>
  );
}
