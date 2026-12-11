// reference-sources.json is the immutable workspace snapshot inventory. These
// pins cover adapted bytes at the stable Host role skill paths.
export const WORKSPACE_REFERENCE_SHA256 = 'd2cb118ff00eae8129040fdd9998dcb71a0f2dd1bf17c46b64be022545118ddd';
export const WORKER_SKILL_SHA256 = Object.freeze({
  'construct-counterexamples/SKILL.md': '4754ebd98a0e069b9cefc6fc1b1c69327f93f402f334c0f7a9b440b4cbe2aada',
  'construct-toy-examples/SKILL.md': '20689c37930e7facbba27d8636f9fc34db713733ff386d87e1a87c034730fe63',
  'direct-proving/SKILL.md': 'fb324431306de432de4f1fa00721fe2b9f75e6e5e1e3da97797bc701bac0b661',
  'direct-proving/agents/openai.yaml': 'b23acf55233c76b0b1b1890acff9cc8444b90bb34f8d10439feb8bc0b5e28924',
  'identify-key-failures/SKILL.md': 'a2837e87929be50c284e4f8720c5cc1ead597b4797c7dc808825ae4cdbec2257',
  'identify-key-failures/agents/openai.yaml': 'f6648045889327d984a05079e49295e9d3c6d8abef2c91e6ac5394a00e158990',
  'obtain-immediate-conclusions/SKILL.md': 'abba4a9a4cb401b88f31ddf4704e419ecfb4b8c5e72a2ebe72ac562dd8656ac3',
  'query-memory/SKILL.md': '021c06c7a77e1fbdc691cc251568478d3bc05ef0220dba32ddefff713200b57c',
  'search-math-results/SKILL.md': '2a8c563f37c08800be6121a74584a073732b202e03e2c269c7af89312e49c332',
  'verify-proof/SKILL.md': '7c3eb4faf1a54f87133bfaf6496e9f00383671159c0ea6ab6092da31405aa5e4',
  'verify-proof/agents/openai.yaml': '2d1142d644bf4954b98784dd51822e094d89a7862a245a8549862348df5789ec',
});
export const VERIFIER_SKILL_SHA256 = Object.freeze({
  'check-referenced-statements/SKILL.md': 'c7d08ada1f4bcc32a447ba280cbc8060a3ee6a27038761f0df6de249a8ea8d31',
  'synthesize-verification-report/SKILL.md': '503bf4a0dbc8538a07d2752889c3234d0c18fc2d345c053524a2ec5356cdacb3',
  'synthesize-verification-report/agents/openai.yaml': '8ab06f0a246f74ad3834cc63b7472b2d66f1244b0ebc396d613fae2eced102fb',
  'verify-sequential-statements/SKILL.md': '8a9e66b9fdebee2528621a1fa3b3c5ba396cfb58a6b132ced3eae36ad978e293',
});
