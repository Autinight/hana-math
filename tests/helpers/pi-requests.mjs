// Observe exactly what the supplied server's Pi sends to streamFn. No model,
// remote traffic, Host hooks, persistent files or session impersonation.
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

export async function offlineRequests({ text, tools, calls, systemPrompt }) {
  const pkg = name => import(pathToFileURL(resolve(process.env.HANA_SERVER_ROOT,
    'node_modules/@earendil-works', name)).href);
  const [{ runAgentLoop }, { convertToLlm }, { createAssistantMessageEventStream }] = await Promise.all([
    pkg('pi-agent-core/dist/agent-loop.js'), pkg('pi-coding-agent/dist/core/messages.js'),
    pkg('pi-ai/dist/utils/event-stream.js'),
  ]);
  const requests = [];
  const model = { id: 'fixture', provider: 'offline', api: 'fixture' };
  function localStream(_, context) {
    const call = calls[requests.length];
    requests.push(structuredClone({ ...context, tools: context.tools?.map(({ name, description, parameters }) => ({ name, description, parameters })) }));
    const message = { role: 'assistant', ...model, model: model.id, timestamp: 100 + requests.length,
      stopReason: call ? 'toolUse' : 'stop',
      content: call ? [{ ...call, type: 'toolCall', id: 'call-' + requests.length }] : [{ type: 'text', text: 'End' }],
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
    const stream = createAssistantMessageEventStream();
    stream.push({ type: 'start', partial: message });
    stream.push({ type: 'done', reason: message.stopReason, message });
    stream.end();
    return stream;
  }
  await runAgentLoop([{ role: 'user', content: [{ type: 'text', text }], timestamp: 10 }],
    { messages: [], tools, systemPrompt }, { model, convertToLlm }, async () => {}, undefined, localStream);
  return requests;
}
