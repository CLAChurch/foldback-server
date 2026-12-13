import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const limit = 200;
export const connectionNames = {
  pco: 'Planning Center',
  propresenter: 'ProPresenter',
  'grass-valley-t2': 'Grass Valley T2',
};

export function createToolsLog(directory) {
  const file = join(directory, 'tools-log.json');
  let entries = [];
  try {
    const saved = JSON.parse(readFileSync(file, 'utf8'));
    if (Array.isArray(saved)) entries = saved.slice(-limit);
  } catch { /* A log file is optional and never prevents Foldback from starting. */ }
  const observed = new Map();

  function record(source, message, level = 'info', at = new Date().toISOString()) {
    entries = [...entries.slice(1 - limit), { at, level, source, message }];
    try {
      writeFileSync(file + '.tmp', JSON.stringify(entries), { mode: 0o600 });
      renameSync(file + '.tmp', file);
    } catch { /* The current session can still read its in-memory log. */ }
  }

  function observe(key, source, message, level, at) {
    if (observed.get(key) === message) return;
    observed.set(key, message);
    if (message) record(source, message, level, at);
  }

  return { record, observe, entries: () => entries.toReversed() };
}
