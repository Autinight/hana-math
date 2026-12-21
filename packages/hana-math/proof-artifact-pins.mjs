import { createHash } from 'node:crypto';
import { lstat } from 'node:fs/promises';

// Only the frontmatter selects a proof. A heading or example inside the proof is not a pin.
export function selectedProofId(markdown) {
  const header = /^---\r?\n([\s\S]*?)\n---(?:\r?\n|$)/.exec(markdown)?.[1];
  const fields = header?.split(/\r?\n/).filter(line => line.startsWith('proof_id:')) || [];
  if (!fields.length) return null;
  const id = fields[0].slice('proof_id:'.length).trim();
  if (fields.length !== 1 || !/^[a-f0-9]{16}$/.test(id)) {
    throw Object.assign(new Error('Invalid proof_id in fact frontmatter'), { code: 'PROOF_FACT_TAMPERED' });
  }
  return id;
}

// Inside the mutation lock, a historical mount may differ from the current selection.
// Both immutable copies must still be present, intact and not revoked.
export async function assertProofPin(store, projectId, factId, live, { proofId, sha256, historical, revokedCode }) {
  const selected = selectedProofId(live.toString('utf8'));
  const changed = () => Object.assign(new Error(`Proof of ${factId} changed before atomic commit`),
    { code: 'PROOF_FACT_TAMPERED', details: { factId } });
  const digest = bytes => createHash('sha256').update(bytes).digest('hex');
  if (!proofId && !selected) {
    if (sha256 && digest(live) !== sha256) throw changed();
    return;
  }
  if (!selected || typeof proofId !== 'string' || !/^[a-f0-9]{16}$/.test(proofId)
      || (!historical && selected !== proofId)) throw changed();
  const base = `context/projects/${projectId}/shared/fact_graph`;
  for (const id of new Set([proofId, selected])) {
    try {
      await lstat(store.absolute(`${base}/_revoked_proofs/${factId}/${id}.json`));
      throw Object.assign(new Error(`Proof ${id} of ${factId} was revoked before atomic commit`),
        { code: revokedCode, details: { factId, revokedProofId: id } });
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
    const copy = await store.read(`${base}/proofs/${factId}/${id}.md`);
    if ((id === proofId && digest(copy) !== sha256) || (id === selected && !copy.equals(live))) throw changed();
  }
}
