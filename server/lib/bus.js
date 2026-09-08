// Papan pengumuman dalam proses. Dipakai supaya perubahan status task yang datang
// dari CLI langsung muncul di papan Kanban yang sedang terbuka di browser, tanpa
// polling. Cakupannya satu proses — cukup, karena aplikasi ini memang satu proses.

import { EventEmitter } from 'node:events';

const emitter = new EventEmitter();
// Satu plan yang dibuka di banyak tab plus beberapa aliran sekaligus mudah
// melewati batas bawaan 10 pendengar; batasnya dinaikkan supaya tidak ada
// peringatan kebocoran palsu.
emitter.setMaxListeners(200);

const topic = (planId) => `plan:${planId}`;

export function publish(planId, event, payload) {
  emitter.emit(topic(planId), { event, payload, at: Date.now() });
}

/** Mengembalikan fungsi untuk berhenti berlangganan. */
export function subscribe(planId, handler) {
  emitter.on(topic(planId), handler);
  return () => emitter.off(topic(planId), handler);
}

export function listenerCount(planId) {
  return emitter.listenerCount(topic(planId));
}
