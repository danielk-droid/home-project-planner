import { TOWN } from './town.js';
// Project state model shared by the app shell and the regression tests.
// Pure logic only: no DOM access, no UI, no regulatory rules.

// Each town keeps its own saved projects, so a plan never reopens under another town's rules.
export const STORAGE_PREFIX = TOWN.storagePrefix;
export const PROJECT_RETENTION_DAYS = 30;
export const PROJECT_RETENTION_MS = PROJECT_RETENTION_DAYS * 24 * 60 * 60 * 1000;

// A brand new project must never inherit anything from a previous one.
// Every new project receives its own generated id at creation time. The id is
// independent of address, project type, answers, or any other user input.
export function createEmptyProjectState() {
  return {
    id: newProjectId(),
    type: null,
    property: null,
    answers: {},
    selectedCatalogId: null,
    clarifierState: {},
    clarificationMeta: {},
    clarifierQuestionMemory: {},
    questionIndex: 0,
    editingFromReview: false,
    steps: []
  };
}

export function newProjectId() {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
  } catch {}
  return 'p-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}

export function storageKeyForId(id) {
  return STORAGE_PREFIX + id;
}

// Safe wrapper around a Storage-like backend (localStorage).
export function createStorage(backend) {
  const available = (() => {
    try {
      if (!backend) return false;
      const probe = '__nhpp_storage_test__';
      backend.setItem(probe, '1');
      backend.removeItem(probe);
      return true;
    } catch {
      return false;
    }
  })();

  return {
    available,
    get(key) { if (!available) return null; try { return backend.getItem(key); } catch { return null; } },
    set(key, value) { if (!available) return false; try { backend.setItem(key, value); return true; } catch { return false; } },
    remove(key) { if (!available) return false; try { backend.removeItem(key); return true; } catch { return false; } },
    length() { if (!available) return 0; try { return backend.length; } catch { return 0; } },
    key(index) { if (!available) return null; try { return backend.key(index); } catch { return null; } }
  };
}

function parse(value) {
  try { return JSON.parse(value); } catch { return null; }
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validSaved(saved) {
  return Boolean(
    isPlainObject(saved) &&
    typeof saved.type === 'string' && saved.type &&
    isPlainObject(saved.property) &&
    typeof saved.property.resolvedAddress === 'string' && saved.property.resolvedAddress
  );
}

function idFromKey(key) {
  return typeof key === 'string' && key.startsWith(STORAGE_PREFIX) ? key.slice(STORAGE_PREFIX.length) || null : null;
}

// Older or hand-edited records may lack an id, carry an id that does not match
// their storage key, or hold fields of the wrong shape. The storage key is the
// authority for identity so re-saving always updates the same record, and
// malformed optional fields are replaced with safe empty values.
function normalizeSaved(saved, key) {
  if (!validSaved(saved)) return null;
  const keyId = idFromKey(key);
  if (keyId) saved.id = keyId;
  if (!isPlainObject(saved.answers)) saved.answers = {};
  if (!Array.isArray(saved.steps)) saved.steps = [];
  saved.steps = saved.steps.filter(isPlainObject);
  for (const field of ['clarifierState', 'clarificationMeta', 'clarifierQuestionMemory']) {
    if (!isPlainObject(saved[field])) saved[field] = {};
  }
  return saved;
}

export function allSavedKeys(store) {
  const keys = [];
  for (let i = 0; i < store.length(); i++) {
    const key = store.key(i);
    if (key?.startsWith(STORAGE_PREFIX)) keys.push(key);
  }
  return keys;
}

export function listSavedProjects(store, now = Date.now()) {
  const items = [];
  if (!store.available) return items;
  for (const key of allSavedKeys(store)) {
    const saved = normalizeSaved(parse(store.get(key)), key);
    if (!saved) continue;
    const lastUpdated = Date.parse(saved.updatedAt || '') || 0;
    const expiresAt = Date.parse(saved.expiresAt || '') || (lastUpdated + PROJECT_RETENTION_MS);
    if (!lastUpdated || expiresAt <= now) {
      store.remove(key);
      continue;
    }
    if (!saved.expiresAt) saved.expiresAt = new Date(expiresAt).toISOString();
    saved.storageKey = key;
    items.push(saved);
  }
  return items.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
}

// Backup files made before towns were recorded are all Newton's.
export function isFromAnotherTown(saved) {
  return (saved?.town || 'newton') !== TOWN.id;
}

export function loadProject(store, key) {
  return normalizeSaved(parse(store.get(key)), key);
}

export function removeProject(store, key) {
  return store.remove(key);
}

// Saves the complete project under its generated id. Re-saving the same project
// (same id) updates its record; a project without an id gets a new one. Two
// projects never merge because they share an address or project type.
export function saveProject(store, project, now = Date.now()) {
  if (!store.available || !validSaved(project)) return null;
  const id = project.id || newProjectId();

  const record = {
    id,
    town: TOWN.id,
    type: project.type,
    property: project.property,
    answers: isPlainObject(project.answers) ? JSON.parse(JSON.stringify(project.answers)) : {},
    selectedCatalogId: project.selectedCatalogId || project.answers?.projectCatalogId || null,
    projectCatalogLabel: project.projectCatalogLabel || project.answers?.projectCatalogLabel || null,
    clarifierState: project.clarifierState ? JSON.parse(JSON.stringify(project.clarifierState)) : {},
    clarificationMeta: project.clarificationMeta ? JSON.parse(JSON.stringify(project.clarificationMeta)) : {},
    clarifierQuestionMemory: project.clarifierQuestionMemory
      ? JSON.parse(JSON.stringify(project.clarifierQuestionMemory))
      : {},
    steps: (Array.isArray(project.steps) ? project.steps : []).filter(isPlainObject).map(step => ({ ...step })),
    planGenerated: project.planGenerated !== false,
    updatedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + PROJECT_RETENTION_MS).toISOString()
  };

  const key = storageKeyForId(id);
  store.set(key, JSON.stringify(record));
  record.storageKey = key;
  return record;
}

// Rebuilds a full in-memory project state from a saved record, with no
// reference shared with the stored object or with any other project.
export function restoreProjectState(saved) {
  const state = createEmptyProjectState();
  if (!validSaved(saved)) return state;
  const clone = normalizeSaved(JSON.parse(JSON.stringify(saved)), saved.storageKey);
  state.id = clone.id || null;
  state.type = clone.type;
  state.property = clone.property;
  state.answers = clone.answers || {};
  state.selectedCatalogId = clone.selectedCatalogId || clone.answers?.projectCatalogId || null;
  state.clarifierState = clone.clarifierState || {};
  state.clarificationMeta = clone.clarificationMeta || {};
  state.clarifierQuestionMemory = clone.clarifierQuestionMemory || {};
  state.steps = clone.steps || [];
  state.questionIndex = 0;
  state.editingFromReview = false;
  return state;
}
