// Optional, offline compatibility probe. Only imports the local Pi libraries
// from the specified Hana Server distribution. No Host, SDK grants, or network.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { mainFrame, preStep, route, scopeKey } from './projection.mjs';

const root = process.env.HANA_SERVER_ROOT;
if (!root) throw new Error('Set HANA_SERVER_ROOT to a local Hana Server installation');
const load = name => import(pathToFileURL(resolve(root, 'node_modules/@earendil-works', name)).href);
const { runAgentLoop } = await load('pi-agent-core/dist/agent-loop.js');
const { ExtensionRunner } = await load('pi-coding-agent/dist/core/extensions/runner.js');
const { convertToLlm } = await load('pi-coding-agent/dist/core/messages.js');
const { SessionManager } = await load('pi-coding-agent/dist/core/session-manager.js');
const { createAssistantMessageEventStream } = await load('pi-ai/dist/utils/event-stream.js');
const manager = SessionManager.inMemory(process.cwd());
const binding = { role: 'main', active: true, projectId: 'p', goalId: 'g', generation: 1,
  sessionId: 'session-1', sessionPath: '/fixture/main.jsonl' };
const goal = { ...binding, main: binding, state: 'active', due: { control: { at: 30, generation: 1, notified: true }, audit: null } };
const board = { scope: scopeKey(binding), revision: 1, mode: 'default', free: 1, observedAt: 1,
  workers: [{ key: 'alpha', authorized: true, state: 'idle' }] };
const requests = [];
const frameTag = '[Hana Math | status data only';
const runner = new ExtensionRunner([{
  path: 'offline-probe', handlers: new Map([['context', [({ messages }) => {
    const frame = mainFrame(binding, goal, board);
    const { overlay } = route({ trigger: 'step', frame, hook: true });
    return preStep({ messages, session: binding }, binding, overlay);
  }]]]),
}], {}, process.cwd(), manager, {});
const model = { id: 'fixture', provider: 'offline', api: 'fixture' };
const tool = { name: 'inspect', label: 'Inspect', description: 'Synthetic read',
  parameters: { type: 'object', properties: {} }, async execute() {
    board.revision++; board.observedAt++; board.workers[0].state = 'busy';
    return { content: [{ type: 'text', text: 'done' }], details: {} };
  } };
function localStream(_, ctx) {
  requests.push(structuredClone(ctx.messages));
  const first = requests.length === 1;
  const message = { role: 'assistant', model: 'fixture', provider: 'offline', api: 'fixture',
    timestamp: 100 + requests.length, stopReason: first ? 'toolUse' : 'stop',
    content: first ? [{ type: 'toolCall', name: 'inspect', arguments: {}, id: 'call-1' }]
      : [{ type: 'text', text: 'synthetic completion' }],
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
  const stream = createAssistantMessageEventStream();
  stream.push({ type: 'start', partial: message });
  stream.push({ type: 'done', reason: message.stopReason, message });
  stream.end();
  return stream;
}
async function turn(text) {
  const newMessages = await runAgentLoop([{ role: 'user', content: [{ type: 'text', text }], timestamp: 10 }],
    { messages: manager.buildSessionContext().messages, tools: [tool] },
    { model, convertToLlm, transformContext: messages => runner.emitContext(messages) },
    async e => { if (e.type === 'message_end') manager.appendMessage(e.message); },
    undefined, localStream);
  assert.ok(!JSON.stringify(newMessages).includes(frameTag));
}
await turn('synthetic first request');
assert.equal(requests.length, 2);
assert.equal(requests[1].at(-2).role, 'toolResult');
assert.equal(requests[1].at(-2).toolCallId, 'call-1');
assert.equal(requests[1].at(-3).content[0].id, 'call-1');
assert.ok(!JSON.stringify(requests[1]).includes('idle'));
const before = manager.getBranch();
assert.ok(!JSON.stringify(before).includes(frameTag));
const entry = before.at(-1);
// Exercise real Pi branch reconstruction, NOT the Host's compaction scheduler.
manager.appendCompaction('Synthetic summary intentionally omits pending review', entry.id, 1000);
assert.ok(manager.buildSessionContext().messages.some(m => m.role === 'compactionSummary'));
board.revision++; board.observedAt++;
await turn('continue after synthetic compaction');
assert.equal(requests.length, 3);
const roles = [];
for (const [index, request] of requests.entries()) {
  const frames = request.filter(m => JSON.stringify(m).includes(frameTag));
  assert.equal(frames.length, 1);
  assert.equal(request.at(-1).role, 'user'); // custom is converted by Pi, not a privileged system message
  const data = JSON.parse(frames[0].content[0].text.split('\n')[1]);
  assert.equal(data.revision, index + 1);
  assert.equal(data.due.controlAt, 30);
  assert.equal(data.free, index ? 0 : 1);
  roles.push(request.map(m => m.role));
}
assert.ok(!JSON.stringify(manager.getBranch()).includes(frameTag));
assert.ok(!JSON.stringify(manager.buildSessionContext()).includes(frameTag));
console.log(JSON.stringify({ simulatedRequests: requests.length, revisions: [1, 2, 3],
  roleSequences: roles, projectedFramesInPiHistory: 0, pendingAfterCompaction: true }));
