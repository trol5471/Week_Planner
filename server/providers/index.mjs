export async function rankCandidates(context) {
  const provider = process.env.AI_PROVIDER || 'anthropic';
  const apiKey = provider === 'openai' ? process.env.OPENAI_API_KEY : process.env.ANTHROPIC_API_KEY;
  const model = provider === 'openai' ? process.env.OPENAI_MODEL : process.env.ANTHROPIC_MODEL;
  if (!apiKey) throw new Error(`Set ${provider === 'openai' ? 'OPENAI_API_KEY' : 'ANTHROPIC_API_KEY'} on the server to enable AI ranking.`);
  if (!model) throw new Error(`Set ${provider === 'openai' ? 'OPENAI_MODEL' : 'ANTHROPIC_MODEL'} to a model currently available to your account.`);
  if (provider === 'openai') {
    const module = await import('./openai.mjs');
    return module.rankCandidates(context, apiKey, model);
  }
  if (provider === 'anthropic') {
    const module = await import('./anthropic.mjs');
    return module.rankCandidates(context, apiKey, model);
  }
  throw new Error(`Unsupported AI_PROVIDER "${provider}".`);
}
