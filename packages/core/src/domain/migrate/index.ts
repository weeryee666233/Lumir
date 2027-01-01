/** Schema migration & validation barrel (v1-v5). */

export {
  DEFAULT_AI_PREFS,
  sanitizeAiPrefsForExport,
} from './legacy';
export {
  validateSnapshot,
  normalizeDb,
  repairFutureCaptures,
} from './normalize';
