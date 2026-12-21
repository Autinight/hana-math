import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { verificationPrompt } from '../packages/hana-math/verification-report.mjs';
import { createProfileService } from '../packages/hana-math/profile-service.mjs';
import { createProofRefinementService } from '../packages/hana-math/proof-refinement-service.mjs';
import { PROJECT_CORE_OPERATIONS } from '../packages/hana-math/runtime/research-runtime.mjs';

test('S1 #1: verificationPrompt generates V1 and V2 prompts with resolved reportTool without ReferenceError', () => {
  const v1 = verificationPrompt('V1', {
    statementBytes: 10, statement: 'Theorem 1.', proofBytes: 8, proof: 'Proof 1.',
    glossaryLocation: 'glossary.json', factIdAndLocationList: '[]',
  });
  assert.match(v1, /math_verification_report/);
  const v2 = verificationPrompt('V2', { factId: '0123456789abcdef' });
  assert.match(v2, /math_coverage_report/);
});

test('S1 #2: profile-service does not treat disabled math_proof_refinement as disabling math_team_refinement', async () => {
  const sdk = {
    dataDir: os.tmpdir(),
    storage: { global: { async get() { return { agentId: 'refiner-a1' }; } } },
    agents: {
      async list() {
        return {
          ok: true,
          agents: [{
            id: 'refiner-a1', state: 'active', deletedAt: null,
            ownerPluginId: 'hana-math', visibility: 'private',
            plugin: { ownerPluginId: 'hana-math', visibility: 'private', kind: 'role', roleId: 'refiner' },
          }],
        };
      },
      async config() {
        return {
          ok: true,
          config: {
            tool_call_mode: 'full',
            extensions: {
              app: {
                'hana-math': {
                  enabled: true,
                  tools: { math_proof_refinement: false },
                },
              },
            },
          },
        };
      },
    },
  };
  const profiles = createProfileService(sdk);
  const status = await profiles.getRoleToolStatus('refiner', { additionalAppTools: ['math_team_refinement'] });
  assert.equal(status.disabledTools.includes('math_team_refinement'), false);
});

test('S1 #3: refinement confirmed_error calls objective_fact_revoke (in PROJECT_CORE_OPERATIONS) and handles revokedFactIds', async (t) => {
  assert.ok(PROJECT_CORE_OPERATIONS.includes('objective_fact_revoke'));
  const dataDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hana-s1-rev-')));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const coreCalls = [];
  const fid = '0123456789abcdef';
  const aid = 'pa-0123456789ab';
  const svc = createProofRefinementService({
    dataDir,
    proofArtifacts: {
      async get() {
        return {
          artifact: {
            artifactId: aid, artifactFamilyId: 'paf-1', artifactKind: 'goal_proof', version: 1, projectId: 'p1',
            rootFactIds: [fid],
            proofManifest: { closureFactIds: [fid] },
            contentHash: 'a'.repeat(64),
            currentValidity: { status: 'valid' },
          },
          permissions: { projectState: 'paused' },
        };
      },
      async list() { return { artifacts: [] }; },
      async refreshAllValidity() { return { refreshed: 0 }; },
    },
    resolveProjectState: async () => ({ exists: true, state: 'paused', isSuperseded: false }),
    callCore: async (projectId, operation, args) => {
      coreCalls.push({ projectId, operation, args });
      if (operation === 'objective_fact_revoke') return { revokedFactIds: [args.factId], unprovedFactIds: [] };
      throw new Error(`Unexpected Core op: ${operation}`);
    },
  });
  const { branch } = await svc.createBranch({
    projectId: 'p1', baseArtifactId: aid, name: 'Refine', objective: 'Clean up', idempotencyKey: 'k-br-1',
  });
  await svc.reportOriginalProofError({
    projectId: 'p1', branchId: branch.branchId, factIds: [fid],
    reason: 'Counterexample found', evidence: 'x = 0 fails',
  });
  const decided = await svc.resolveOriginalProofError({
    projectId: 'p1', branchId: branch.branchId, outcome: 'confirmed_error',
    confirmRevoke: true, reason: 'Confirmed gap',
  });
  assert.deepEqual(decided.revokedFactIds, [fid]);
  assert.equal(coreCalls.length, 1);
  assert.equal(coreCalls[0].operation, 'objective_fact_revoke');
  assert.deepEqual(coreCalls[0].args, { action: 'revoke_fact', factId: fid, reason: 'Confirmed gap' });
  await svc.dispose();
});
