// The model providers Hermes can run on, for the page to choose from: Hermes Agent's own list (its `hermes model`, by
// its ids), less those that want a cloud account's credentials (Bedrock, Vertex). hermes/setup.sh asks Hermes itself
// which variable each one's key goes in, so an id typed in hermes/.env need not be here. `key`: an API key, one the
// server may do without, or none (the provider signs in with an account). `address`: the server's, to give.
export type ModelProvider = { id: string; name: string; key: 'required' | 'optional' | 'none'; address?: true; where?: string };
export const ANTHROPIC = 'anthropic';
export const CUSTOM_PROVIDER = 'custom';
const withKey = (id: string, name: string, where?: string): ModelProvider => ({ id, name, key: 'required', ...(where && { where }) });
const signedIn = (id: string, name: string): ModelProvider => ({ id, name, key: 'none' });

export const MODEL_PROVIDERS: readonly ModelProvider[] = [
  withKey(ANTHROPIC, 'Anthropic (Claude)', 'https://console.anthropic.com/settings/keys'),
  withKey('openai-api', 'OpenAI', 'https://platform.openai.com/api-keys'),
  signedIn('openai-codex', 'OpenAI Codex (ChatGPT)'),
  withKey('openrouter', 'OpenRouter', 'https://openrouter.ai/settings/keys'),
  { id: CUSTOM_PROVIDER, name: 'Ollama, vLLM, llama.cpp…', key: 'optional', address: true },
  { id: 'lmstudio', name: 'LM Studio', key: 'optional', address: true },
  withKey('actual', 'Actual Computer'),
  withKey('alibaba', 'Alibaba (Qwen Cloud)'),
  withKey('alibaba-cn', 'Alibaba (DashScope, China)'),
  withKey('alibaba-coding-plan', 'Alibaba (Coding Plan)'),
  withKey('alibaba-coding-plan-cn', 'Alibaba (Coding Plan, China)'),
  withKey('alibaba-token-plan', 'Alibaba (Token Plan)'),
  withKey('alibaba-token-plan-cn', 'Alibaba (Token Plan, China)'),
  withKey('arcee', 'Arcee AI'),
  { id: 'azure-foundry', name: 'Azure Foundry', key: 'required', address: true },
  withKey('commandcode', 'CommandCode'),
  withKey('deepinfra', 'DeepInfra'),
  withKey('deepseek', 'DeepSeek'),
  withKey('fireworks', 'Fireworks AI'),
  withKey('gmi', 'GMI Cloud'),
  withKey('huggingface', 'Hugging Face'),
  withKey('kilocode', 'Kilo Code'),
  withKey('kimi-coding', 'Kimi (Moonshot)'),
  withKey('kimi-coding-cn', 'Kimi (Moonshot, China)'),
  withKey('meta-ai', 'Meta'),
  withKey('minimax', 'MiniMax'),
  withKey('minimax-cn', 'MiniMax (China)'),
  signedIn('minimax-oauth', 'MiniMax (Coding Plan)'),
  withKey('nebius-token-factory', 'Nebius'),
  signedIn('nous', 'Nous Portal'),
  withKey('novita', 'NovitaAI'),
  withKey('nvidia', 'NVIDIA NIM'),
  withKey('ollama-cloud', 'Ollama Cloud'),
  withKey('opencode-go', 'OpenCode Go'),
  withKey('opencode-zen', 'OpenCode Zen'),
  withKey('router', 'Ramp Router'),
  withKey('stepfun', 'StepFun'),
  withKey('tencent-tokenhub', 'Tencent TokenHub'),
  withKey('tencent-tokenplan', 'Tencent TokenPlan'),
  withKey('upstage', 'Upstage Solar'),
  withKey('ai-gateway', 'Vercel AI Gateway'),
  withKey('xai', 'xAI (Grok)'),
  signedIn('xai-oauth', 'xAI (SuperGrok, Premium+)'),
  withKey('xiaomi', 'Xiaomi MiMo'),
  withKey('zai', 'Z.AI (GLM)'),
];
export const modelProvider = (id: string): ModelProvider | undefined => MODEL_PROVIDERS.find((provider) => provider.id === id);
