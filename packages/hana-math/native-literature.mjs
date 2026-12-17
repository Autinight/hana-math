// Fixed Host-native selections, not App-dispatched authority or provider readiness.
export const NATIVE_WEB_TOOLS = Object.freeze(['web_search', 'web_fetch']);
export const isNativeResearchTool = (name) => NATIVE_WEB_TOOLS.includes(name);
export const requestsNativeLiterature = (names) => names.some(isNativeResearchTool);
