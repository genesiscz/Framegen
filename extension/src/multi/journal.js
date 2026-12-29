// What the small windows did and how long it took, for __framegenMultiLog() and the numbers in the panel.
const MAX = 600;
export function createJournal(log) {
  const entries = [], times = new Map();
  return {
    note(type, data = {}) { entries.push({ at: new Date().toISOString(), type, ...data }); if (entries.length > MAX) entries.splice(0, 100); },
    say(type, text, data = {}) { this.note(type, data); log('streams:', text); },
    /** one measurement in ms of something that happens again and again */
    time(name, ms) { const list = times.get(name) || []; list.push(Math.round(ms)); times.set(name, list.slice(-50)); },
    times: () => Object.fromEntries([...times].map(([name, list]) => { const s = [...list].sort((a, b) => a - b); return [name, { n: s.length, median: s[s.length >> 1], max: s[s.length - 1], last: list[list.length - 1] }]; })),
    entries,
  };
}
