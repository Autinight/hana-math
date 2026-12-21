import { toolDeclaration } from '../tool-text.mjs';
import { readCursorSchema, readPages } from '../read-pages.mjs';
import { MODEL_TOOL_TEXT_BYTES } from '../fact-page.mjs';
import { defineActionTool, validateStrictJsonSchemaValue } from '../action-registry.mjs';
import { names as researchers, capacity } from '../team-tools.mjs';
import { checkEvidence, evidencePolicy } from './evidence.mjs';
import { replyNotice } from './dialogue.mjs';
import { horizonOutcome } from '../tool-metrics.mjs';
import { HORIZON_REPLY_TOOL } from '../tool-contracts.mjs';
import { isOperator } from './actors.mjs';

const text = maxLength => ({ type: 'string', minLength: 1, maxLength });
const oneOf = (...values) => ({ type: 'string', enum: values });
const id = text(96), body = text(65536), reason = text(2048), version = { type: 'integer', minimum: 1 };
const ids = { type: 'array', items: id, maxItems: 64 };
const objectIds = { inspirationId: id, aspirationId: id };
const lookup = { ...objectIds, nominationId: id, candidateGoalId: id };
const projectId = { ...id, pattern: '^project-[a-z0-9][a-z0-9-]{0,59}$' };
const reviewId = { ...id, pattern: '^dr-[a-f0-9]{12}$' };
const artifactId = { ...id, pattern: '^pa-[a-f0-9]{12}$' };
const contentHash = { type: 'string', pattern: '^[0-9a-f]{64}$' };
const factId = { type: 'string', pattern: '^[0-9a-f]{16}$' };
const proof = { type: 'object', additionalProperties: false, required: ['projectId', 'factId'],
  properties: { projectId, artifactId, contentHash, factId } };
const claims = { type: 'array', maxItems: 8,
  items: { type: 'object', additionalProperties: false, required: ['statement', 'proofs'],
    properties: { statement: body, proofs: { type: 'array', maxItems: 4, items: proof } } } };
const page = { offset: { type: 'integer', minimum: 0, maximum: 1000000 }, limit: { type: 'integer', minimum: 1, maximum: 100 } };
const idempotencyKey = { ...text(128) };
const readonly = (required, optional = []) => ({ required, optional, sideEffects: false });
const paged = (required, optional = []) => readonly(required, [...optional, 'cursor']);
const change = (required, optional = []) => ({ required: [...required, 'idempotencyKey'], optional });
const invalid = () => Object.assign(new Error('Invalid research archive request'), { code: 'HORIZONS_INVALID_INPUT' });

export const horizonReader = defineActionTool({
  name: 'math_horizons',
  properties: { cursor: readCursorSchema, ...lookup, kind: oneOf('inspiration', 'aspiration', 'nomination', 'candidate'), query: { type: 'string', maxLength: 512 }, ...page,
    relatedTo: id, originProjectId: projectId, nominationStatus: oneOf('Pending', 'Accepted', 'Merged', 'Deferred', 'Declined') },
  actions: { search: paged([], ['kind', 'query', 'offset', 'limit', 'relatedTo', 'originProjectId', 'nominationStatus']),
    get: paged([], Object.keys(lookup)), alerts: paged([], ['offset', 'limit']) },
});

const editor = defineActionTool({
  name: 'math_horizons_write',
  properties: { ...objectIds, kind: oneOf('inspiration', 'aspiration'), body, source: text(4096), shared: { type: 'boolean' }, claims,
    originProjectId: projectId, reviewId, expectedVersion: version, reason, note: text(4096), idempotencyKey,
    candidateGoalId: id, type: oneOf('reasoning', 'assessment', 'investigation'), scope: text(2048),
    claimIndexes: { type: 'array', maxItems: 8, items: { type: 'integer', minimum: 0, maximum: 7 } } },
  actions: {
    create: change(['kind', 'body'], ['source', 'shared', 'originProjectId', 'reviewId', 'claims']),
    revise: change(['body', 'expectedVersion', 'reason'], ['inspirationId', 'aspirationId', 'source', 'shared', 'claims']),
    annotate: change(['type', 'body', 'expectedVersion'], ['inspirationId', 'aspirationId', 'candidateGoalId', 'scope', 'source', 'claimIndexes']),
    link: change(['inspirationId', 'aspirationId'], ['note']), unlink: change(['inspirationId', 'aspirationId']),
  },
});

const curation = defineActionTool({
  name: 'math_horizons_curate',
  properties: { nominationId: id, inspirationId: id, candidateGoalId: id, status: oneOf('open', 'deferred', 'withdrawn'),
    decision: oneOf('Accepted', 'Merged', 'Deferred', 'Declined'),
    expectedVersion: version, expectedInspirationVersion: version, reason, body, sourceInspirationIds: ids, sourceAspirationIds: ids, idempotencyKey },
  actions: {
    review: change(['nominationId', 'expectedVersion', 'decision', 'reason'], ['inspirationId', 'expectedInspirationVersion', 'body']),
    candidate: change(['body', 'reason'], ['sourceInspirationIds', 'sourceAspirationIds']),
    revise_candidate: change(['candidateGoalId', 'expectedVersion', 'body', 'reason', 'status']),
  },
});

const sources = defineActionTool({
  name: 'math_horizons_sources',
  properties: { cursor: readCursorSchema, projectId, reviewId, ...page, artifactId, contentHash, factId, inspirationId: id, idempotencyKey,
    contributionId: { ...id, pattern: '^hc-[0-9a-f]{64}$' }, decision: oneOf('recorded', 'skipped'), reason,
    projectIds: { type: 'array', minItems: 1, items: projectId }, query: text(256) },
  actions: { list_reviews: paged(['projectId'], ['offset', 'limit']), read_review: paged(['projectId', 'reviewId']),
    search_sources: paged(['query'], ['projectIds', 'offset', 'limit']), locate: paged(['projectId']),
    decide_contribution: change(['projectId', 'reviewId', 'contributionId', 'decision', 'reason'], ['inspirationId']),
    check_fact: paged(['projectId', 'factId']), check_artifact: paged(['projectId', 'artifactId', 'contentHash']) },
});

const conversation = defineActionTool({
  name: 'math_horizons_contact',
  properties: { cursor: readCursorSchema, projectId, mode: oneOf('discussion', 'instruction'), body: text(8192), requestId: id, idempotencyKey },
  actions: { ask: change(['projectId', 'mode', 'body']), check: paged(['requestId']) },
});

export { HORIZON_REPLY_TOOL };
const replyParameters = {
  type: 'object', additionalProperties: false, required: ['action', 'requestId', 'body'],
  properties: {
    action: { ...oneOf('reply'), description: 'Choose reply.\nreply — Send one reply to the original requester.' },
    requestId: { ...id, pattern: '^hd-[a-f0-9]{64}$', description: 'The request ID in the incoming message.' },
    body: { ...body, description: 'Your answer to this request.' },
  },
};

const handoff = defineActionTool({
  name: 'math_horizons_handoff',
  properties: { cursor: readCursorSchema, candidateGoalId: id, expectedVersion: version, handoffId: id, projectId, sourceProjectId: projectId,
    mode: oneOf('create', 'derive_new_goal'), sourceArtifactId: artifactId, contentHash, idempotencyKey, researchers, capacity,
    referenceProjectIds: { type: 'array', minItems: 1, maxItems: 8, items: projectId } },
  actions: {
    prepare: change(['candidateGoalId', 'expectedVersion', 'mode', 'researchers', 'capacity'], ['referenceProjectIds', 'sourceProjectId', 'sourceArtifactId', 'contentHash']),
    execute: { required: ['handoffId'], optional: [], sideEffects: true }, check: readonly(['handoffId']),
    start: { required: ['handoffId'], optional: [], sideEffects: true },
    links: paged([], ['candidateGoalId', 'projectId']),
  },
});

export function validateHorizonRequest(spec, raw) {
  const input = spec.validateAndStrip(raw, { checkActionRequired: true, errorCode: 'HORIZONS_INVALID_INPUT' });
  if (input.action === 'links' && !!input.candidateGoalId === !!input.projectId) throw invalid();
  if (input.action === 'get' || input.action === 'revise' || input.action === 'annotate') {
    if (Object.keys(lookup).filter(key => Object.hasOwn(input, key)).length !== 1) throw invalid();
  }
  if (input.action === 'create' && input.reviewId && !input.originProjectId) throw invalid();
  if (input.action === 'review') {
    const merged = input.decision === 'Merged';
    if (merged !== !!input.inspirationId || merged !== !!input.expectedInspirationVersion) throw invalid();
    if (!merged && input.decision !== 'Accepted' && input.body !== undefined) throw invalid();
  }
  return input;
}

export async function readHorizon(services, actor, input, guard = () => true) {
  const { archive, proofArtifacts, alerts, sources, handoffs } = services;
  if (input.action === 'alerts') {
    const notices = await archive.pendingCorrections(actor);
    return alerts.list(actor, input, guard, notices);
  }
  const entry = await archive.read(actor, input);
  if (input.action !== 'get') return entry;
  const dependencies = [];
  const row = await checkEvidence(proofArtifacts, entry, (index, proof, closureFactIds) => {
    dependencies.push({ index, proof, closureFactIds });
  });
  await guard();
  if (alerts && row.claims?.length) {
    try { await alerts.observe(actor, row, dependencies, guard); }
    catch { row.remindersUnavailable = true; }
  }
  if (sources && row.projectIds?.length) {
    row.sourceLocations = [];
    for (const projectId of row.projectIds) {
      try { row.sourceLocations.push(await sources.locate(actor, projectId) ?? { projectId, lifecycle: 'unavailable' }); }
      catch { row.sourceLocations.push({ projectId, lifecycle: 'unavailable' }); }
    }
  }
  if (handoffs && row.kind !== 'nomination') {
    const candidates = row.kind === 'candidate' ? [row] : row.related.filter(item => item.kind === 'candidate');
    if (candidates.length) {
      try {
        row.handoffs = [];
        for (const { candidateGoalId } of candidates) {
          row.handoffs.push(...(await handoffs.links(actor, { candidateGoalId })).items);
        }
      } catch { row.handoffsUnavailable = true; }
    }
  }
  await guard();
  return row;
}

export async function checkedSources({ archive, proofArtifacts }, actor, candidate, guard) {
  const result = [];
  for (const [kind, list] of [['inspiration', candidate.sourceInspirationIds], ['aspiration', candidate.sourceAspirationIds]]) {
    for (const id of list) {
      await guard();
      const source = await archive.read(actor, { action: 'get', [kind + 'Id']: id });
      const row = await checkEvidence(proofArtifacts, source);
      result.push({ kind, id, version: row.version, claims: (row.claims ?? []).map(({ status }, index) => ({ index, status })) });
    }
  }
  return result;
}

async function fromReview(archive, actor, { inspirationId, projectId, reviewId }, guard) {
  if (!inspirationId) return false;
  const idea = await archive.read(actor, { action: 'get', inspirationId });
  if (idea.kind !== 'inspiration' || idea.inspirationId !== inspirationId) return false;
  if (idea.originProjectId === projectId && idea.reviewId === reviewId) return true;
  // Revisions retain the last nomination ID. Only the version that first
  // incorporated it can match the reciprocal merge receipt.
  const versions = [...idea.history, idea];
  for (const [index, { nominationId, version }] of versions.entries()) {
    if (!index || !nominationId || nominationId === versions[index - 1].nominationId) continue;
    await guard();
    const nomination = await archive.read(actor, { action: 'get', nominationId });
    if (nomination.kind === 'nomination' && nomination.nominationId === nominationId && nomination.status === 'Merged'
        && nomination.inspirationId === inspirationId && nomination.inspirationVersion === version
        && nomination.originProjectId === projectId && nomination.reviewId === reviewId) return true;
  }
  return false;
}

async function readSource(services, actor, input, guard) {
  const { projectId, reviewId, artifactId, contentHash } = input;
  if (input.action === 'search_sources') return services.sources.search(actor, input, guard);
  if (input.action === 'locate') {
    return await services.sources.locate(actor, projectId) ?? { projectId, lifecycle: 'unavailable' };
  }
  if (input.action === 'decide_contribution') {
    if (input.decision === 'recorded' && !await fromReview(services.archive, actor, input, guard)) throw invalid();
    return services.reviews.decide(actor, input, guard);
  }
  if (['check_fact', 'check_artifact'].includes(input.action)) await services.archive.requireProject(projectId);
  if (input.action === 'check_fact') {
    const fact = await services.proofArtifacts.factEvidence({ projectId, factId: input.factId }, evidencePolicy);
    if (fact.projectId !== projectId || fact.factId !== input.factId) throw invalid();
    const { factId, statement, predecessors, sha256, pruned, currentValidity } = fact;
    return { projectId, factId, statement, predecessors, sha256, pruned, validity: currentValidity?.status ?? 'source_unavailable' };
  }
  if (input.action === 'check_artifact') {
    const { artifact } = await services.proofArtifacts.get({ projectId, artifactId, refreshValidity: true }, evidencePolicy);
    if (artifact?.projectId !== projectId || artifact.artifactId !== artifactId || artifact.contentHash !== contentHash) {
      throw Object.assign(new Error('Pinned source mismatch'), { code: 'HORIZONS_EVIDENCE_MISMATCH' });
    }
    return { projectId, artifactId, contentHash, targetStatement: artifact.targetStatement,
      validity: artifact.currentValidity?.status ?? 'unavailable', isCanonical: artifact.isCanonical,
      coversOriginalGoal: artifact.coversOriginalGoal };
  }
  if (!reviewId) return services.reviews.list(actor, input, guard);
  const review = await services.reviews.read(actor, input, guard);
  for (const part of review.contributions) {
    if (!part.inspirationId) continue;
    try { await services.archive.read(actor, { action: 'get', inspirationId: part.inspirationId }); }
    catch {
      const { category, contributionId, index } = part;
      review.contributions[review.contributions.indexOf(part)] = { category, contributionId, index, decision: 'recorded' };
    }
  }
  return review;
}

const reply = (details, isError = false) => ({ content: [{ type: 'text', text: JSON.stringify(details) }], details, ...(isError ? { isError } : {}) });

async function withAuthor({ access, projects }, context, run) {
  let admitted = false;
  try {
    return await access.withDirector(context, (actor, guard) => {
      admitted = true;
      return run(actor, guard);
    });
  } catch (error) {
    if (admitted || !['HORIZONS_ACCESS_DENIED', 'HORIZONS_UNAVAILABLE'].includes(error?.code)) throw error;
  }
  async function authorize(expected) {
    let actor;
    try { actor = await projects.authorizeOperator(context); }
    catch { /* Do not disclose project or session details. */ }
    if (!isOperator(actor) || (expected && expected.agentId !== actor.agentId)) {
      throw Object.assign(new Error('External session required'), { code: 'HORIZONS_ACCESS_DENIED' });
    }
    return actor;
  }
  const actor = await authorize();
  return run(actor, async () => { await authorize(actor); return true; });
}

export async function registerHorizonTools(sdk, services) {
  const { archive, dialogue, pool } = services;
  await sdk.tools.register({ name: HORIZON_REPLY_TOOL, description: 'Reply to a research request addressed to you.',
    parameters: structuredClone(replyParameters),
    async execute({ context, ...input }) {
      if (!validateStrictJsonSchemaValue(input, replyParameters).ok) return reply({ error: { code: 'HORIZONS_INVALID_INPUT' } }, true);
      try {
        const result = await dialogue.main(input, context);
        if (result.status === 'aborted') {
          return reply({ ...result, error: { code: 'HORIZONS_REQUEST_ABORTED', category: 'recoverable_state' } }, true);
        }
        return reply(result);
      } catch (error) {
        const code = error?.code === 'HORIZONS_IDEMPOTENCY_CONFLICT' ? error.code : 'HORIZONS_DIALOGUE_DENIED';
        return reply({ error: { code } }, true);
      }
    },
  });
  for (const spec of [horizonReader, editor, curation, sources, conversation, handoff]) {
    await sdk.tools.register({ ...toolDeclaration(spec.name, spec.strictSchema,
      spec === conversation ? 'math_horizons_dialogue' : spec.name),
      async execute(args) {
        try {
          const { context, ...raw } = args;
          const query = validateHorizonRequest(spec, raw);
          const { cursor, ...input } = query;
          const result = await withAuthor(services, context, async (actor, guard) => {
            const page = data => readPages([spec.name, actor], query, () => data, guard);
            if (spec === conversation) {
              const data = await dialogue[input.action](actor, input, context, guard);
              const { reply, delivery, settlement, ...receipt } = data;
              if (input.action === 'ask' && reply) return { ...receipt, settlement, delivery,
                ...(receipt.status === 'replied' && replyNotice(receipt.requestId)) };
              if (!cursor && Buffer.byteLength(JSON.stringify(data)) <= MODEL_TOOL_TEXT_BYTES) return data;
              // Notification progress can change mid-read. Reserve the longest status
              // on the wire without tying the saved answer's cursor to either status.
              const part = await page({ ...receipt, settlement: 'unconfirmed', delivery: 'unconfirmed', reply });
              if (part.settlement) part.settlement = settlement;
              if (part.delivery) part.delivery = delivery;
              part[horizonOutcome] = data[horizonOutcome];
              return part;
            }
            if (spec === handoff) {
              if (input.action === 'links') {
                const { action, ...selector } = input;
                return page(await services.handoffs.links(actor, selector));
              }
              const data = await services.handoffs.run(actor, input, context, guard, pool);
              await guard();
              return data;
            }
            if (spec === horizonReader) return page(await readHorizon(services, actor, input, guard));
            if (spec === sources) {
              const data = await readSource(services, actor, input, guard);
              if (input.action !== 'decide_contribution') return page(data);
              await guard();
              return data;
            }
            const verifySource = input.reviewId
              ? () => services.reviews.read(actor, { projectId: input.originProjectId, reviewId: input.reviewId }, guard)
              : undefined;
            return archive.write(actor, input, guard, verifySource);
          });
          if (spec === conversation && input.action === 'ask' && result.status === 'failed') {
            return reply({ ...result, error: { code: 'HORIZONS_REQUEST_NOT_SENT', category: 'recoverable_state' } }, true);
          }
          return reply(result);
        } catch (error) {
          // Never forward the Host exception, filesystem paths or another actor's source text.
          const code = /^(?:HORIZONS_[A-Z0-9_]{1,72}|READ_POSITION_INVALID|READ_ENVELOPE_LIMIT)$/.test(error?.code) ? error.code : 'HORIZONS_UNAVAILABLE';
          const conflict = code === 'HORIZONS_VERSION_CONFLICT' ? error.details : null;
          const details = conflict && Number.isSafeInteger(conflict.currentVersion) ? {
            currentVersion: conflict.currentVersion,
            changedFields: ['body', 'source', 'shared', 'status', 'nominationId', 'claims'].filter(key => conflict.changedFields?.includes(key)),
          } : null;
          return reply({ error: { code, ...(details && { details }) } }, true);
        }
      },
    });
  }
}
