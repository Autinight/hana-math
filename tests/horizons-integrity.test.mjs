import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { intactArtifact } from '../packages/hana-math/horizons/integrity.mjs';

// Use the actual writer and extractor, not a JS copy of their hash recipe.
const { goal, multi, detached, repeated } = JSON.parse(execFileSync('python3.12', ['-B', '-c', String.raw`
import copy, json, tempfile
from pathlib import Path
from hana_math_engine.core.factgraph import FactGraph
from hana_math_engine.proof_artifact import compute_content_hash, extract_closure

with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp)
    graph = FactGraph(root)
    project = 'project-horizons'
    def add(statement, predecessors=(), **kwargs):
        return graph.add(problem_id=project, author='合成作者', statement=statement,
                         proof='由引理 [甲]，\n' + r'代入 $\int_\Sigma |A|^2$，得 "结论"。',
                         predecessors=predecessors, **kwargs)

    ref = {'key': '甲', 'title': '极小曲面 𝛴', 'year': 2026,
           'notes': [{'𝛴': True, '\ue000': None, '10': 1e-5, '2': '第二项'}]}
    base = add(r'设 $\Sigma \subset \mathbb{R}^3$。',
               glossary_introduces={'𝛴': '曲面', '\ue000': '私用区', '10': '十', '2': '二'},
               external_refs=[ref, {'key': '乙', 'title': '曲率估计'}])
    mid = add('辅助估计', [base], external_refs=[ref])
    left = add('左侧结论', sorted([base, mid], reverse=True))
    right = add('右侧结论', [base])
    duplicate = add('重复前驱', [base, base])
    def extract(roots, kind, target):
        return extract_closure(root, project_id=project, root_fact_ids=roots,
                               artifact_kind=kind, target_statement=target)

    multi = extract(sorted([left, right], reverse=True), 'independent_result', '两项结论 𝛴')
    detached = copy.deepcopy(multi)
    detached['rootFactIds'] = detached['proofManifest']['rootFactIds'] = [left]
    detached['contentHash'] = compute_content_hash(
        artifact_kind=detached['artifactKind'], target_statement=detached['targetStatement'],
        root_fact_ids=[left], facts=detached['facts'], definitions=detached['definitions'])
    print(json.dumps(dict(goal=extract([left], 'goal_proof', '左侧结论'), multi=multi, detached=detached,
                          repeated=extract([duplicate], 'goal_proof', '重复前驱')),
                     ensure_ascii=False))
`], {
  env: { ...process.env, PYTHONPATH: fileURLToPath(new URL('../engine/src/', import.meta.url)) },
  encoding: 'utf8', timeout: 15_000,
}));

test('matches Python extract_closure for single and multiple roots, without mutation or live-state checks', () => {
  assert.equal(goal.targetStatement, '左侧结论');
  assert.equal(multi.definitions['𝛴'], '曲面');
  assert.equal(multi.facts[0].externalRefs[0].notes[0]['10'], 1e-5);
  for (const artifact of [goal, multi]) {
    const before = structuredClone(artifact);
    assert.equal(intactArtifact(artifact), true);
    assert.deepEqual(artifact, before);
    const saved = { ...artifact, artifactId: 'pa-0123456789ab', currentValidity: { status: 'invalid' },
      isCanonical: true, coversOriginalGoal: false, targetStatement: `\x1c\u0085${artifact.targetStatement}\u3000` };
    saved.facts = saved.facts.map(f => ({ ...f, intuition: '不计入数学内容', author: '另一作者' }));
    assert.equal(intactArtifact(saved), true);
  }
});

function rejectChanges(changes) {
  for (const [name, change] of Object.entries(changes)) {
    const a = structuredClone(goal);
    change(a, a.facts[0], a.facts.at(-1), a.proofManifest);
    assert.equal(intactArtifact(a), false, name);
  }
}

test('rejects changed mathematics, even with unchanged file digests and agreeing reference summaries', () => {
  rejectChanges({
    hash: a => { a.contentHash = '0'.repeat(64); },
    kind: a => { a.artifactKind = 'independent_result'; },
    target: a => { a.targetStatement += '！'; },
    statement: (_, base) => { base.statement += '！'; },
    proof: (_, base) => { base.proof += '\n又一步'; },
    order: (_, base, last) => last.predecessors.reverse(),
    term: (a, base) => { a.definitions['𝛴'] = base.glossaryIntroduces['𝛴'] = '新定义'; },
    reference: (a, base) => {
      const citation = a.externalRefs.find(ref => ref.key === '乙');
      citation.title = base.externalRefs[1].title = '改写';
    },
    referenceOrder: (_, base) => base.externalRefs.reverse(),
    unicode: a => { a.targetStatement = `\ufeff${a.targetStatement}`; },
  });
});

test('requires an exact rooted DAG and complete digest map, independently of contentHash', () => {
  assert.equal(intactArtifact(detached), false, 'disconnected branch with matching Python hash');
  assert.equal(intactArtifact(repeated), false, 'duplicate predecessor with matching Python hash');
  rejectChanges({
    missingRoot: (a, base, last, m) => { delete m.rootFactIds; },
    wrongRoot: (a, base, last, m) => { m.rootFactIds = [base.factId]; },
    duplicateRoot: (a, base, last, m) => { a.rootFactIds.push(last.factId); m.rootFactIds.push(last.factId); },
    duplicateId: (a, base, last, m) => { m.closureFactIds[1] = base.factId; },
    duplicateFact: (a, base) => { a.facts[1] = base; },
    missingFact: a => a.facts.pop(),
    swappedClosure: (a, base, last, m) => m.closureFactIds.reverse(),
    forwardEdge: (a, base, last, m) => { a.facts.reverse(); m.closureFactIds.reverse(); },
    extraDigest: (a, base, last, m) => { m.factDigests['0000000000000000'] = base.sha256; },
    missingDigest: (a, base, last, m) => { delete m.factDigests[base.factId]; },
    differentDigest: (_, base, last) => { base.sha256 = last.sha256; },
    duplicateDigest: (a, base, last, m) => { base.sha256 = m.factDigests[base.factId] = last.sha256; },
    invalidDigest: (a, base, last, m) => { base.sha256 = m.factDigests[base.factId] = 'x'.repeat(64); },
    factCount: (a, base, last, m) => { m.factCount++; },
    edgeCount: (a, base, last, m) => { m.edgeCount--; },
    depth: (a, base, last, m) => { m.maxDepth = last.depth = 1; },
    duplicateEdge: a => { a.edges[0] = a.edges[1]; },
    missingEdge: a => { delete a.edges[0]; },
    missingCitation: a => { delete a.externalRefs[0]; },
  });
});

test('fails closed on malformed or incomplete records, including missing empty collections', () => {
  for (const value of [null, undefined, true, {}, [], 'artifact', { ...goal, facts: [null] }]) {
    assert.equal(intactArtifact(value), false);
  }
  rejectChanges({
    version: a => { delete a.schemaVersion; },
    manifest: a => { delete a.proofManifest; },
    definitions: a => { delete a.definitions; },
    omittedBody: (_, base) => { delete base.proof; },
    predecessors: (_, base) => { delete base.predecessors; },
    glossary: (_, base, last) => { delete last.glossaryIntroduces; },
    refs: (_, base, last) => { delete last.externalRefs; },
    invalidUnicode: (_, base) => { base.statement += '\ud800'; },
    invalidNumber: (_, base) => { base.externalRefs[0].year = NaN; },
  });
});
