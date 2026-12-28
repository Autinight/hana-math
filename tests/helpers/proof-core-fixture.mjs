import assert from 'node:assert/strict';
import { verifyCoverage } from '../../packages/hana-math/proof/coverage.mjs';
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

// Read the delivered ZIP, not the exporter's own list of intended entries.
export function readProofZip(zipBytes, artifactId) {
  return JSON.parse(execFileSync(proofPython, ['-I', '-B', '-c', String.raw`
import io, json, sys, zipfile
root = 'proof-artifact-' + sys.argv[1] + '/'
files = {}
with zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())) as archive:
    for entry in archive.infolist():
        assert entry.filename.startswith(root), entry.filename
        name = entry.filename[len(root):]
        assert name not in files and '\\' not in name, name
        assert not {'', '.', '..'}.intersection(name.split('/')), name
        files[name] = archive.read(entry).decode('utf-8')  # Full reads verify CRC.
json.dump(files, sys.stdout)
`, artifactId], { input: zipBytes, encoding: 'utf8' }));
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

// Revocation is proof-aware. Seed those baselines through the actual
// Objective submission protocol and retain legacy fixtures for historical reads.
export function seedObjectiveFacts(sharedRoot, projectId, specs) {
  return runPython(`
import json, sys, uuid
from pathlib import Path
from hana_math_engine.research import dispatch

req = json.load(sys.stdin)
root = Path(req['sharedRoot']).parents[3]
ctx = dict(projectId=req['projectId'], runId='control-fixture', role='worker', workerId='worker-1', author='worker-1')
ids = {}

def invoke(operation, args, **extra):
    result = dispatch(root, dict(schemaVersion=1, requestId=str(uuid.uuid4()), operation=operation,
                                 arguments=args, context=ctx, **extra))
    assert result['ok'], result
    return result['result']

for item in req['specs']:
    args = dict(objective_id='obj-1', title=item['key'], statement=item['statement'],
                proof=item.get('proof', 'Complete synthetic proof.'),
                predecessors=[ids[k] for k in item.get('preds', [])])
    prep = invoke('prepare_submission', args)
    result = invoke('fact_submit', args, verification=dict(candidateDigest=prep['candidateDigest'],
        predecessorDigests=prep['predecessorDigests'], verifierSessionId='verifier-fixture',
        report=dict(verdict='correct', verification_report=dict(summary='Synthetic review.', critical_errors=[], gaps=[]),
                    repair_hints='')))
    assert result['accepted'] and result['proof_id'], result
    ids[item['key']] = result['fact_id']
json.dump(ids, sys.stdout)
`, { sharedRoot, projectId, specs });
}

function dispatch(dataDir, {
  projectId, operation, args = {}, role = 'main', runId = 'run-fixture', author = 'saved-main', workerId, verification,
}) {
  return runPython(`
import json, sys
from pathlib import Path
from hana_math_engine.research import dispatch

req = json.load(sys.stdin)
json.dump(dispatch(Path(req['dataDir']), req['request']), sys.stdout, ensure_ascii=False)
`, { dataDir, request: {
    schemaVersion: 1, requestId: randomUUID(), operation, arguments: args,
    context: { projectId, runId, author, role, workerId }, verification,
  } });
}

export function proofCoreCaller(dataDir, runId, author = 'refinement-test') {
  return async (projectId, operation, args = {}) => {
    const { ok, result, error } = dispatch(dataDir, { projectId, operation, runId, author, args });
    if (!ok) throw Object.assign(new Error(error.message), { code: error.code, coreError: error });
    return result;
  };
}

export const approveCoverage = async () => ({
  verdict: 'correct', summary: 'Joint implication verified.', verifierSessionId: 'coverage-fixture',
});

// Supply the recorded verdict when exercising a service below the Goal controller.
export async function completedProof(dataDir, projectId, targetStatement, rootFactIds) {
  const candidateExtracted = await proofCoreCaller(dataDir, 'control-fixture')(projectId, 'proof_artifact_extract',
    { rootFactIds, targetStatement, artifactKind: 'goal_proof' });
  const goalId = 'goal-1';
  const { attestation } = await verifyCoverage(approveCoverage, { projectId, goalId, candidateExtracted });
  return { goalId, completionFactIds: rootFactIds, completionCoverage: attestation };
}

// The App bridge wraps Core errors, unlike a direct Python caller.
export async function dispatchRealCore(dataDir, request) {
  const { ok, result, error } = dispatch(dataDir, request);
  if (!ok) throw Object.assign(new Error(error.message), {
    code: 'RESEARCH_RUNTIME_REJECTED', operation: request.operation, coreCode: error.code, coreError: error,
  });
  return result;
}

export function proofCore(dataDir) {
  return {
    call: (binding, operation, args) => dispatchRealCore(dataDir, { ...binding, operation, args }),
    dispose: async () => ({ confirmed: true }),
  };
}

export async function submitProof(dataDir, projectId, {
  statement, proof = 'Complete synthetic proof.', predecessors = [], objectiveId,
  glossary_introduces = {}, external_refs = [], author = 'worker-1', workerId = 'worker-1',
}) {
  const args = {
    statement, proof, predecessors, external_refs, intuition: '',
    ...(objectiveId ? { objective_id: objectiveId, title: statement } : { glossary_introduces }),
  };
  const binding = { projectId, args, role: 'worker', author, workerId, runId: `run-${randomUUID()}` };
  const prep = await dispatchRealCore(dataDir, { ...binding, operation: 'prepare_submission' });
  const result = await dispatchRealCore(dataDir, {
    ...binding, operation: 'fact_submit',
    verification: {
      candidateDigest: prep.candidateDigest, predecessorDigests: prep.predecessorDigests,
      verifierSessionId: 'verifier-fixture',
      report: {
        verdict: 'correct',
        verification_report: { summary: 'Synthetic review.', critical_errors: [], gaps: [] },
        repair_hints: '',
      },
    },
  });
  assert.ok(result.accepted && result.fact_id);
  if (objectiveId) assert.ok(result.proof_id);
  return result;
}

export async function submitVerifiedFact(dataDir, projectId, args) {
  return (await submitProof(dataDir, projectId, args)).fact_id;
}
