import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const engineSource = fileURLToPath(new URL('../../engine/src', import.meta.url));
export const proofPython = process.env.HANA_TEST_DASHBOARD_PYTHON ?? 'python3.12';

function runPython(script, input) {
  const output = execFileSync(proofPython, ['-B', '-c', script], {
    env: { ...process.env, PYTHONPATH: engineSource },
    input: JSON.stringify(input), encoding: 'utf8', maxBuffer: 8 * 1024 * 1024,
  });
  return JSON.parse(output);
}

// Seed a synthetic graph in dependency order. Only the real FactGraph assigns IDs.
export function seedFacts(sharedRoot, projectId, specs, existingIds = {}) {
  return runPython(`
import json, sys
from pathlib import Path
from hana_math_engine.core.factgraph import FactGraph

req = json.load(sys.stdin)
graph = FactGraph(Path(req['sharedRoot']))
ids = req['existingIds']
for item in req['specs']:
    ids[item['key']] = graph.add(
        problem_id=req['projectId'],
        author=item.get('author', 'worker-1'),
        predecessors=[ids[key] for key in item.get('preds', [])],
        glossary_introduces=item.get('glossary', {}),
        external_refs=item.get('external_refs', []),
        statement=item['statement'],
        proof=item.get('proof', 'Complete synthetic proof.'),
        intuition=item.get('intuition', ''),
    )
json.dump(ids, sys.stdout)
`, { sharedRoot, projectId, specs, existingIds });
}

export function proofCoreCaller(dataDir, runId, author = 'refinement-test') {
  return async (projectId, operation, args = {}) => {
    const { ok, result, error } = runPython(`
import json, sys
from pathlib import Path
from hana_math_engine.research import dispatch

req = json.load(sys.stdin)
json.dump(dispatch(Path(req['dataDir']), req['request']), sys.stdout, ensure_ascii=False)
`, { dataDir, request: {
      schemaVersion: 1, requestId: randomUUID(), operation, arguments: args,
      context: { projectId, runId, author, role: 'main' },
    } });
    if (!ok) throw Object.assign(new Error(error?.message || error?.code || 'core_error'), { code: error?.code, coreError: error });
    return result;
  };
}
