// reference-sources.json is the immutable workspace snapshot inventory. These
// pins cover adapted bytes at the stable Host role skill paths.
export const WORKSPACE_REFERENCE_SHA256 = '3a099ae45a74c42dac83b4c6268bfdc470f665b1fb20305807ebed6aaae72ee1';
export const WORKER_SKILL_SHA256 = Object.freeze({
  'construct-counterexamples/SKILL.md': '9d9d01e044abceb70e1d740778041c7983be92bee98e02ced0cc7aaae1e5320b',
  'construct-toy-examples/SKILL.md': '71307794a2ec0f82581be5b877b1d81c0591a2704b9386a04883392f1d3dccb8',
  'direct-proving/SKILL.md': '5ee4f5430641b88411641a602b32eec3738916b92bff4ed2f73c1bb702ca1fc6',
  'identify-key-failures/SKILL.md': '0b964c94800507e70ab2c47f2d5afee8b4c204ca3260c05ee4971a465e3b2417',
  'obtain-immediate-conclusions/SKILL.md': 'bbb34b1ed0c08a0501c9fc97028058484666f2d6a17ca0d98d6c7b0d5dd2eb74',
  'propose-subgoal-decomposition-plans/SKILL.md': 'dc3cf8809882d9c18c426e603465f9e0b8e10c1880a94a07220861147d2e6ec8',
  'query-memory/SKILL.md': '1cedbe8d03b8a5843e5716c2afe3e5a919a57983253663db67470ed5749f6bbc',
  'search-math-results/SKILL.md': '161002d02b4a2018c62e24b2ef46d287c5ae5fd6974086ebd03f900c91cc3853',
  'verify-proof/SKILL.md': '7c3eb4faf1a54f87133bfaf6496e9f00383671159c0ea6ab6092da31405aa5e4',
  'verify-proof/agents/openai.yaml': '2d1142d644bf4954b98784dd51822e094d89a7862a245a8549862348df5789ec',
});
export const VERIFIER_SKILL_SHA256 = Object.freeze({
  'check-referenced-statements/SKILL.md': 'c7d08ada1f4bcc32a447ba280cbc8060a3ee6a27038761f0df6de249a8ea8d31',
  'synthesize-verification-report/SKILL.md': '503bf4a0dbc8538a07d2752889c3234d0c18fc2d345c053524a2ec5356cdacb3',
  'synthesize-verification-report/agents/openai.yaml': '8ab06f0a246f74ad3834cc63b7472b2d66f1244b0ebc396d613fae2eced102fb',
  'verify-sequential-statements/SKILL.md': '8a9e66b9fdebee2528621a1fa3b3c5ba396cfb58a6b132ced3eae36ad978e293',
});
