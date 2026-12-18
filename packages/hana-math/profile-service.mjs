import { createHash, randomUUID } from 'node:crypto';
import { researchAppToolNames, researchOperations } from './research-bindings.mjs';
import { EXPLORER_CREATION_KEY, readExplorerContract, createExplorerInstance, explorerPersonaBinding, readExplorerMemoryProfile } from './explorer-profile.mjs';
import { EXPLORE_APP_READ_TOOLS } from './explorer-service.mjs';
import { PAPER_ROLE_IDS, ALL_PAPER_INTERNAL_TOOLS, paperRoleAppToolNames, isPaperRole } from './paper-studio/paper-roles.mjs';
import { REFINER_APP_TOOLS } from './refiner-session.mjs';

export const ROLE_TOOL_MODES = Object.freeze(['minimal', 'light', 'standard', 'full']);

export const ROLE_IDS = ['main', 'refiner', 'worker', 'verifier', 'explorer'];
export { PAPER_ROLE_IDS };
export const ALL_ROLE_IDS = Object.freeze([...ROLE_IDS, ...PAPER_ROLE_IDS]);
export function roleDefaultAvatarUrl(id) {
  return typeof id === 'string' && ALL_ROLE_IDS.includes(id)
    ? `./assets/avatars/role-${id}.png`
    : './assets/avatars/preset.png';
}
const ROLE_STATUS_APP_TOOLS = new Set([
  ...['main', 'worker', 'verifier'].flatMap((role) => researchAppToolNames(role)),
  ...REFINER_APP_TOOLS, 'math_team_refinement', ...Object.keys(researchOperations),
  'math_project', 'math_project_main', 'math_goal', 'math_goal_main', 'math_proof_refinement',
  'math_team_main', 'math_team_goal', 'math_team_subgoal', 'math_child_subgoal', 'math_team_explore',
  'math_paper', ...ALL_PAPER_INTERNAL_TOOLS,
]);
const previousToolName = {
  ...researchOperations,
  paper_writer_file: 'paper_file', paper_review_file: 'paper_file', paper_citation_file: 'paper_file', paper_reader_file: 'paper_file',
  math_refiner: 'math_proof_refinement', math_team_refinement: 'math_proof_refinement',
  math_child_subgoal: 'math_subgoal', math_team_subgoal: 'math_subgoal', math_team_explore: 'math_explore',
  math_team_main: 'math_project_main', math_team_goal: 'math_goal_main',
};
const APP_ID = 'hana-math';
export const PERSONA_MAX_BYTES = 128 * 1024;
export const AVATAR_LIMIT = 512 * 1024;
const FIELDS = ['name', 'latinName', 'model', 'thinkingLevel', 'identity', 'agentsMd'];
const FILES = { identity: 'identity.md', agentsMd: 'AGENTS.md' };
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const active = (agent) => agent?.state === 'active' && agent.deletedAt == null;
const bindingKey = (id) => `profile.role.${id}`;
const promptSyncKey = (id) => `profile.promptSync.${id}`;
const avatarKey = (kind, id) => `profile.avatar.${kind}.${id}`;
const sha256Trim = (text) => createHash('sha256').update(String(text ?? '').trim(), 'utf8').digest('hex');

// Trimmed SHA-256 hashes of shipped historical built-in prompts (from roles/*/card.json).
// Used on first upgrade from pre-sync installs to safely detect unmodified built-in files
// without ever overwriting user-customized prompts.
const KNOWN_BUILTIN_PROMPT_SHAS = Object.freeze({
  main: Object.freeze({
    identity: new Set([
      '115ae02f4a539b45760010c95b8e62e3f3ab99bf0b8285161f216ea39177eddc',
      'af450c35fe6ebb6645650505aaeba029660f0dc849bb89f0d4be0d60283ff73d',
      '6efab6b274df0ae4df0f4ca591f71be0508f16f0cc444992796ddf1d2b230219',
      '39e198710e121c80f5ff1cf912d0f13f6c1c398ffa3661477864e21b5b0ddb82',
      'dd893d447b9340d6b7c9cc849be0f320168b462411d1a864794faa1a82ddccaa',
      'b5a92488346d16c7191b2044922de7d89d4d79bc8ad709e71b0d0f5f3e81afa0',
    ]),
    agentsMd: new Set([
      '65502c18e36a5a1dc01bc3a22ba2f2632185a8c4271cb50cd4de15224a99c27e',
      '9af6643da32c9c276452e07dbaac0d7c17d8c9998b1931fdda38d28956366e5c',
      'fb0e2e7aafac89aa3bcbe3b51cf18dc592818819b5387e6e4968bbf324f3642a',
      '23dc3308a4a52429f72d6c1722eb1b5e250898d0700f6ccb6611b7dc0a3ca102',
      'de3bd1ff8cf5a76dcfcb9029e8f0d27e517cdb806d3a453569373cf4577a5b31',
      'a6c6c6b77b1f4102a4b6006075b78a2cf9f778d50bf077f01869a127db3e7642',
      '19a591a04954bd4c56e0b03739011c91934b42f939ec657206174ada48eccdfd',
      'a549670fd01a1af1803a54025d68e5cbafee6575b3b84e9b31c3b2c5d3842def',
      'c7f5f38551fc2ebb65ebd8e4673a88d466126564642e1ac2cffc64cb3c672dbc',
      '5c25ea40e06049762e69b0b99818a119ee85541a8fbc4a5a3b5b3230fa0b4e93',
      'f648504faac62eac2074e7cf8ccb54a0cbe0196b43ea83e771dd8d67f86fa750',
      '57c3e2607253da910b0226c692f8e95b572d5e47967104dd20b87820829f6164',
      'f03e2c2ec6e5a54204816765732d0f6e3ccb8aa413e078a8a2c40a63f19237f8',
      'c33e94fbe7f4cafa780e1a36f8ffab7a68c9d326d457cd1ee98eb6e239cfbb25',
      'fd1cdd570c1333201f42373f8ea44a19391fab1716894cfa3da56d22deec1a46',
      'c93c008baa2ec35b9509f562a69b12d655fa4e9cb0fc4e704fe797e8e8f96158',
      'a0e0c82a2d33d23d6b09ce62a52b1caa56dff6e0a2af18ad4046ac3ed3d51860',
      '8883072caaef5721944ebd8ceb3068888ccb34748ae644aee226f2dc19e30d38',
      'c13241b5ea0b617f49d6d473be9808b274337743590f850d2543f7ce7dd672d4',
      '9fcb0d63d131592bff4a338befd6aac2308275a77b58dd36e1b3fc62784a4fbd',
      'e00aad8f35953bb83df27110648a57d993174138d19a5d32e43cdbf88cc6614d',
      '106c4d4acec862eb117ca66b40824a6556e577dfab1a7d845ae325363d908669',
      '9d25e667799ba164edb2eb7e0452e7f64690484c82aa1959649ba2a006cf76f2',
      'd41747e858c1bd9ffe9df6a9628ea9dc3b47e50faf6a2d4f19a3ddb3d71dcdc6',
      '6b32ee4e871fdb5c7885fe2a0115ad5a43ca46de5df8b8a5018ec3509d19293d',
      '4ee1aebdceac800a8848287b040b020f80922c279323f011efa57abea77a3caf',
      'a0783ee3ba857c1385533987c4b5590499a606e35dc36fb184d2b45c8a56d00b',
    ]),
  }),
  refiner: Object.freeze({
    identity: new Set([
      '29904283b87e1cd9c838c00ce011957292fa3669f118cc25dd7ec149da99e7be',
      'bbff1b9b92e6381ca865a211a10ba56a9d6d943a577492bf907460a57ce24cd8',
      'db3c5a2b95c05208f966cfe0c3f6db71fa322b9dd0791c2e1b01f96a3747cf17',
    ]),
    agentsMd: new Set([
      '056e80c9f3b1ba5ccaf9df54ca968ab89ea00c313043a7398ebe6e0ed9ef1959',
      '756c4a45b6641a5a80fd550f083bd908e961b2f0eb8dd660c11ec8a60a971453',
      '047735de96460cfd1e40009b47a9a6623a81e88ecb83ec3b750f8727dab2211b',
      '3d2bfb165bff933723c826fe7f268ea2faa5f386519bcaddb3f032c6e202a8f6',
      '3d58acd1c2309c6d4f65f5a839e3d5762b39f5b9687f1292a5db64641c229dce',
      'd5e549d2e6f6ec3a8900f8f18c9142c92ebbbff217dd1bf9e54bb1bb46c250fc',
      'beb4a274e3c5f6576e9ce070e806efca67182c8f299f16183a1d0e55cf7521bb',
      'caadb574d4df19fc96a4386a3b72c55546c2bd864577bd1f5a97f547511b9773',
    ]),
  }),
  worker: Object.freeze({
    identity: new Set([
      '1a5f524501e298fb7a69d5ee85961c9bb1f2322b061b0e19371828b417cc50fc',
      'e5f9e4a2db3aee729037d9412288e4b977d879fedf48ed6488a6a7c97fafcf71',
      '82a5cb409ef68f4774a7a69f5495137656085762ea31b6ce982bbccaeb3e8e72',
      '467c210610b4cebebea7168256d1049b59478b2c97e0ecc85b1fefe448ed93e6',
      'daf59bf7b14a46ad535fc6962784717dcde68ebf9d564e1772f6f15c2eab8451',
    ]),
    agentsMd: new Set([
      '4cb1b8cc8b726a2d0cd823c35ad2d859e4928aa3c61382c0583d9232d9def1ce',
      '024525e1e52a3b02c9081a62bad94046d9e7c1954bf99b267d75b2f82f6ed39b',
      'cbf4633d23505301a0d71c4206477e76296cd99fc7e6853dd44ea0fc2cee864e',
      'd5b9715f6c11fa7801658a85f41ff7ca70991596d05d9b3fe1b71b4c9f46a925',
      '09ec1a2ffab5c176ac58f012a04964604de3a2b42ce05a09f3eda431bab8f660',
      'd93771ae432a833202801e7adcac6280b9c27728ecad87cea41c0d129ea71c72',
      '2c18f9b76c7f774de2fe9d7ec5f495aa32587b0dc6e3603889e5b644530baefe',
      'f0dcf5a6bbf96104fc502f703cc2a6dd744244c334ace6bd51ced0ed8036f7ed',
      '09ac476da4c99ea16412a3c68ac051dedcb839ef2e928187eabcb971106ffe21',
      '6b59819aaff009c1b83604d4162c84c801577fc0d42a53253499f8414e95eb4d',
      '727c5454d28e01a16a9a4a1dc951d788fced1f944c6d6fbc6ac080ad45efea3c',
      'd717980ba1dc4d30c5cd847eb41e56efb5c5fe55c9ed3f9765b8cea8fd4372ab',
      'aa26fc3aa2900e16cc7cde90036c7d9c7ca0c059b7a9ec0ce153a7b156cbbcc5',
      '40bdc130075c3f5bfdcad393181123a256699e08bf8329c68815b28d0a6da2fd',
      'a5ef6b47364ce8b4a1cd2c71a3d9ab1801efe61e5cd5daeee1e2254c8e508a80',
      'a5ddbacc51ecdd173479b370841fba8a26ad9f8a47fc518164fe7de071c187d3',
    ]),
  }),
  verifier: Object.freeze({
    identity: new Set([
      '487a87c23e7f16c9aceaf817c797a337044c8234f1e013f99656358c2e50787d',
      '794084e002af305bb6e10868a6a144add0f986dcffdf501656a42f077d937b49',
      '6abf50bd591cb4993dc84175d9a92148f8b17305f749084049880eba2574b9b2',
      '7c747c729763f1107043eac7342858188a12bb75b9647e8f41afe7f1b05414ee',
    ]),
    agentsMd: new Set([
      'aa8e43e19b34c8fc1c503f8fa06c84d16486649334d98d010df7b11dd0d97ae1',
      '0276b34a5370ca5ab609ba1ae9de880a2f0232794733fc4e2e2cd01aee84f6e7',
      '3b2515bbdaf22cecede7c7914b5700dbba7e7ea190055c8a78383ce542397c3d',
      'f862f2ad8bdc71b81bf03d362dfcddd23d89e4a8f2c2ebcfe0a1ff23778310fb',
      '784e80ac5625f4bacbada85a20ef7d2be6dbeaa89f08ca4842abbef93d10c67c',
      '5ae8d3ef1519c05db3ddbcfe7817a2b50bafc2361743aa4cd42586571f250b62',
      '9ff4a5b352a0ef7bf17214ab482bf96d02861d15a87d17e77ba0d09fb3c9bfe7',
      '4f4ec62342c5f79aaf7b48d3fdb847c40ae07d7d898b8a95d661da3e449ae755',
      '245e707836a3c3048b27b08cc65c488b507b37398bd2578a5fdef6bb4ca3de45',
      '0424f260d7414c8935f573306be9031d5721ef0081249a9727711aecc1091804',
      'eae23d9ff340568d02632dd4faf6782f4f54ff4b007a177d517f9b655e97898e',
    ]),
  }),
  explorer: Object.freeze({
    identity: new Set([
      '87b36dd1f98cfececdcc1994e40afd52ceac0c1cd651bff838fd71f830537c54',
      'd9e90365ccddf5e59fde2099f17c47f63bc74c3a53548c1552a19dc64d012624',
      'bcac655308ea50116b6eff8c6c4ff5b3a0531aa462222639d1de43b5150dee22',
      'c8a1cd0fc295a7343da492888c78cf5304c98da5466254cf48f139107d0d5a45',
      '16bb62d69feb4cbd38db2858b28ffb4a6f649c33b653a16e095e48a1d3a40c1f',
    ]),
    agentsMd: new Set([
      'd82fd7cda58d8b8403f32702301ee9ce71fc2b41f3c3c58543c55f7c2edcbd32',
      'eacd5fdccffec3c7eff9cfe1fe7a45aafd12ed1fb9e771cedc35763aa39cb288',
      'a40b6b5094bdcd00fd341569ad51f58f1699c9d88540ab60e3fb8fe49e0daf5e',
      '31337a9691f0dd774bd2cf55540ae7ef8da49049a6ad3eae2365479a7b54e779',
      'da7e3b4917f9be4b9322606d299ef4800c8f6b747e5dd47c5e84cb5d9845ad28',
      '4cee9de5da9c891e11313b5c9f9401730c9a57464a24cc519632be422df1fd15',
      '13e413646a9198997773dfc64450e40f91534e3672e0834ac2d437a6ff9904dc',
      '5a29840b07d7da39734b58eae7676f27436bc51f5ac3dfa91cd996e33796b59b',
    ]),
  }),
  'paper-editor': Object.freeze({
    identity: new Set([
      '354170204f2d7aa1a5cb1bfed84a569dd13e1fd8f52890a0f640d24b957357e0',
      '8401064c05a71df5f97b74df97193a66eb81b681f56cb2b66178bf17cd43c82d',
      '4cfc809f7d66f6cf72b4be520deb82a0c5c95a867070f18a6e119fb66a43f442',
      '1ea00cc4bd08ec93ff8d5b6c30b0af1b2ddaed506d1f29df02f2b68ef23bb176',
    ]),
    agentsMd: new Set([
      '9aba825ac24538d98e35d36c2d174c376530fe4c6bfb59f714f35332e5e6d038',
      '1a706506624f575b01c1d2bdee0ffc758331388356fb7724b434849a20dfda31',
      '8170a264213de6bd6e2a93ef4374197ea494a072cda6c437bb988eb597b1b28c',
      '3e0026c07db345bc453b6b80b87a66b410613f3c7f2cb4bc0493cb88026e1bb4',
      '4db6ca034e8e68d42786ccfd5607ae1747d28a0cc152e6344f185165b30a1ab0',
      '581d5660fffac19fbb38ac2c71e5119850e3ac288236298aaa430661e8789ad6',
      'bec773bbe8096b6dacdf874e0deec165a76ac55758753027aa8ba8960ead017b',
    ]),
  }),
  'paper-writer': Object.freeze({
    identity: new Set([
      '7a5843f2cda96bd4417f641a5dbd2e0c2d220bb335c4b7b43cdc08f552fe3eea',
      'cde959a2db77679a9e7ecb927048522d66b9d1f8d1f31576ddd6dda08bf0bd68',
      'e664b22fe53c7c7206c11fd8670c6a0203dce460f929373d492b1529ed76201b',
      '578c6170b62a82561068b735e3aab4c1cab15b720a330d1279a41db148563ae1',
    ]),
    agentsMd: new Set([
      '4da8b615be83507c8ac3e533b19263f8ad1432b5ea037b17258f957cb5b7287d',
      '468956c17b9c626551223ecac7cbab70d1b69f8b75f8dd9d87f4b9e5ec0edb8f',
      '6e9911f4adc3a49ea1553b59c64d74e8e602250bef42a1c3177fd0113905a46a',
      'd8f5fa798a1c9490ac09d2d9157f884463e73aa50ffbca60f4f6d0a7c048a5ed',
      'e6d789c08146ea352e66ae018ddc1a946f3b4e2e885b6689d8620b344380935f',
      '085a2dffd7a83730d451069c2d30d1d44aa90ec4afd47bd9f5f6161113f460dd',
    ]),
  }),
  'paper-referee': Object.freeze({
    identity: new Set([
      '7c4b536fe4df8e34796f57c4afa77b77ec93be96e3482c53eb4e0ff37a2f7b68',
      'b25e822e49c3e636988085bbb053b11615ef8991186d10166dec0d10f2573cf5',
      '82912f619acc269fa88af78ef03542b71fe48de2943343d389d03025741a746f',
      '2eec8efe197f90249c651aa1e534b4727bdd3332d5e5dd995ec0d76e822862ef',
    ]),
    agentsMd: new Set([
      '7ee77118963d88fde9d294d6535d453fe9202439dd9a6920d869c8986886d27a',
      'caf154ff35478e0dcf706817528fe8c53b5f1fd1cc05c00d64e3f59382963ba3',
      '6e6528889fc3bf629a9ee1e4912be76a1755e037802d983c0f944b7ac4b7bd26',
      '990be626221c2ec9fc51124b40f74b4bd1cc7a9f83fcf966bc74af5418c58d2c',
      'a31528142d3c6bb1f1617886f918d396d8069fd22a0c97e939580eb65975ee8a',
      '7e5f04390be1e2bfda205829e647a28a39ed4a1f39a2b1d24fae47d1496d7d05',
    ]),
  }),
  'paper-citation': Object.freeze({
    identity: new Set([
      '28f6931902885ee3e30abe72054eadf9a05c33da9b309ee23f15439f0f5accad',
      'd33fb881f30be018593c7a4f79f01176992a9ef9ede2282e960465bb9415b1d6',
      '4559bdcd5ea0aae7cd37c408e029ed1941c2aaf1017e9735e7735f91aa9db9e1',
      'dccac06856f1ee86ed5198312eeb2efec04bf4348b09de44ce76adf13ef75ebb',
    ]),
    agentsMd: new Set([
      '6dac4c57e92eaa3d2f4e1e1ebd61946803ede80f6f3e36479db79ede3c630c97',
      'eb038e1a998ab11a9500252a2d1c8a34d8291e9e8f715b3b04709683ea4397c0',
      '9ba1bf6aa4aaf1c966565aa132c7099a67ce9c5ab6fc66005cb6a66758cd5a93',
      '026a581eac1f89c5f711a2068ec6d7a8d7c9849ddc4debc5cd70bb209d019ef4',
      'cb0d87e4ebedab9d8c3c9a0ce53e44eae7383137a28aae42099f90f86c55ec63',
      'a434443887d412b48bf0659f4c538384a6d41b8a564e8d0702a92ca6b5382e6a',
      'ce167f4a939fe29a292ad84b65a446db7a1d99dd8c0ea868a71b0a9a0f363a3d',
    ]),
  }),
  'paper-reader': Object.freeze({
    identity: new Set([
      '7d73f13aa757346c3cd80e9095ff594b6b78d241a725a9809b9daa9213bb7a12',
      '0a61ebb15a0ae33290610b5c5370fe1a54dd997da75fb976441222cdc2fda533',
      '8232be437f255f2e2371af8c54838709aad50a9a1e87cb579dd8f4524db977fe',
      'aaec248a99c676de4168b21448f9d30a230249c9454c44734a87acd125fabf1a',
    ]),
    agentsMd: new Set([
      '8bb0fa875592e9b3bddb8e7d1a0b7bfcf94039e3b56964af91c455bfd05e4746',
      '00da2fc115f4f499f72b9bfa579e70dd243555bb8f964f9552f4e3c88106a4b8',
      'cf2570ddae7ad1616032ecbee0b44494b9aee8f6c07741d08a6b1ab445479327',
      '6b0c5c9808aaa64d08eb7e0c40fef89bac3ddfbf6764defd2d0f99677e93159f',
      '4e7bf39a1a22c6063bd6939fd2ae8a34f0455873dd9a1ec7f822b8a9f0d49617',
      '44d1372e6a736f1476707c81cf3b77b02435fe4c67ae457b08e7721aa65c068b',
    ]),
  }),
});

export class ProfileError extends Error {
  constructor(code, message, status = 400, applied) {
    super(message); this.code = code; this.status = status; this.applied = applied;
  }
}
const fail = (code, message, status) => { throw new ProfileError(code, message, status); };

export function publicAssistant(agent) {
  return active(agent) && agent.visibility === 'public' && agent.ownerPluginId === null
    && (!agent.plugin || (agent.plugin.visibility === 'public' && agent.plugin.ownerPluginId === null));
}
function ownRole(agent, id) {
  return agent?.ownerPluginId === APP_ID && ['plugin_private', 'private'].includes(agent.visibility)
    && agent.plugin?.ownerPluginId === APP_ID && ['plugin_private', 'private'].includes(agent.plugin.visibility)
    && agent.plugin.kind === 'role' && agent.plugin.roleId === id;
}
function recoverable(agent, id) {
  const base = `hana-math-${id}`;
  return ownRole(agent, id) && active(agent) && (agent.id === base || new RegExp(`^${base}-[a-f0-9-]{36}$`).test(agent.id));
}
function hostError(error) {
  if (error instanceof ProfileError) return error;
  const code = String(error?.code || '');
  const message = String(error?.message || error || '');
  if (/DENIED|FORBIDDEN|ACCESS|PERMISSION/i.test(code) || error?.status === 403 || error?.kind === 'permission'
    || /permission|capability|does not belong|not authori[sz]ed|access denied/i.test(message)) {
    return new ProfileError('FORBIDDEN', 'Hana 未授权此读取或保存操作，请检查 Math 应用权限。', 403);
  }
  if (/conflict|already exists|already in use/i.test(`${code} ${message}`)) return new ProfileError('CONFLICT', '目标已存在或已发生变化，请重新打开编辑器。', 409);
  if (/not_found|not found/i.test(`${code} ${message}`)) return new ProfileError('NOT_FOUND', '目标不存在，请重新打开编辑器。', 404);
  return new ProfileError('HOST_ERROR', 'Hana 操作失败，未确认的字段不会被报告为已保存。', 502);
}
function checked(result) {
  if (!result || result.error || result.ok === false) throw result?.error || new Error('Invalid host result');
  return result;
}
function rows(result, key) {
  checked(result);
  if (!Array.isArray(result[key])) throw new Error(`Invalid ${key} list`);
  return result[key];
}
function modelRef(value) {
  return record(value) && typeof value.provider === 'string' && value.provider && typeof value.id === 'string' && value.id
    ? { provider: value.provider, id: value.id } : null;
}
function validThinkingLevel(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 128 || /[\x00-\x1f\x7f]/.test(trimmed) || trimmed === 'auto') return null;
  return trimmed;
}
function modelThinkingLevels(row) {
  if (row?.reasoning === false) return [];
  const levels = [];
  const seen = new Set();
  for (const key of ['thinkingLevels', 'customThinkingLevels']) {
    const list = row?.[key];
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      const level = validThinkingLevel(item);
      if (level && !seen.has(level)) { seen.add(level); levels.push(level); }
    }
  }
  return levels;
}
function modelThinkingLevelLabels(row) {
  if (!record(row?.thinkingLevelLabels)) return null;
  const labels = {};
  for (const [key, value] of Object.entries(row.thinkingLevelLabels)) {
    const k = validThinkingLevel(key);
    const v = typeof value === 'string' && value.trim() && value.trim().length <= 64 && !/[\x00-\x1f\x7f]/.test(value) ? value.trim() : null;
    if (k && v) labels[k] = v;
  }
  return Object.keys(labels).length ? labels : null;
}
function modelThinkingLevelOrder(row) {
  if (!Array.isArray(row?.thinkingLevelOrder)) return [];
  const order = [];
  const seen = new Set();
  for (const item of row.thinkingLevelOrder) {
    const level = validThinkingLevel(item);
    if (level && !seen.has(level)) { seen.add(level); order.push(level); }
  }
  return order;
}
function versionOf(value) {
  if (!record(value) || !Object.keys(value).length) return null;
  const result = {};
  for (const key of ['mtimeMs', 'size', 'sha256', 'etag', 'sequence']) if (Object.hasOwn(value, key)) result[key] = value[key];
  return Object.keys(result).length ? result : null;
}
export function resourceBytes(content) {
  let bytes;
  if (typeof content === 'string') bytes = Buffer.from(content, 'utf8');
  else if (content instanceof Uint8Array) bytes = Buffer.from(content);
  else if (content instanceof ArrayBuffer) bytes = Buffer.from(content);
  else if (content?.type === 'Buffer' && Array.isArray(content.data) && content.data.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) bytes = Buffer.from(content.data);
  else if (record(content) && Object.keys(content).every((key, i) => key === String(i)) && Object.values(content).every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) bytes = Buffer.from(Object.values(content));
  else throw new Error('Unsupported ResourceIO content');
  return bytes;
}
function decodeText(content) {
  const bytes = resourceBytes(content);
  if (bytes.length > PERSONA_MAX_BYTES) fail('RESOURCE_TOO_LARGE', '人格文件超过 128 KiB，不能在此编辑。', 413);
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}
export function validateAvatar(value) {
  if (typeof value !== 'string' || value.length > Math.ceil(AVATAR_LIMIT / 3) * 4 + 40) fail('INVALID_AVATAR', '头像须为不超过 512 KiB 的 PNG、JPEG 或 WebP。', 400);
  const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!match || match[2].length % 4 !== 0) fail('INVALID_AVATAR', '头像只接受 PNG、JPEG 或 WebP base64 数据。', 400);
  const bytes = Buffer.from(match[2], 'base64');
  const valid = match[1] === 'png' ? bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    : match[1] === 'jpeg' ? bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
      : bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP';
  if (!bytes.length || bytes.length > AVATAR_LIMIT || bytes.toString('base64') !== match[2] || !valid) fail('INVALID_AVATAR', '头像类型、编码或大小无效。', 400);
  return value;
}
function validateInput(input) {
  const allowed = ['revision', ...FIELDS, 'avatarDataUrl'];
  if (!record(input) || Object.keys(input).some((key) => !allowed.includes(key))) fail('INVALID_INPUT', '请求含不支持的字段。', 400);
  if (typeof input.revision !== 'string' || !input.revision) fail('INVALID_INPUT', '缺少编辑版本，请重新打开编辑器。', 400);
  if (typeof input.name !== 'string' || !input.name.trim() || input.name.length > 128 || /[\x00-\x1f\x7f]/.test(input.name)) fail('INVALID_INPUT', '名称不能为空，且须不超过 128 个字符。', 400);
  if (typeof input.latinName !== 'string') fail('INVALID_INPUT', '英文名称必须是文本。', 400);
  const latinName = input.latinName.normalize('NFC').trim().replace(/\s+/g, ' ');
  if (Array.from(latinName).length > 32 || (latinName && (!/^[\p{Script=Latin}0-9 ._'’()-]+$/u.test(latinName) || !/\p{Script=Latin}/u.test(latinName)))) fail('INVALID_INPUT', '英文名称须为最多 32 个拉丁字母、数字、空格或常用标点。', 400);
  for (const field of ['identity', 'agentsMd']) if (typeof input[field] !== 'string' || Buffer.byteLength(input[field], 'utf8') > PERSONA_MAX_BYTES) fail('INVALID_INPUT', '每个人格字段须为不超过 128 KiB 的文本。', 400);
  if (input.model !== null && (!record(input.model) || Object.keys(input.model).some((key) => !['provider', 'id'].includes(key)) || !modelRef(input.model))) fail('INVALID_MODEL', '模型须为目录中的 provider/id。', 400);
  let thinkingLevel;
  if (Object.hasOwn(input, 'thinkingLevel')) {
    if (input.thinkingLevel === null || input.thinkingLevel === '') thinkingLevel = null;
    else {
      thinkingLevel = validThinkingLevel(input.thinkingLevel);
      if (!thinkingLevel) fail('INVALID_THINKING_LEVEL', '思考强度无效。', 400);
    }
  }
  if (Object.hasOwn(input, 'avatarDataUrl')) validateAvatar(input.avatarDataUrl);
  return { ...input, name: input.name.trim(), latinName, model: modelRef(input.model), thinkingLevel };
}

export function createProfileService(sdk, { now = Date.now, maxRevisions = 128, ttl = 20 * 60 * 1000 } = {}) {
  const revisions = new Map();
  const locks = new Map();
  const syncedPromptSignatures = new Map();
  function isBuiltinUnmodified(id, agentId, field, doc, baseline) {
    if (doc?.source === 'template') return true;
    const currentSha = sha256Trim(doc?.text);
    if (record(baseline) && baseline.agentId === agentId && baseline[`${field}Sha256`] === currentSha) return true;
    return Boolean(KNOWN_BUILTIN_PROMPT_SHAS[id]?.[field]?.has(currentSha));
  }
  function promptStatusFor(id, agentId, data, tpl, baseline) {
    if (!agentId) return 'preset';
    if (!tpl) return 'up-to-date';
    let anyOutdated = false;
    let anyCustomized = false;
    for (const field of Object.keys(FILES)) {
      if (sha256Trim(data[field]) === sha256Trim(tpl[field])) continue;
      anyOutdated = true;
      if (!isBuiltinUnmodified(id, agentId, field, data.docs?.[field], baseline)) anyCustomized = true;
    }
    if (!anyOutdated) return 'up-to-date';
    return anyCustomized ? 'customized' : 'outdated-builtin';
  }
  function target(kind, id) {
    if (!['assistant', 'role'].includes(kind) || typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(id) || !/[A-Za-z0-9]/.test(id) || (kind === 'role' && !ALL_ROLE_IDS.includes(id))) fail('NOT_FOUND', '未知成员。', 404);
    return `${kind}:${id}`;
  }
  function prune() {
    for (const [token, entry] of revisions) if (entry.expires <= now()) revisions.delete(token);
    while (revisions.size >= maxRevisions) revisions.delete(revisions.keys().next().value);
  }
  async function serial(key, action) {
    const previous = locks.get(key) || Promise.resolve();
    let release;
    const pending = new Promise((resolve) => { release = resolve; });
    locks.set(key, pending);
    await previous;
    try { return await action(); }
    finally { release(); if (locks.get(key) === pending) locks.delete(key); }
  }
  async function avatar(kind, id) {
    const value = await sdk.storage.global.get(avatarKey(kind, id), null);
    if (value !== null) return { avatarUrl: validateAvatar(value), avatarSource: 'math' };
    if (kind === 'role') return { avatarUrl: roleDefaultAvatarUrl(id), avatarSource: 'reference' };
    if (['shiraha', 'xiaojingyu'].includes(id)) return { avatarUrl: `./assets/avatars/${id}.png`, avatarSource: 'reference' };
    return { avatarUrl: './assets/avatars/default.svg', avatarSource: 'default' };
  }
  async function roleBindings(ids = ALL_ROLE_IDS) {
    const agents = rows(await sdk.agents.list({ lifecycle: 'all' }), 'agents');
    const bindings = {};
    for (const id of ids) {
      try { bindings[id] = await resolveRole(id, agents); }
      catch (error) {
        bindings[id] = { agent: null, state: 'unavailable', errorCode: hostError(error).code };
      }
    }
    return bindings;
  }
  async function resolveRole(id, givenAgents, { allowStaleExplorerMarker = false } = {}) {
    const agents = givenAgents || rows(await sdk.agents.list({ lifecycle: 'all' }), 'agents');
    const binding = await sdk.storage.global.get(bindingKey(id), null);
    if (id === 'explorer') {
      const marker = await sdk.storage.global.get(EXPLORER_CREATION_KEY, null);
      if (marker !== null && (marker?.schemaVersion !== 1 || marker.state !== 'ready' || marker.agentId !== binding?.agentId)) {
        if (!allowStaleExplorerMarker) fail('EXPLORER_CREATION_UNCONFIRMED', 'Explorer creation is unconfirmed; save Explorer in Math settings to reconcile.', 409);
        const markerAgent = typeof marker?.agentId === 'string' ? agents.find((agent) => agent?.id === marker.agentId) : null;
        if (markerAgent && ownRole(markerAgent, id) && active(markerAgent)) {
          return { agent: markerAgent, state: 'recovered', mapped: false };
        }
        if (binding === null) return { agent: null, state: 'preset', mapped: false };
      }
    }
    if (binding !== null) {
      if (!record(binding) || typeof binding.agentId !== 'string') fail('INVALID_BINDING', 'Math 成员绑定无效，未接管任何 Agent。', 409);
      const row = agents.find((agent) => agent?.id === binding.agentId);
      if (row && !ownRole(row, id)) fail('FORBIDDEN', '绑定不属于此 Math 角色，拒绝编辑。', 403);
      if (row && active(row)) return { agent: row, state: 'active', mapped: true };
      return { agent: null, state: row ? 'retired' : 'missing', mapped: true, previousId: binding.agentId };
    }
    const candidates = agents.filter((agent) => recoverable(agent, id));
    if (candidates.length > 1) fail('AMBIGUOUS_INSTANCE', '存在多个未绑定实例，未自动选择。', 409);
    return { agent: candidates[0] || null, state: candidates.length ? 'recovered' : 'preset', mapped: false };
  }
  async function getRoleModel(role) {
    try {
      target('role', role);
      const binding = await resolveRole(role);
      if (!binding.agent) {
        if (binding.state === 'retired') fail('ROLE_RETIRED', 'Math 角色实例已退役，请先在 Math 中保存有效角色配置。', 409);
        if (binding.state === 'missing') fail('ROLE_MISSING', 'Math 已保存的角色实例不存在，请先在 Math 中保存有效角色配置。', 404);
        fail('ROLE_NOT_CONFIGURED', 'Math 角色尚未保存为实例，请先在 Math 中选择模型并保存。', 409);
      }
      const agentId = binding.agent.id;
      const { config } = checked(await sdk.agents.config({ agentId }));
      if (!record(config)) throw new Error('Invalid config');
      const model = modelRef(config.models?.chat);
      if (!model) fail('MODEL_NOT_CONFIGURED', 'Math 角色未保存聊天模型，请先在 Math 中选择模型并保存。', 409);
      const thinkingLevel = validThinkingLevel(config.models?.chat_thinking_level);
      const latest = await resolveRole(role);
      if (latest.agent?.id !== agentId || latest.state !== binding.state || latest.mapped !== binding.mapped) {
        fail('CONFLICT', 'Math 角色绑定或实例在读取模型时改变，请重新查询。', 409);
      }
      return {
        role, agentId, instanceState: latest.state, model, source: 'saved-role',
        ...(thinkingLevel ? { thinkingLevel } : {}),
      };
    } catch (error) { throw hostError(error); }
  }
  // Additional App names are for trusted backend checks only, never model input
  // or permission grants. Builtins are not App configuration switches.
  async function getRoleToolStatus(role, options = {}) {
    try {
      target('role', role);
      if (!record(options) || ![Object.prototype, null].includes(Object.getPrototypeOf(options))
        || Reflect.ownKeys(options).some((key) => key !== 'additionalAppTools')
        || (Object.hasOwn(options, 'additionalAppTools') && !Object.hasOwn(Object.getOwnPropertyDescriptor(options, 'additionalAppTools'), 'value'))) {
        fail('INVALID_INPUT', 'Tool-status options contain unsupported fields.', 400);
      }
      const { additionalAppTools = [] } = options;
      if (!Array.isArray(additionalAppTools) || additionalAppTools.length > ROLE_STATUS_APP_TOOLS.size
        || new Set(additionalAppTools).size !== additionalAppTools.length
        || ![...additionalAppTools].every((name) => typeof name === 'string' && ROLE_STATUS_APP_TOOLS.has(name))) {
        fail('INVALID_INPUT', 'Additional tools must be a bounded, unique list of this App\'s tool names.', 400);
      }
      if (role === 'explorer' && additionalAppTools.length) fail('INVALID_INPUT', 'Explorer only uses its fixed read-only research tools.', 400);
      const baseRoleTools = role === 'explorer'
        ? [...EXPLORE_APP_READ_TOOLS]
        : role === 'refiner'
          ? [...REFINER_APP_TOOLS]
          : isPaperRole(role)
            ? paperRoleAppToolNames(role)
            : researchAppToolNames(role);
      const toolNames = role === 'explorer'
        ? baseRoleTools
        : [...new Set([...baseRoleTools, ...additionalAppTools])];
      const binding = await resolveRole(role);
      if (!binding.agent) fail('ROLE_NOT_CONFIGURED', '角色没有活跃的已保存实例。', 409);
      const agentId = binding.agent.id;
      const { config } = checked(await sdk.agents.config({ agentId, scope: 'own' }));
      if (!record(config)) throw new Error('Invalid config');
      const latest = await resolveRole(role);
      if (latest.agent?.id !== agentId || latest.state !== binding.state || latest.mapped !== binding.mapped) conflict();
      const explicit = Object.hasOwn(config, 'tool_call_mode');
      const explicitMode = ROLE_TOOL_MODES.includes(config.tool_call_mode) ? config.tool_call_mode : null;
      const legacyLightweightTools = typeof config.lightweight_tools === 'boolean' ? config.lightweight_tools : null;
      // Host App tools are default-on within an enabled App, not an explicit
      // allowlist. An older saved Worker with no fact_get key can select it in
      // a new round/session; an explicit false here or an App/Host denial is
      // not overridden. This read neither migrates config nor updates existing
      // session selections and does not itself grant model exposure.
      const app = config.extensions?.app?.[APP_ID];
      return { role, agentId, resolvedMode: explicit ? explicitMode : legacyLightweightTools === false ? 'full' : 'standard',
        modeSource: explicit ? explicitMode ? 'explicit' : 'invalid' : legacyLightweightTools === null ? 'default' : 'legacy',
        explicitMode: explicit ? explicitMode : null, legacyLightweightTools,
        appEnabled: typeof app?.enabled === 'boolean' ? app.enabled : true,
        ...(role === 'explorer' ? { businessTools: [], readOnlyTools: [...EXPLORE_APP_READ_TOOLS] } : {}),
        disabledTools: toolNames.filter(name => (app?.tools?.[name] ?? app?.tools?.[previousToolName[name] ?? name]) === false) };
    } catch (error) { throw hostError(error); }
  }
  async function setRoleToolMode(role, expectedAgentId, toolMode) {
    const key = target('role', role);
    if (typeof expectedAgentId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(expectedAgentId)
      || !ROLE_TOOL_MODES.includes(toolMode)) fail('INVALID_INPUT', '需要角色实例及明确工具模式。', 400);
    return serial(key, async () => {
      let attempted = false, applied = false;
      try {
        const before = await getRoleToolStatus(role);
        if (before.agentId !== expectedAgentId) conflict();
        if (before.resolvedMode === toolMode) return { saved: true, changed: false, sessionEffect: 'new-session-required', previousMode: before.resolvedMode, status: before };
        // A narrow host write, not a config replacement. Never clone or repair a binding.
        attempted = true;
        checked(await sdk.agents.updateConfig({ agentId: expectedAgentId, scope: 'own', partial: { tool_call_mode: toolMode } }));
        const after = await getRoleToolStatus(role);
        if (after.agentId !== expectedAgentId) conflict();
        if (after.explicitMode !== toolMode) fail('SAVE_NOT_CONFIRMED', '工具模式写后未确认。', 502);
        applied = true;
        return { saved: true, changed: true, sessionEffect: 'new-session-required', previousMode: before.resolvedMode, status: after };
      } catch (error) {
        // Host errors can follow persistence. Observe once, without retry or rollback.
        if (attempted && !applied) {
          try { const after = await getRoleToolStatus(role); applied = after.agentId === expectedAgentId && after.explicitMode === toolMode; } catch { /* unknown */ }
        }
        const result = hostError(error);
        result.applied = applied ? ['tool_call_mode'] : [];
        result.writeState = attempted ? applied ? 'confirmed' : 'unconfirmed' : 'not-attempted';
        throw result;
      }
    });
  }
  async function template(id) {
    const { role } = checked(await sdk.roles.get({ roleId: id }));
    if (role?.appId !== APP_ID || role.roleId !== id || typeof role.agent?.name !== 'string' || typeof role.prompts?.identity !== 'string' || typeof role.prompts?.agents !== 'string') throw new Error('Invalid role template');
    return { name: role.agent.name, latinName: '', model: null, thinkingLevel: null, identity: decodeText(role.prompts.identity), agentsMd: decodeText(role.prompts.agents) };
  }
  async function persona(agentId, field) {
    const ref = { kind: 'agent', name: agentId, path: FILES[field] };
    const before = checked(await sdk.resources.stat(ref));
    if (typeof before.exists !== 'boolean' || before.isDirectory) throw new Error('Invalid resource stat');
    if (before.version?.size > PERSONA_MAX_BYTES) fail('RESOURCE_TOO_LARGE', '人格文件超过 128 KiB。', 413);
    const result = checked(await sdk.resources.read(ref));
    const after = checked(await sdk.resources.stat(ref));
    const version = versionOf(result.version);
    if (before.exists !== after.exists || !equal(versionOf(before.version), versionOf(after.version)) || (after.exists && (!version || !equal(version, versionOf(after.version))))) fail('CONFLICT', '人格文件在读取期间改变，请重新打开。', 409);
    return { text: decodeText(result.content), version, exists: after.exists, source: result.metadata?.fromTemplate === true ? 'template' : 'agent' };
  }
  async function agentSnapshot(kind, id, agent) {
    const input = { agentId: agent.id, ...(kind === 'assistant' ? { scope: 'all' } : {}) };
    const { config } = checked(await sdk.agents.config(input));
    if (!record(config)) throw new Error('Invalid config');
    const docs = {};
    for (const field of Object.keys(FILES)) docs[field] = await persona(agent.id, field);
    return {
      agentId: agent.id, name: typeof config.agent?.name === 'string' ? config.agent.name : agent.name,
      latinName: typeof config.agent?.latinName === 'string' ? config.agent.latinName : '', model: modelRef(config.models?.chat),
      thinkingLevel: validThinkingLevel(config.models?.chat_thinking_level),
      identity: docs.identity.text, agentsMd: docs.agentsMd.text, docs,
    };
  }
  async function snapshot(kind, id) {
    target(kind, id);
    let state; let data; let templatePrompts = null; let promptSyncStatus = null;
    if (kind === 'assistant') {
      const agents = rows(await sdk.agents.list({ scope: 'all', lifecycle: 'active' }), 'agents');
      const matches = agents.filter((agent) => agent?.id === id);
      if (!matches.length) fail('NOT_FOUND', '助手不存在或已退役。', 404);
      if (matches.length !== 1 || !publicAssistant(matches[0])) fail('FORBIDDEN', '只能编辑公开的活跃用户助手。', 403);
      data = await agentSnapshot(kind, id, matches[0]);
      state = 'active';
    } else {
      const binding = await resolveRole(id); state = binding.state;
      if (binding.agent) {
        data = await agentSnapshot(kind, id, binding.agent);
        const tpl = await template(id).catch(() => null);
        if (tpl) {
          templatePrompts = { identity: tpl.identity, agentsMd: tpl.agentsMd };
          const baseline = await sdk.storage.global.get(promptSyncKey(id), null).catch(() => null);
          promptSyncStatus = promptStatusFor(id, binding.agent.id, data, tpl, baseline);
        }
      } else {
        data = { ...await template(id), agentId: null, docs: {} };
        templatePrompts = { identity: data.identity, agentsMd: data.agentsMd };
        promptSyncStatus = 'preset';
      }
    }
    const models = rows(await sdk.models.listAvailable(), 'models').filter((model) => modelRef(model)).map((model) => {
      const thinkingLevels = modelThinkingLevels(model);
      const thinkingLevelLabels = modelThinkingLevelLabels(model);
      const thinkingLevelOrder = modelThinkingLevelOrder(model);
      const defaultThinkingLevel = validThinkingLevel(model.defaultThinkingLevel);
      return {
        ...modelRef(model),
        name: typeof model.name === 'string' ? model.name : model.id,
        ...(typeof model.reasoning === 'boolean' ? { reasoning: model.reasoning } : {}),
        ...(thinkingLevels.length ? { thinkingLevels } : {}),
        ...(thinkingLevelLabels ? { thinkingLevelLabels } : {}),
        ...(thinkingLevelOrder.length ? { thinkingLevelOrder } : {}),
        ...(defaultThinkingLevel ? { defaultThinkingLevel } : {}),
      };
    });
    const image = await avatar(kind, id);
    return {
      kind, id, ...data, ...image, models, isPreset: data.agentId === null, instanceState: state,
      ...(kind === 'role' ? { templatePrompts, promptSyncStatus } : {}),
    };
  }
  function issue(data) {
    prune();
    const revision = randomUUID();
    revisions.set(revision, { key: target(data.kind, data.id), data: structuredClone(data), expires: now() + ttl });
    const { docs, ...editor } = data;
    return { ...editor, revision, personaSources: Object.fromEntries(Object.keys(FILES).map((field) => [field, docs[field]?.source || 'template'])) };
  }
  async function get(kind, id) {
    try { return issue(await snapshot(kind, id)); } catch (error) { throw hostError(error); }
  }
  function conflict() { fail('CONFLICT', '此字段或成员绑定已在别处改变，请重新打开编辑器后再保存。', 409); }
  function checkPersonaWrite(doc) {
    if (doc.exists ? !doc.version : doc.source !== 'template') fail('VERSION_UNAVAILABLE', '人格文件缺少版本或未确认来自宿主模板。', 409);
  }
  function preflight(base, latest, fields, imageChanged) {
    const changedFields = fields.filter(field => !equal(base[field], latest[field])
      || (FILES[field] && base.agentId !== null && !equal(base.docs[field], latest.docs[field])));
    if (base.agentId !== latest.agentId || base.instanceState !== latest.instanceState) changedFields.push('binding');
    if (imageChanged && !equal([base.avatarUrl, base.avatarSource], [latest.avatarUrl, latest.avatarSource])) changedFields.push('avatar');
    if (changedFields.length) {
      const error = new ProfileError('CONFLICT', '要保存的字段或成员绑定已变更，请重新读取后比较。', 409);
      error.details = { changedFields, currentRevision: issue(latest).revision };
      throw error;
    }
    for (const field of fields) if (FILES[field] && base.agentId !== null) checkPersonaWrite(latest.docs[field]);
  }
  async function mutate(applied, operation, observe) {
    try { return await operation(); }
    catch (error) {
      // A host hook/IPC failure can follow persistence. Re-read narrowly to report
      // confirmed effects, but never turn an error into success or roll back.
      try {
        const confirmed = await observe();
        for (const field of confirmed) if (!applied.includes(field)) applied.push(field);
      } catch { /* Read permission/transport may also be unavailable: effects remain unconfirmed. */ }
      throw error;
    }
  }
  async function ensureInstance(id, applied, initialModel, { explicitSave = false } = {}) {
    if (id === 'explorer') {
      const binding = await resolveRole(id, undefined, { allowStaleExplorerMarker: explicitSave });
      if (binding.agent) {
        if (!binding.mapped) {
          const value = { agentId: binding.agent.id };
          await mutate(applied, () => sdk.storage.global.set(bindingKey(id), value),
            async () => equal(await sdk.storage.global.get(bindingKey(id), null), value) ? ['binding'] : []);
          applied.push('binding');
        }
        return binding.agent;
      }
      if (!explicitSave && binding.state !== 'preset') fail('EXPLORER_UNAVAILABLE', 'Explorer saved instance is missing or retired; save Explorer in Math settings to recreate.', 409);
      const contract = await readExplorerContract();
      const role = checked(await sdk.roles.get({ roleId: id })).role;
      if (role?.appId !== APP_ID || role.roleId !== id
        || typeof role.prompts?.agents !== 'string' || !role.prompts.agents.trim()
        || typeof role.prompts?.identity !== 'string' || !role.prompts.identity.trim()) fail('EXPLORER_CONTRACT_INVALID', 'Explorer role template is not confirmed.', 409);
      const row = await createExplorerInstance(sdk, { initialModel, contract: contract.binding, allowReconcile: explicitSave });
      applied.push('instance', 'binding'); return row;
    }
    let binding = await resolveRole(id);
    if (!binding.agent && ['retired', 'missing'].includes(binding.state)) {
      const candidates = rows(await sdk.agents.list({ lifecycle: 'all' }), 'agents').filter((agent) => recoverable(agent, id));
      if (candidates.length > 1) fail('AMBIGUOUS_INSTANCE', '存在多个可恢复实例，未自动选择。', 409);
      if (candidates.length) binding = { agent: candidates[0], mapped: false };
    }
    if (!binding.agent) {
      const own = rows(await sdk.agents.list({ lifecycle: 'all' }), 'agents');
      const baseId = `hana-math-${id}`;
      const occupied = own.find((agent) => agent?.id === baseId);
      if (occupied && !ownRole(occupied, id)) fail('CONFLICT', '实例 ID 已被其他 Agent 占用，未修改它。', 409);
      const agentId = occupied ? `${baseId}-${randomUUID()}` : baseId;
      const result = await mutate(applied,
        async () => checked(await sdk.agents.createFromRole({ roleId: id, id: agentId, importMemory: false })),
        async () => rows(await sdk.agents.list({ lifecycle: 'all' }), 'agents').some((agent) => agent.id === agentId && recoverable(agent, id)) ? ['instance'] : []);
      applied.push('instance');
      if (result.agent?.id !== agentId) throw new Error('Unexpected created agent ID');
      const verify = rows(await sdk.agents.list({ lifecycle: 'all' }), 'agents').find((agent) => agent?.id === agentId);
      if (!ownRole(verify, id) || !active(verify)) throw new Error('Created agent ownership not verified');
      if ((isPaperRole(id) || id === 'refiner') && typeof sdk.agents.updateConfig === 'function') {
        try {
          await sdk.agents.updateConfig({ agentId, scope: 'own', partial: { tool_call_mode: 'full' } });
        } catch {
          // Best-effort at role creation; session managers re-verify before session start.
        }
      }
      binding = { agent: verify, mapped: false };
    }
    if (!binding.mapped) {
      const value = { agentId: binding.agent.id };
      await mutate(applied, () => sdk.storage.global.set(bindingKey(id), value),
        async () => equal(await sdk.storage.global.get(bindingKey(id), null), value) ? ['binding'] : []);
      applied.push('binding');
    }
    return binding.agent;
  }
  async function save(kind, id, raw, { partial = false } = {}) {
    const key = target(kind, id);
    if (partial) {
      // Fill untouched fields from the opened revision, never from a newer concurrent edit.
      const entry = revisions.get(raw?.revision);
      if (kind !== 'role' || entry?.key !== key) conflict();
      raw = { ...Object.fromEntries(FIELDS.map(field => [field, entry.data[field]])), ...raw };
    }
    const input = validateInput(raw);
    return serial(key, async () => {
      const applied = [];
      try {
        if (!input.model) fail('MODEL_REQUIRED', '请明确选择一个当前可用模型。', 400);
        const entry = revisions.get(input.revision);
        if (!entry || entry.expires <= now() || entry.key !== key) conflict();
        const base = entry.data;
        const nextInput = { ...input, thinkingLevel: input.thinkingLevel === undefined ? base.thinkingLevel : input.thinkingLevel };
        function checkThinkingSupport(models, model, level) {
          if (level === null) return;
          const matched = models.find((row) => equal(modelRef(row), model));
          if (!matched || matched.reasoning === false || !Array.isArray(matched.thinkingLevels) || !matched.thinkingLevels.includes(level)) {
            fail('INVALID_THINKING_LEVEL', '所选思考强度不被当前模型支持。', 400);
          }
        }
        const fields = FIELDS.filter((field) => !equal(nextInput[field], base[field]));
        const imageChanged = Object.hasOwn(nextInput, 'avatarDataUrl') && nextInput.avatarDataUrl !== base.avatarUrl;
        let latest = await snapshot(kind, id);
        preflight(base, latest, base.agentId === null ? FIELDS : fields, imageChanged);
        if (fields.includes('model') && nextInput.model !== null && !latest.models.some((model) => equal(modelRef(model), nextInput.model))) fail('INVALID_MODEL', '所选模型不在当前 Hana 可用目录中。', 400);
        if (fields.includes('thinkingLevel') || fields.includes('model')) checkThinkingSupport(latest.models, nextInput.model, nextInput.thinkingLevel);
        if (kind === 'role' && (latest.agentId === null || latest.instanceState === 'recovered')) {
          const agent = await ensureInstance(id, applied, nextInput.model, { explicitSave: true });
          latest = { ...latest, ...await agentSnapshot(kind, id, agent), instanceState: 'active' };
        }
        // New role instances must persist the selected model explicitly, even if the host
        // supplied the same value while creating the instance.
        const dirty = (base.agentId === null ? FIELDS : fields).filter((field) => !equal(nextInput[field], latest[field]));
        if (kind === 'role' && base.agentId === null && !dirty.includes('model')) dirty.push('model');
        for (const field of dirty) {
          if (FILES[field]) checkPersonaWrite(latest.docs[field]);
        }
        const scope = kind === 'assistant' ? { scope: 'all' } : {};
        const agentInput = { agentId: latest.agentId, ...scope };
        if (dirty.includes('name')) {
          const current = await snapshot(kind, id);
          if (current.agentId !== latest.agentId || current.name !== latest.name) conflict();
          await mutate(applied, async () => checked(await sdk.agents.update({ ...agentInput, name: nextInput.name })), async () => {
            const { config } = checked(await sdk.agents.config(agentInput));
            return config?.agent?.name === nextInput.name ? ['name'] : [];
          });
          applied.push('name');
        }
        const configFields = dirty.filter((field) => ['latinName', 'model', 'thinkingLevel'].includes(field));
        if (configFields.length) {
          const current = await snapshot(kind, id);
          if (current.agentId !== latest.agentId || configFields.some((field) => !equal(current[field], latest[field]))) conflict();
          if (configFields.includes('model') && nextInput.model !== null && !current.models.some((model) => equal(modelRef(model), nextInput.model))) fail('INVALID_MODEL', '所选模型已不在 Hana 可用目录中。', 400);
          if (configFields.includes('model') || configFields.includes('thinkingLevel')) checkThinkingSupport(current.models, nextInput.model, nextInput.thinkingLevel);
          const partial = {};
          if (configFields.includes('latinName')) partial.agent = { latinName: nextInput.latinName || null, latinNameSource: nextInput.latinName ? 'user' : null };
          // Host saveConfig/deepMerge removes keys on null (bundle ZMe / Wo).
          if (configFields.includes('model') || configFields.includes('thinkingLevel')) {
            partial.models = {};
            if (configFields.includes('model')) partial.models.chat = nextInput.model;
            if (configFields.includes('thinkingLevel')) partial.models.chat_thinking_level = nextInput.thinkingLevel;
          }
          await mutate(applied, async () => checked(await sdk.agents.updateConfig({ ...agentInput, partial })), async () => {
            const { config } = checked(await sdk.agents.config(agentInput));
            const values = { latinName: config?.agent?.latinName || '', model: modelRef(config?.models?.chat), thinkingLevel: validThinkingLevel(config?.models?.chat_thinking_level) };
            return configFields.filter((field) => equal(values[field], nextInput[field]));
          });
          applied.push(...configFields);
        }
        for (const field of Object.keys(FILES).filter((field) => dirty.includes(field))) {
          const current = await snapshot(kind, id);
          if (current.agentId !== latest.agentId || !equal(current.docs[field], latest.docs[field])) conflict();
          const doc = latest.docs[field];
          const ref = { kind: 'agent', name: latest.agentId, path: FILES[field] };
          if (!doc.exists && !equal(await persona(latest.agentId, field), doc)) conflict();
          // ResourceIO has no create-if-absent. Template materialization uses the
          // nearest absence/content check plus write/readback, not an atomic CAS.
          const result = await mutate(applied, async () => {
            const written = doc.exists
              ? await sdk.resources.writeExpectedVersion(ref, nextInput[field], doc.version)
              : await sdk.resources.write(ref, nextInput[field]);
            if (written?.conflict) return written;
            return checked(written);
          }, async () => {
            const observed = await persona(latest.agentId, field);
            return observed.exists && observed.source === 'agent' && observed.text === nextInput[field] ? [field] : [];
          });
          if (result?.conflict) conflict();
          applied.push(field);
          if (!versionOf(result.version)) throw new Error('Missing resource write version');
        }
        if (imageChanged) {
          const current = await avatar(kind, id);
          if (!equal(current, { avatarUrl: latest.avatarUrl, avatarSource: latest.avatarSource })) conflict();
          await mutate(applied, () => sdk.storage.global.set(avatarKey(kind, id), nextInput.avatarDataUrl),
            async () => (await avatar(kind, id)).avatarUrl === nextInput.avatarDataUrl ? ['avatar'] : []);
          applied.push('avatar');
        }
        const saved = await snapshot(kind, id);
        if (dirty.some((field) => !equal(saved[field], nextInput[field])) || (imageChanged && saved.avatarUrl !== nextInput.avatarDataUrl)) fail('SAVE_NOT_CONFIRMED', '宿主保存后的值与草稿不一致，请重新读取。', 502);
        if (kind === 'role') {
          syncedPromptSignatures.delete(id);
          if (base.agentId === null || dirty.includes('identity') || dirty.includes('agentsMd')) {
            try {
              const tpl = saved.templatePrompts || await template(id);
              const prior = await sdk.storage.global.get(promptSyncKey(id), null);
              const nextBaseline = {
                schemaVersion: 1,
                agentId: saved.agentId,
                identitySha256: sha256Trim(saved.identity) === sha256Trim(tpl.identity) ? sha256Trim(tpl.identity)
                  : (dirty.includes('identity') ? null : (record(prior) && prior.agentId === saved.agentId ? prior.identitySha256 ?? null : null)),
                agentsMdSha256: sha256Trim(saved.agentsMd) === sha256Trim(tpl.agentsMd) ? sha256Trim(tpl.agentsMd)
                  : (dirty.includes('agentsMd') ? null : (record(prior) && prior.agentId === saved.agentId ? prior.agentsMdSha256 ?? null : null)),
              };
              if (!equal(prior, nextBaseline)) await sdk.storage.global.set(promptSyncKey(id), nextBaseline);
            } catch { /* Best-effort baseline tracking; never turn a confirmed save into partial failure. */ }
          }
        }
        revisions.delete(input.revision);
        return issue(saved);
      } catch (error) {
        const failure = hostError(error);
        if (applied.length) {
          revisions.delete(input.revision);
          throw new ProfileError('PARTIAL_SAVE', `部分字段已保存；${failure.message}`, failure.status === 403 ? 403 : failure.status === 409 ? 409 : 502, applied);
        }
        throw failure;
      }
    });
  }
  async function ensureRefinerProfile() {
    return serial('role:refiner', async () => {
      try {
        const before = await resolveRole('refiner');
        if (before.agent) {
          return await getRoleModel('refiner');
        }
        if (before.state !== 'preset') {
          return await getRoleModel('refiner');
        }
        const main = await getRoleModel('main');
        const created = await ensureInstance('refiner', [], main.model);
        if (typeof sdk.agents.updateConfig === 'function') {
          const partial = {
            tool_call_mode: 'full',
            models: {
              chat: main.model,
              ...(main.thinkingLevel ? { chat_thinking_level: main.thinkingLevel } : {}),
            },
          };
          checked(await sdk.agents.updateConfig({ agentId: created.id, scope: 'own', partial }));
        }
        return await getRoleModel('refiner');
      } catch (error) { throw hostError(error); }
    });
  }
  async function getExplorerSelection() {
    return serial('role:explorer', async () => {
      try {
        const contract = await readExplorerContract();
        let before = await resolveRole('explorer');
        if (!before.agent) {
          if (before.state !== 'preset') fail('EXPLORER_UNAVAILABLE', 'Explorer binding is unavailable; no repair.', 409);
          const main = await getRoleModel('main');
          await ensureInstance('explorer', [], main.model);
          before = await resolveRole('explorer');
        }
        const selected = await getRoleModel('explorer'), row = before.agent;
        if (!ownRole(row, 'explorer')) fail('EXPLORER_UNAVAILABLE', 'Explorer ownership is not confirmed.', 409);
        await readExplorerMemoryProfile(sdk, row.id);
        const docs = await agentSnapshot('role', 'explorer', row);
        if (selected.agentId !== row.id || !equal(docs.model, selected.model)) conflict();
        const catalog = rows(await sdk.models.listAvailable(), 'models').filter((m) => modelRef(m));
        if (!catalog.some(m => equal(modelRef(m), selected.model))) fail('MODEL_NOT_AVAILABLE', 'Explorer saved model is unavailable.', 409);
        return { schemaVersion: 1, state: 'available', role: 'explorer', agentId: selected.agentId, model: selected.model,
          ...(typeof selected.thinkingLevel === 'string' && selected.thinkingLevel.trim() ? { thinkingLevel: selected.thinkingLevel.trim() } : {}),
          contract: { ...contract.binding, ...explorerPersonaBinding(docs.identity, docs.agentsMd) },
          selectionEvidence: 'saved-role-config-and-persona-readback', actualChildModel: 'unknown', nativeLaunchSupport: 'unverified' };
      } catch (error) { throw hostError(error); }
    });
  }
  async function syncRolePrompts({ roles = ALL_ROLE_IDS, force = false } = {}) {
    if (typeof sdk.roles?.get !== 'function' || typeof sdk.resources?.stat !== 'function'
      || typeof sdk.resources?.read !== 'function' || typeof sdk.resources?.writeExpectedVersion !== 'function'
      || typeof sdk.resources?.write !== 'function') {
      return { results: {}, skipped: true };
    }
    const list = (Array.isArray(roles) ? roles : ALL_ROLE_IDS).filter((id) => ALL_ROLE_IDS.includes(id));
    const results = {};
    for (const id of list) {
      results[id] = await serial(target('role', id), async () => {
        try {
          const binding = await resolveRole(id);
          if (!binding.agent) return { status: 'skipped', reason: binding.state };
          const agentId = binding.agent.id;
          const tpl = await template(id);
          const targetIdentitySha = sha256Trim(tpl.identity);
          const targetAgentsSha = sha256Trim(tpl.agentsMd);
          const sig = `${agentId}:${targetIdentitySha}:${targetAgentsSha}`;
          if (!force && syncedPromptSignatures.get(id) === sig) return { status: 'cached', agentId };
          const baseline = await sdk.storage.global.get(promptSyncKey(id), null);
          const nextBaseline = {
            schemaVersion: 1,
            agentId,
            identitySha256: record(baseline) && baseline.agentId === agentId ? baseline.identitySha256 ?? null : null,
            agentsMdSha256: record(baseline) && baseline.agentId === agentId ? baseline.agentsMdSha256 ?? null : null,
          };
          const updated = [], customized = [], upToDate = [], conflicted = [];
          for (const field of Object.keys(FILES)) {
            const doc = await persona(agentId, field);
            const targetText = tpl[field];
            const targetSha = field === 'identity' ? targetIdentitySha : targetAgentsSha;
            if (sha256Trim(doc.text) === targetSha) {
              upToDate.push(field);
              nextBaseline[`${field}Sha256`] = targetSha;
              continue;
            }
            if (!isBuiltinUnmodified(id, agentId, field, doc, baseline)) {
              customized.push(field);
              nextBaseline[`${field}Sha256`] = null;
              continue;
            }
            if (doc.exists && !doc.version) {
              conflicted.push(field);
              continue;
            }
            const ref = { kind: 'agent', name: agentId, path: FILES[field] };
            const written = doc.exists
              ? await sdk.resources.writeExpectedVersion(ref, targetText, doc.version)
              : await sdk.resources.write(ref, targetText);
            if (!written || written.conflict || written.error || written.ok === false) {
              conflicted.push(field);
              continue;
            }
            updated.push(field);
            nextBaseline[`${field}Sha256`] = targetSha;
          }
          const shouldPersistBaseline = baseline !== null
            || nextBaseline.identitySha256 !== null
            || nextBaseline.agentsMdSha256 !== null;
          if (shouldPersistBaseline && !equal(baseline, nextBaseline)) await sdk.storage.global.set(promptSyncKey(id), nextBaseline);
          if (!conflicted.length) syncedPromptSignatures.set(id, sig);
          const status = updated.length ? 'updated' : customized.length ? 'customized' : conflicted.length ? 'conflict' : 'up-to-date';
          return { status, agentId, updated, customized, upToDate, conflicted };
        } catch (error) {
          return { status: 'error', code: hostError(error).code };
        }
      });
    }
    return { results, skipped: false };
  }
  return { get, save, avatar, roleBindings, getRoleModel, ensureRefinerProfile, getRoleToolStatus, setRoleToolMode, getExplorerSelection, syncRolePrompts };
}

const services = new WeakMap();
export function profileService(sdk) {
  if (!services.has(sdk)) services.set(sdk, createProfileService(sdk));
  return services.get(sdk);
}
export async function editorResponse(context, action) {
  try { return context.json({ ok: true, editor: await action() }); }
  catch (error) {
    const failure = hostError(error);
    return context.json({ ok: false, error: { code: failure.code, message: failure.message, ...(failure.applied ? { applied: failure.applied } : {}) } }, failure.status);
  }
}
export function registerEditors(app, service) {
  app.get('/editor/role/:id', (context) => editorResponse(context, () => service.get('role', context.req.param('id'))));
  app.post('/editor/role/:id', (context) => editorResponse(context, async () => {
    const contentLength = Number(context.req.header?.('content-length'));
    if (Number.isFinite(contentLength) && contentLength > 2 * 1024 * 1024) fail('INVALID_INPUT', '保存请求过大。', 413);
    let input;
    try {
      const text = await context.req.text();
      if (Buffer.byteLength(text, 'utf8') > 2 * 1024 * 1024) fail('INVALID_INPUT', '保存请求过大。', 413);
      input = JSON.parse(text);
    } catch (error) {
      if (error instanceof ProfileError) throw error;
      fail('INVALID_INPUT', '保存请求必须是 JSON。', 400);
    }
    return service.save('role', context.req.param('id'), input);
  }));
}
