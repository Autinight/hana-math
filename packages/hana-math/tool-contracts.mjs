export const sessionFileId = { type: 'string', minLength: 1, maxLength: 256, pattern: '^[A-Za-z0-9_-][A-Za-z0-9_.:-]*$' };

export const MAX_TARGET_STATEMENT_BYTES = 256 * 1024;

export const HORIZON_REPLY_TOOL = 'math_horizons_dialogue';
