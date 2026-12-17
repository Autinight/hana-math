export const UNSAFE_TOOLS = new Set([
  'read', 'write', 'edit', 'exec', 'exec_command', 'bash', 'shell', 'python', 'codemode', 'terminal', 'run_command', 'tool_call',
]);

export function isPreparedToolSelectionError(error) {
  return error?.code === 'APP_HOST_ERROR' && error.operation === 'session:set-active-tools'
    && error.message === 'Pi did not apply the complete prepared session tool selection'
    && (error.kind === undefined || error.kind === 'host');
}

function confirmEmpty(receipt, sessionId) {
  if (!receipt || receipt.ok === false || receipt.error || receipt.sessionId !== sessionId
    || receipt.effective !== 'current' || receipt.pendingToolNames !== null
    || !Array.isArray(receipt.toolNames) || receipt.toolNames.length !== 0) {
    throw Object.assign(new Error('TOOL_SELECTION_UNCONFIRMED'), { code: 'TOOL_SELECTION_UNCONFIRMED' });
  }
}

// Internal compatibility path for initial, pre-send selection only. The caller
// owns admission/idle proof and must fence every injected SDK call. On success
// verify the returned reapply receipt and independently read back the target.
export async function recoverFreshToolSelection(error, { sessionId, toolNames }, { setActiveTools, getToolSelection }) {
  if (toolNames.length === 0 || !isPreparedToolSelectionError(error)) throw error;
  const target = [...toolNames];
  // Pi can preserve the old order of retained names. Prove nothing is retained
  // before reapplying the unchanged request once; no recovery of these calls.
  confirmEmpty(await setActiveTools({ sessionId, toolNames: [] }), sessionId);
  confirmEmpty(await getToolSelection({ sessionId }), sessionId);
  return setActiveTools({ sessionId, toolNames: target });
}
