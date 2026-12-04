// Backend-only handoff to the registered tool that owns validation/delivery.
// Neither a serialized DTO nor a different invocation can redeem it.
const deliveries = new WeakMap();

export function offerReadDelivery(value, context, kind, { matches, reauthorize, retire }) {
  deliveries.set(value, { context, kind, matches, reauthorize, retire });
}

export async function retireDeliveredRead(value, context, kind, evidence, live) {
  const proof = deliveries.get(value);
  if (!proof || proof.context !== context || proof.kind !== kind) return;
  deliveries.delete(value);
  try {
    if (!live() || !proof.matches(evidence)) return;
    const guard = await proof.reauthorize();
    if (guard) await proof.retire(() => live() && guard() === true);
  } catch { /* Never replace a valid delivered response with optional cleanup. */ }
}
