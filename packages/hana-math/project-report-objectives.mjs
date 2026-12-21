const states = new Map([
  ['started', 'researching'], ['accepted', 'starting'], ['standby', 'on standby'],
  ['verifying', 'awaiting verification'], ['stopping', 'stopping'], ['cleanup', 'finishing'],
  ['unconfirmed', 'start unconfirmed'], ['failed', 'interrupted'],
]);

// Project notes, topic notes and discussion are never part of the proof bundle.
// Only anonymous team roles and known operational signals cross this boundary.
export function objectiveReportContext(snapshot, interruptions, scrub) {
  const { projectNotes, objectives, researchers = [] } = snapshot;
  const names = new Set(objectives.flatMap(o => [...o.members, o.leader, ...o.memory.map(m => m.author)]).filter(Boolean));
  const aliases = [...names].sort((a, b) => b.length - a.length).map(RegExp.escape);
  const participants = names.size && new RegExp(`(?<!\\p{Script=Latin})(?:${aliases.join('|')})(?!\\p{Script=Latin})`, 'giu');
  const topicIds = new Map(objectives.map(({ objectiveId }, i) => [objectiveId, `Topic ${i + 1}`]));
  function prose(text) {
    const local = text.replace(/\bobj-[a-f0-9-]+\b/g, id => topicIds.get(id) ?? '[other topic]');
    return scrub(participants ? local.replace(participants, '[participant]') : local);
  }
  const topics = objectives.map(({ title, statement, notes, memory }, i) => ({
    topic: i + 1, title: prose(title), question: prose(statement), notes: prose(notes),
    discussion: memory.map(entry => prose(entry.content)),
  }));
  const teams = objectives.map(({ objectiveId, members, leader }, i) => ({
    topic: i + 1, members: members.map(name => {
      const row = researchers.find(r => r.objectiveId === objectiveId && r.romanName === name);
      return { lead: name === leader, status: states.get(row?.status),
        ...(Number.isSafeInteger(row?.reserved) && row.reserved > 0 && { points: row.reserved }) };
    }),
  }));
  return { judgments: { projectNotes: prose(projectNotes), topics }, operations: { teams, interruptions } };
}
