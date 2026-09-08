// Menyaring peringatan "SQLite is an experimental feature" supaya log Docker tetap bersih.
// Modul ini WAJIB di-import sebelum modul apa pun yang menyentuh node:sqlite.

const original = process.emitWarning;

process.emitWarning = function (warning, ...rest) {
  const text = typeof warning === 'string' ? warning : warning?.message || '';
  if (/SQLite is an experimental feature/i.test(text)) return;
  return original.call(process, warning, ...rest);
};
