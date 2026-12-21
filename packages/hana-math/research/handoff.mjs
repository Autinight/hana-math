import { message } from '../messages.mjs';

export function boundedSummary(r) {
  return message('B3', {
    assignment: r.assignment,
    runFactIdsOrNone: r.meta.verifiedFactIds.join(', ') || 'none',
  });
}
