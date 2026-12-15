import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createHorizonArchive } from '../packages/hana-math/horizons/archive.mjs';
import { createHorizonHandoffs } from '../packages/hana-math/horizons/handoffs.mjs';
import { exportMarkdown } from '../packages/hana-math/horizons/transfer.mjs';

const projectId = 'project-synthetic-index-four';
const main = { role: 'main', agentId: 'main', projectId };
const director = { role: 'director', agentId: 'editor', projectIds: [projectId] };
const independent = { ...director, projectIds: [] };
const user = { role: 'user' };
const question = '与其逐个排除坏尺度，不如问：每坏一次，面积比要下降多少？';

async function fixture(t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'horizons-scenarios-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const archive = createHorizonArchive({ dataDir });
  const handoffs = createHorizonHandoffs({ dataDir, archive });
  let key = 0;
  const write = (input, actor = director) => archive.write(actor, { idempotencyKey: `scenario-${++key}`, ...input });
  const get = id => archive.read(user, { action: 'get', ...id });
  const search = input => archive.read(user, { action: 'search', ...input });
  async function noHandoff(candidateIds = []) {
    assert.deepEqual(await handoffs.pending(), { items: [] });
    for (const candidateGoalId of candidateIds) {
      assert.deepEqual(await handoffs.links(user, { candidateGoalId }), { items: [] });
    }
    assert.deepEqual(await fs.readdir(path.join(dataDir, 'horizons')), ['archive.json']);
  }
  return { write, get, search, noHandoff };
}

test('a one-line bad-scale nomination stays verbatim when a later reader adds a conditional counting argument', async t => {
  const { write, get, search, noHandoff } = await fixture(t);
  const { nominationId } = await write({ action: 'nominate', body: question }, main);
  const { inspirationId } = await write({ action: 'review', nominationId, expectedVersion: 1,
    decision: 'Accepted', reason: '保留问法，不预设坏尺度的定义。' });
  const original = await get({ inspirationId });
  assert.equal(original.body, question);
  assert.equal(original.claims, undefined);
  assert.deepEqual(original.related, []);
  assert.deepEqual((await search({ kind: 'inspiration', query: '面积比' })).items.map(i => i.body), [question]);
  assert.equal((await search({ kind: 'candidate' })).total, 0);
  await noHandoff();

  const reasoning = String.raw`改用驻定调和映射的尺度归一化能量。设 $\Theta(r)$ 单调不减且 $\Theta(0^+)$ 有限，
令 $r_k=2^{-k}R$，$d_k=\Theta(r_k)-\Theta(r_{k+1})$。非负项求和相消，对 $\varepsilon>0$ 有
$$\#\{k\ge 0:d_k\ge\varepsilon\}\leq \frac{\Theta(R)-\Theta(0^+)}{\varepsilon}.$$
仍须证明每个坏尺度都有统一的正降幅；计数不能推出切映射唯一。`;
  const { annotationId } = await write({ action: 'annotate', inspirationId, expectedVersion: 1,
    type: 'reasoning', body: reasoning }, { ...director, agentId: 'later-reader' });
  const entry = await get({ inspirationId });
  const { annotations, ...unchanged } = entry;
  assert.deepEqual(unchanged, original);
  assert.equal((await get({ nominationId })).body, question);
  assert.deepEqual(annotations.map(a => [a.annotationId, a.version, a.type, a.body, a.actor.agentId]),
    [[annotationId, 1, 'reasoning', reasoning, 'later-reader']]);
  assert.deepEqual((await search({ query: '尺度归一化能量' })).items.map(i => i.body), [question]);
  const { markdown } = exportMarkdown(entry);
  assert.ok(markdown.includes(`## 当前版本 v1\n\n${question}\n`));
  assert.ok(markdown.includes(`## 推演 · v1（非证明依据）\n\n${reasoning}`));
  assert.doesNotMatch(markdown, /### 主张|已验证/);
  assert.equal((await search({})).total, 2);
  await noHandoff();
});

test('a Director can excerpt a classical construction with attribution, without a project, theorem or personal diary', async t => {
  const { write, get, search } = await fixture(t);
  const note = { experience: '今天第一次学会作图', construction: '以线段两端为圆心、线段长为半径作两圆，取交点连到两端，得到等边三角形。' };
  const source = '欧几里得《几何原本》卷一命题 1';
  const { inspirationId } = await write({ action: 'create', kind: 'inspiration', body: note.construction, source }, independent);
  const entry = await get({ inspirationId });
  assert.equal(entry.body, note.construction);
  assert.equal(entry.source, source);
  assert.deepEqual(entry.projectIds, []);
  assert.deepEqual(entry.related, []);
  assert.equal(entry.claims, undefined);
  assert.deepEqual((await search({ query: '几何原本' })).items.map(i => i.inspirationId), [inspirationId]);
  const { markdown } = exportMarkdown(entry);
  assert.ok(markdown.includes(`- 出处：${source}`));
  assert.ok(!markdown.includes(note.experience));
  assert.doesNotMatch(markdown, /首创|已验证|### 主张/);
});

test('a literature correction changes credit, not the mathematical statement or its synthetic Fact reference', async t => {
  const { write, get, search } = await fixture(t);
  const body = String.raw`实数 $x,y$ 满足 $2xy\le x^2+y^2$。`;
  const claims = [{ statement: body, proofs: [{ projectId, factId: '0123456789abcdef' }] }];
  const source = '合成项目笔记 §2，归属待查';
  const { inspirationId } = await write({ action: 'create', kind: 'inspiration', body, source, claims });
  const before = await get({ inspirationId });
  const citation = '合成文献甲，例 3（配方）';
  const investigation = '例 3 已涵盖该不等式，项目笔记只记录了重推。';
  await write({ action: 'annotate', type: 'investigation', inspirationId, expectedVersion: 1,
    body: investigation, source: citation, scope: '实数二元情形', claimIndexes: [0] });
  const { annotations, ...untouched } = await get({ inspirationId });
  assert.deepEqual(untouched, before);
  await write({ action: 'revise', inspirationId, expectedVersion: 1, body, claims, source: citation, reason: '补正归属，保留配方方法。' });
  const corrected = await get({ inspirationId });
  assert.equal(corrected.source, citation);
  assert.deepEqual(corrected.annotations, annotations);
  assert.deepEqual(annotations.map(a => [a.version, a.type, a.source, a.body, a.claimIndexes]), [[1, 'investigation', citation, investigation, [0]]]);
  assert.deepEqual([...corrected.history, corrected].map(v => [v.version, v.body, v.source, v.claims]),
    [[1, body, source, claims], [2, body, citation, claims]]);
  assert.deepEqual((await search({ query: claims[0].proofs[0].factId })).items.map(i => i.inspirationId), [inspirationId]);
  const { markdown } = exportMarkdown(corrected);
  assert.match(markdown, /### 主张 1 · 待核对/);
  assert.match(markdown, /## 调查记录 · v1（非证明依据）/);
  assert.doesNotMatch(markdown, /已验证|\(verified\)/);
});

async function directions(write) {
  const { aspirationId: a } = await write({ action: 'create', kind: 'aspiration', body: '定量指标下界适用于哪些曲面？' }, independent);
  const { aspirationId: b } = await write({ action: 'create', kind: 'aspiration', body: '自由边界极小曲面的 Gauss 映射多层几何结构' }, independent);
  return { a, b };
}

const method = '将界面上的几何约束转化为固定迹的变分问题';
const useA = '尝试估计指标，仍缺负方向的构造。';
const useB = '用能量归约描述分层界面。';

async function linkMethod(write, inspirationId, a, b) {
  await write({ action: 'link', inspirationId, aspirationId: b, note: useB });
  await write({ action: 'link', inspirationId, aspirationId: a, note: useA });
}

test('index-four nominations precede their A/B links; revising and merging θ preserves the original and both ends', async t => {
  const { write, get, search } = await fixture(t);
  // §1.1 IDs are labels on synthetic nominations only, not checked proofs or evidence of priority.
  const examples = [
    ['e7e6486c5a58fe28', '一般属零 two-piece 自由边界极小曲面的定量指标下界'],
    ['5f5ff9ffd6d86c9e', '嵌入三孔自由边界极小曲面的 Gauss 双覆盖六域定理'],
    ['0ba400be44db6dae', method],
    ['f0b3bec0939575b5', String.raw`Gauss 商图的 $\theta$ 图刚性与高度合并端对标号`],
  ];
  const ideas = [];
  for (const [factId, body] of examples) {
    const source = `合成案例 §1.1 · ${factId}`;
    const { nominationId } = await write({ action: 'nominate', body, factIds: [factId], source }, main);
    const review = { action: 'review', nominationId, expectedVersion: 1, decision: 'Accepted',
      reason: '保留三孔问题中的研究线索，不断言推广。', idempotencyKey: `accept-${factId}` };
    const receipt = await write(review);
    assert.deepEqual(await write(review), receipt);
    const original = await get({ nominationId });
    assert.equal(original.originProjectId, projectId);
    assert.deepEqual(original.factIds, [factId]);
    assert.equal(original.history[0].actor.agentId, main.agentId);
    assert.equal(original.inspirationId, receipt.inspirationId);
    const idea = await get({ inspirationId: receipt.inspirationId });
    assert.deepEqual([idea.nominationId, idea.body, idea.source, idea.reason], [nominationId, body, source, review.reason]);
    assert.deepEqual(idea.related, []);
    assert.equal(idea.claims, undefined);
    ideas.push(idea);
  }
  const [index, domains, trace, theta] = ideas;
  const { a, b } = await directions(write);
  assert.deepEqual((await get({ aspirationId: b })).related, []);
  await write({ action: 'link', inspirationId: index.inspirationId, aspirationId: a });
  await write({ action: 'link', inspirationId: domains.inspirationId, aspirationId: b });
  await linkMethod(write, trace.inspirationId, a, b);
  const { inspirationId } = theta;
  await write({ action: 'link', inspirationId, aspirationId: b });
  const revised = `${theta.body}。哪些步骤依赖指标四？`;
  await write({ action: 'revise', inspirationId, expectedVersion: 1, body: revised, reason: '区分假设' });
  await write({ action: 'revise', aspirationId: b, expectedVersion: 1,
    body: '哪些带标号的图能由 Gauss 映射多层结构产生？', reason: '加入反向构造问题' });
  const supplement = '更正适用范围：仅讨论三孔情形，构造失败不能证明图不可实现。';
  const { nominationId } = await write({ action: 'nominate', body: supplement, source: '合成构造笔记',
    correctsNominationId: theta.nominationId }, main);
  await write({ action: 'review', nominationId, decision: 'Merged', expectedVersion: 1, inspirationId,
    expectedInspirationVersion: 2, reason: '补充构造方向的限制' });
  const merged = await get({ inspirationId });
  assert.deepEqual([...merged.history, merged].map(v => [v.body, v.nominationId, v.source]), [
    [theta.body, theta.nominationId, theta.source], [revised, theta.nominationId, theta.source],
    [`${revised}\n\n${supplement}`, nominationId, '合成构造笔记'],
  ]);
  const correction = await get({ nominationId });
  assert.equal(correction.inspirationId, inspirationId);
  assert.equal(correction.correctsNominationId, theta.nominationId);
  const proposal = await get({ nominationId: theta.nominationId });
  assert.equal(proposal.body, theta.body);
  assert.deepEqual(proposal.corrections.map(c => c.nominationId), [nominationId]);
  assert.deepEqual(merged.related.map(r => [r.aspirationId, r.version]), [[b, 2]]);
  assert.equal((await search({ kind: 'inspiration' })).total, 4);
  const neighbors = async id => (await search({ relatedTo: id, kind: 'inspiration' })).items.map(i => i.inspirationId).sort();
  assert.deepEqual(await neighbors(a), [index.inspirationId, trace.inspirationId].sort());
  assert.deepEqual(await neighbors(b), [domains.inspirationId, trace.inspirationId, inspirationId].sort());
  const uses = async () => new Map((await get({ inspirationId: trace.inspirationId })).related.map(r => [r.aspirationId, r.note]));
  assert.deepEqual(await uses(), new Map([[b, useB], [a, useA]]));
  await write({ action: 'unlink', inspirationId: trace.inspirationId, aspirationId: a });
  assert.deepEqual(await uses(), new Map([[b, useB]]));
  assert.deepEqual(await neighbors(a), [index.inspirationId]);
  assert.equal((await get({ inspirationId: trace.inspirationId })).body, method);
  assert.equal((await search({ kind: 'candidate' })).total, 0);
});

test('compare two B questions and one unlinked idea, defer or withdraw without transitive sources or handoff', async t => {
  const { write, get, search, noHandoff } = await fixture(t);
  const { a, b } = await directions(write);
  const { inspirationId: trace } = await write({ action: 'create', kind: 'inspiration', body: method }, independent);
  const { inspirationId: scales } = await write({ action: 'create', kind: 'inspiration', body: question }, independent);
  await linkMethod(write, trace, a, b);
  const options = [
    { body: '边界分量增至四个时，原来的端点配对论证是否仍然成立？', reason: '先检验最小推广。', sourceAspirationIds: [b] },
    { body: '对一般的边界分量数，能否构造相应的高度合并树？', reason: '尝试用固定迹归约追踪界面。', sourceInspirationIds: [trace], sourceAspirationIds: [b] },
    { body: '归一化能量能否给出坏尺度的统一降幅？', reason: '检验面积比之外的单调量。', sourceInspirationIds: [scales] },
  ];
  const ids = [];
  for (const option of options) ids.push((await write({ action: 'candidate', ...option })).candidateGoalId);
  const candidates = async relatedTo => (await search({ kind: 'candidate', relatedTo })).items.map(c => c.candidateGoalId).sort();
  assert.deepEqual(await candidates(b), ids.slice(0, 2).sort());
  assert.deepEqual(await candidates(a), []);
  assert.deepEqual(await candidates(trace), [ids[1]]);
  assert.deepEqual(await candidates(scales), [ids[2]]);
  assert.deepEqual((await search({ kind: 'candidate' })).items.map(c => c.status), ['open', 'open', 'open']);
  await noHandoff(ids);

  const comparison = '先做四边界端点配对，再看能否归纳到一般情形；能量问题独立。';
  await write({ action: 'annotate', type: 'assessment', candidateGoalId: ids[1], expectedVersion: 1, body: comparison });
  await write({ action: 'revise_candidate', candidateGoalId: ids[1], expectedVersion: 1,
    body: options[1].body, status: 'deferred', reason: '等待四边界例子' });
  await write({ action: 'revise_candidate', candidateGoalId: ids[2], expectedVersion: 1,
    body: options[2].body, status: 'withdrawn', reason: '尚无合适的坏尺度定义' });
  const entries = await Promise.all(ids.map(candidateGoalId => get({ candidateGoalId })));
  assert.deepEqual(entries.map(e => e.status), ['open', 'deferred', 'withdrawn']);
  assert.deepEqual(entries.map(e => [e.body, e.motivation]), options.map(o => [o.body, o.reason]));
  assert.deepEqual(entries.map(e => [e.sourceInspirationIds, e.sourceAspirationIds]), [[[], [b]], [[trace], [b]], [[scales], []]]);
  assert.deepEqual(entries[1].annotations.map(a => [a.type, a.version, a.body]), [['assessment', 1, comparison]]);
  for (const entry of entries) assert.equal(entry.claims, undefined);
  await write({ action: 'revise', inspirationId: scales, expectedVersion: 1, body: `${question} 能否改用能量？`, reason: '保留开放方向' }, independent);
  await write({ action: 'revise', aspirationId: b, expectedVersion: 1, body: '比较三孔和四孔的合并图', reason: '先比较例子' }, independent);
  assert.deepEqual(await Promise.all(ids.map(candidateGoalId => get({ candidateGoalId }))), entries);
  await noHandoff(ids);
});
