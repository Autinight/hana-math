// Only the trusted App composition uses this for a fresh, one-shot exchange.
import fs from 'node:fs';
import path from 'node:path';

export const exchangeFiles = Object.freeze(['request.json', 'result.json', '.complete']);
const stamp = p => fs.lstatSync(p, { bigint: true });
const sameNode = (a, b) => a && b && a.ino > 0n && a.dev === b.dev && a.ino === b.ino
  && a.birthtimeNs === b.birthtimeNs && a.uid === b.uid && a.mode === b.mode;
const ownedDirectory = s => s.isDirectory() && s.uid === BigInt(process.geteuid()) && (s.mode & 0o7022n) === 0n;
const privateFile = s => s?.isFile() && s.nlink === 1n && s.uid === BigInt(process.geteuid()) && (s.mode & 0o7777n) === 0o600n;
const sameFile = (a, b) => privateFile(a) && privateFile(b) && sameNode(a, b)
  && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
const sameDirectory = (a, b) => ownedDirectory(b) && sameNode(a, b);

function verifyParents(s) {
  // Walk down, not through a replaced parent. Do not look outside the SDK root.
  return fs.realpathSync(s.data) === s.data && s.parents.every(([p, before]) => sameDirectory(before, stamp(p)));
}

export function beforeExchangeCreate(data, root, directory) {
  try {
    if (fs.realpathSync(data) !== data) return null;
    const parents = [];
    for (const p of [data, path.dirname(root), root]) {
      const before = stamp(p);
      if (!ownedDirectory(before)) return null;
      parents.push([p, before]);
    }
    return { data, parents, directory, files: Object.create(null) };
  } catch { return null; }
}

// Only after mkdir (no recursive flag, EEXIST never adopts), never reconstructed
// from a UUID-looking name, an empty .complete, or a permission mode.
export function afterExchangeCreate(s) {
  try {
    if (!verifyParents(s)) return null;
    const original = stamp(s.directory);
    if (ownedDirectory(original) && (original.mode & 0o7777n) === 0o700n) return { ...s, original };
  } catch { /* Missing identity only prevents retirement. */ }
  return null;
}

// Caller holds the reservation/settlement lane. Cooperating App instances
// never change an existing exchange's name or contents: a different bridge or
// a restarted App can only mkdir a different UUID, and the trusted command for
// this UUID has already exited. This is not an OS lock against a separate
// same-UID writer with unrestricted rename access to these roots.
export function retireOwnedExchange(s) {
  const remaining = [...exchangeFiles];
  const verify = p => {
    if (!sameDirectory(s.original, stamp(p))) return false;
    const dir = fs.opendirSync(p, { bufferSize: 4 });
    try {
      const expected = new Set(remaining);
      for (let i = 0; i <= remaining.length; i++) {
        const entry = dir.readSync();
        if (!entry) return expected.size === 0;
        if (!expected.delete(entry.name) || !sameFile(s.files[entry.name], stamp(path.join(p, entry.name)))) return false;
      }
      return false;
    } finally { dir.closeSync(); }
  };
  try {
    if (!verifyParents(s) || !verify(s.directory)) return;
    // Reserve a fresh destination outside core-calls, but still under the
    // checked App root. No recursive deletion or later orphan scavenging.
    const carrier = fs.mkdtempSync(path.join(s.parents[1][0], '.retired-core-'));
    const carrierStamp = stamp(carrier);
    const detached = path.join(carrier, path.basename(s.directory));
    const sameCarrier = () => verifyParents(s) && sameDirectory(carrierStamp, stamp(carrier));
    try {
      if (!sameCarrier() || !verify(s.directory)) return;
      // Detach once. No directory at the former path is ever removed. If a
      // post-rename check fails, preserve the detached tree for inspection.
      fs.renameSync(s.directory, detached);
      while (remaining.length) {
        if (!sameCarrier() || !verify(detached)) return;
        fs.unlinkSync(path.join(detached, remaining.shift())); // completion marker last
      }
      if (sameCarrier() && verify(detached)) fs.rmdirSync(detached);
    } finally {
      if (sameCarrier()) {
        try { fs.rmdirSync(carrier); } catch { /* Nonempty or no longer removable: retain. */ }
      }
    }
  } catch { /* Optional reclamation must not change a settled business result. */ }
}
