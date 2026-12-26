import { directorAccess } from './helpers/objective-project-fixture.mjs';

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fixture } from './helpers/project-service-fixture.mjs';
import {
  MAX_PROJECT_REFERENCES,
  normalizeReferenceProjects,
  mergeReferenceProjects,
  detachReferenceProjects,
} from '../packages/hana-math/project-references.mjs';

const ASSISTANT_B = Object.freeze({
  callToken: 'assistant-b-ref-token',
  sessionId: 'assistant-b-ref-session',
  sessionPath: '/fixture/assistant-b-ref.jsonl',
});

test('project-references validation, merging and detaching', () => {
  const norm = normalizeReferenceProjects([
    { projectId: 'project-3d', label: '3D Proof', note: 'Use vector field construction' },
  ]);
  assert.equal(norm.length, 1);
  assert.equal(norm[0].projectId, 'project-3d');
  assert.equal(norm[0].label, '3D Proof');
  assert.equal(norm[0].note, 'Use vector field construction');

  // Self-reference and duplicates rejected
  assert.throws(() => normalizeReferenceProjects([{ projectId: 'project-self' }], { selfProjectId: 'project-self' }),
    { code: 'PROJECT_INVALID_INPUT' });
  assert.throws(() => normalizeReferenceProjects([{ projectId: 'project-a' }, { projectId: 'project-a' }]),
    { code: 'PROJECT_INVALID_INPUT' });

  // Merge updates existing note idempotently and adds new project
  const merged = mergeReferenceProjects(norm, normalizeReferenceProjects([
    { projectId: 'project-3d', note: 'Updated guidance note' },
    { projectId: 'project-2d', label: '2D Baseline' },
  ], { selfProjectId: 'project-4d' }));
  assert.deepEqual(merged.addedProjectIds, ['project-2d']);
  assert.deepEqual(merged.updatedProjectIds, ['project-3d']);
  assert.equal(merged.referenceProjects.length, 2);
  assert.equal(merged.referenceProjects.find(r => r.projectId === 'project-3d').note, 'Updated guidance note');

  // Cap enforced
  const many = Array.from({ length: MAX_PROJECT_REFERENCES }, (_, i) => ({ projectId: `project-ref-${i}` }));
  assert.throws(() => mergeReferenceProjects(many, normalizeReferenceProjects([{ projectId: 'project-overflow' }])),
    { code: 'PROJECT_REFERENCE_LIMIT_EXCEEDED' });

  // Detach removes cleanly
  const detached = detachReferenceProjects(merged.referenceProjects, ['project-2d']);
  assert.deepEqual(detached.removedProjectIds, ['project-2d']);
  assert.deepEqual(detached.referenceProjects.map(r => r.projectId), ['project-3d']);
});

test('project-service supports create.referenceProjects, mid-project attach_reference & detach_reference from any external assistant, and Main math_reference_read', async t => {
  const f = await fixture(t, { directorAccess });

  // Create reference project A first
  const refA = await f.create({ problem: '3D geometric bound reference project', startGoal: false });
  const refB = await f.create({ problem: '2D conformal comparison reference project', startGoal: false });

  // Creating with a nonexistent reference project fails before creating project
  await assert.rejects(
    () => f.service.create({
      problem: '4D problem with bogus ref',
      referenceProjects: [{ projectId: 'project-does-not-exist' }],
      startGoal: false,
    }, ASSISTANT_B),
    { code: 'PROJECT_REFERENCE_NOT_FOUND' },
  );

  // Create target project with refA mounted at create time (startGoal: true sends kickoff to Main)
  const target = await f.create({
    problem: '4D extension using 3D construction as reference',
    referenceProjects: [{ projectId: refA.projectId, label: '3D Proof', note: 'Inspect vector field construction' }],
    researchers: [], capacity: 1, startGoal: true,
  });

  // status surfaces mounted referenceProjects
  const stBefore = await f.service.status(target.projectId, ASSISTANT_B);
  assert.equal(stBefore.referenceProjects.length, 1);
  assert.equal(stBefore.referenceProjects[0].projectId, refA.projectId);
  assert.equal(stBefore.referenceProjects[0].label, '3D Proof');

  // Main kickoff prompt included the mounted reference summary
  assert.ok(f.calls.sends.some(msg => msg.sessionId === target.main.sessionId && msg.text.includes(`Read-only reference ${refA.projectId} · 3D Proof · Inspect vector field construction`)));

  const read = args => f.service.invokeObjective('math_reference_read', args, target.context);
  assert.deepEqual((await read({ action: 'list' })).references, [
    { reference: refA.projectId, label: '3D Proof', note: 'Inspect vector field construction' },
  ]);
  const mainDocs = await read({ action: 'problem', reference: refA.projectId });
  assert.equal(mainDocs.referenceProjectId, refA.projectId);
  assert.equal(mainDocs.problem, '3D geometric bound reference project');

  // Mid-project attach_reference from another external assistant mounts refB and updates refA's note
  const attached = await f.service.attachReference({
    projectId: target.projectId,
    referenceProjects: [
      { projectId: refA.projectId, note: 'Focus on boundary flux lemma' },
      { projectId: refB.projectId, label: 'L²/L¹' },
    ],
  }, ASSISTANT_B);
  assert.deepEqual(attached.addedProjectIds, [refB.projectId]);
  assert.deepEqual(attached.updatedProjectIds, [refA.projectId]);
  assert.equal(attached.referenceProjects.length, 2);

  // Self-attach is rejected
  await assert.rejects(
    () => f.service.attachReference({
      projectId: target.projectId,
      referenceProjects: [{ projectId: target.projectId }],
    }, ASSISTANT_B),
    { code: 'PROJECT_INVALID_INPUT' },
  );

  // Main immediately sees refB without restarting
  const mainDocsB = await read({ action: 'problem', reference: refB.projectId });
  assert.equal(mainDocsB.referenceProjectId, refB.projectId);
  assert.match(mainDocsB.problem, /2D conformal comparison reference project/);

  // Mid-project detach_reference removes refB and immediately revokes Main access to refB
  const detached = await f.service.detachReference({
    projectId: target.projectId,
    referenceProjectIds: [refB.projectId],
  }, ASSISTANT_B);
  assert.deepEqual(detached.removedProjectIds, [refB.projectId]);
  assert.deepEqual(detached.referenceProjects.map(r => r.projectId), [refA.projectId]);

  await assert.rejects(
    () => read({ action: 'problem', reference: refB.projectId }),
    { code: 'PROJECT_REFERENCE_NOT_MOUNTED' },
  );

  // Concurrent attachReference and concurrent detachReference must not drop updates or resurrect removed refs.
  const refC = await f.create({ problem: '1D toy model reference project', startGoal: false });
  const [attB, attC] = await Promise.all([
    f.service.attachReference({ projectId: target.projectId, referenceProjects: [{ projectId: refB.projectId, label: 'B' }] }, ASSISTANT_B),
    f.service.attachReference({ projectId: target.projectId, referenceProjects: [{ projectId: refC.projectId, label: 'C' }] }, ASSISTANT_B),
  ]);
  assert.deepEqual(attB.addedProjectIds, [refB.projectId]);
  assert.deepEqual(attC.addedProjectIds, [refC.projectId]);
  const stAfterAttach = await f.service.status(target.projectId, ASSISTANT_B);
  assert.deepEqual(stAfterAttach.referenceProjects.map(r => r.projectId).sort(), [refA.projectId, refB.projectId, refC.projectId].sort());
  const diskAfterAttach = JSON.parse(await fs.readFile(path.join(f.dataDir, 'research/projects', target.projectId, 'project.json'), 'utf8'));
  assert.deepEqual(diskAfterAttach.referenceProjects, stAfterAttach.referenceProjects);

  const [detB, detC] = await Promise.all([
    f.service.detachReference({ projectId: target.projectId, referenceProjectIds: [refB.projectId] }, ASSISTANT_B),
    f.service.detachReference({ projectId: target.projectId, referenceProjectIds: [refC.projectId] }, ASSISTANT_B),
  ]);
  assert.deepEqual(detB.removedProjectIds, [refB.projectId]);
  assert.deepEqual(detC.removedProjectIds, [refC.projectId]);
  const stAfterDetach = await f.service.status(target.projectId, ASSISTANT_B);
  assert.deepEqual(stAfterDetach.referenceProjects.map(r => r.projectId), [refA.projectId]);
  // Non-write validation rejection must not poison p.writes / dispose().
  const extras = [];
  for (let i = 0; i < 8; i++) extras.push((await f.create({ problem: `Extra ref ${i}`, startGoal: false })).projectId);
  await assert.rejects(
    () => f.service.attachReference({ projectId: target.projectId, referenceProjects: extras.map(projectId => ({ projectId })) }, ASSISTANT_B),
    { code: 'PROJECT_REFERENCE_LIMIT_EXCEEDED' },
  );
  const disposed = await f.service.dispose();
  assert.deepEqual(disposed.errors, []);
});
