// Documented-contract reservation, not a measured provider guarantee. No grant or
// enabled flags are created by reading this configuration.
export const documentedTestPlan={
 textModel:'claude-sonnet-5',imageModel:'nano-banana-pro',
 textCallMaxMicrousd:1000000,imageCallMaxMicrousd:90000,
 maxTextBytes:120000,maxImages:8,maxOutputTokens:8192,
 basis:{maxContextTokens:1000000,inputUsdPerMillion:.85,outputUsdPerMillion:4.275,image1kUsd:.09},
 sourceUrls:['https://kie.ai/claude-sonnet-5','https://docs.kie.ai/market/claude/claude-sonnet-5','https://kie.ai/nano-banana-pro'],
 videoAllowed:false,topUpAllowed:false,
};
export function documentedTextExposure(maxTokens=8192){if(!Number.isInteger(maxTokens)||maxTokens<1||maxTokens>8192)throw new Error('Unsupported output bound');return Math.ceil((.85+maxTokens*4.275/1000000)*1000000)}
