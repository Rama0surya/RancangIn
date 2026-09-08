const rtf = new Intl.RelativeTimeFormat('id', { numeric: 'auto' });

const UNITS = [
  ['year', 31536000],
  ['month', 2592000],
  ['day', 86400],
  ['hour', 3600],
  ['minute', 60]
];

/** "3 hari lalu". Selisih di bawah satu menit disebut "baru saja". */
export function relativeTime(iso) {
  if (!iso) return '';
  const seconds = (new Date(iso).getTime() - Date.now()) / 1000;
  const abs = Math.abs(seconds);
  if (abs < 60) return 'baru saja';
  for (const [unit, size] of UNITS) {
    if (abs >= size) return rtf.format(Math.round(seconds / size), unit);
  }
  return 'baru saja';
}

export function dateTime(iso) {
  if (!iso) return '';
  return new Date(iso).toLocaleString('id-ID', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
}

export function bytes(n) {
  if (!n) return '0 B';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** Angka kredit selalu kecil; tampilkan cukup desimal agar tidak jadi 0,00. */
export function credits(n) {
  const v = Number(n || 0);
  if (v === 0) return '0';
  if (v < 0.001) return v.toExponential(1);
  return v.toFixed(v < 1 ? 4 : 2);
}

export function compactNumber(n) {
  return new Intl.NumberFormat('id', { notation: 'compact', maximumFractionDigits: 1 }).format(Number(n || 0));
}
