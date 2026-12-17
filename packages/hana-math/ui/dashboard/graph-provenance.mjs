const BASE_KEYS = ['parentProjectId', 'seedFactIds', 'imports'];
const CLOSURE_KEYS = [...BASE_KEYS, 'seedMode', 'invalidatedSeedFactIds'];
const factId = id => typeof id === 'string' && /^[a-f0-9]{16}$/.test(id);

export function validGraphProvenance(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const closure = Object.hasOwn(value, 'seedMode');
  const keys = closure ? CLOSURE_KEYS : BASE_KEYS;
  if (Object.keys(value).length !== keys.length || !keys.every(key => Object.hasOwn(value, key))) return false;
  const { parentProjectId, seedFactIds, imports, invalidatedSeedFactIds } = value;
  if (!Array.isArray(imports) || imports.length > 256 || !Array.isArray(seedFactIds) || !seedFactIds.every(factId)) return false;
  if (!closure) return parentProjectId === null || typeof parentProjectId === 'string';
  if (value.seedMode !== 'closure_dag' || typeof parentProjectId !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(parentProjectId)
    || !seedFactIds.length || seedFactIds.length > 512 || !Array.isArray(invalidatedSeedFactIds)) return false;
  const seeds = new Set(seedFactIds);
  return seeds.size === seedFactIds.length && invalidatedSeedFactIds.every(id => seeds.has(id))
    && new Set(invalidatedSeedFactIds).size === invalidatedSeedFactIds.length;
}
