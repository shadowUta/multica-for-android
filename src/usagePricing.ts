import { usageRates } from './usageRates.ts';

type TokenCounts = { input: number; output: number; cacheRead: number; cacheWrite: number };

function modelKeys(model: string, provider: string) {
  const raw = model.trim();
  const vendorless = raw.replace(/^(?:[a-z][\w-]*[/:])+/i, '');
  const normalizeClaude = (name: string) => name.startsWith('claude-') ? name.replace(/\./g, '-') : name;
  const standard = normalizeClaude(vendorless).replace(/\[[^\]]+\]$/, '');
  const bedrock = /^(?:(?:us|eu|apac|global)\.)?anthropic\.(claude-.+)$/.exec(vendorless);
  const candidates = [raw, vendorless, normalizeClaude(vendorless), standard];
  if (bedrock) candidates.push(normalizeClaude(bedrock[1].replace(/-v\d+:\d+(?:\[[^\]]+\])?$/, '')));
  const names = [...candidates, ...candidates.map(key => key.replace(/-(?:20\d{2}-\d{2}-\d{2}|20\d{6}|latest)$/, ''))];
  for (const name of [...names]) {
    const gemini = /^gemini[- ](\d+(?:\.\d+)?)[- ](pro|flash(?:-lite)?|argon|carbon|hydrogen|neon)(?:-(?:minimal|low|medium|high|xhigh)| \((?:minimal|low|medium|high|extra)\))?$/i.exec(name);
    if (gemini) names.push(('gemini-' + gemini[1] + '-' + gemini[2]).toLowerCase());
  }
  const p = provider.trim().toLowerCase();
  const prefix = (name: string) => name.startsWith(p + '/') ? name : p + '/' + name;
  if (!p) return names;
  if (p === 'cursor') {
    const bare = raw.toLowerCase().replace(/\[[^\]]*\]$/, '');
    const base = bare.replace(/(?:-(?:fast|thinking|none|minimal|low|medium|high|xhigh|extra-high|max))+$/, '').replace(/^cursor[-/]/, '');
    if (/(?:^|-)fast(?:-|$)/.test(bare) || /\[[^\]]*\bfast\s*=\s*true\b/.test(raw)) return [prefix(raw), prefix(base+'-fast')];
    return [...names.map(prefix),prefix(base),base,...names];
  }
  if (p === 'antigravity') {
    const label = /^(?:claude[- ])(opus|sonnet|haiku|fable)[- ](\d+(?:[.-]\d+)?)(?:-(?:low|medium|high|minimal|thinking)| \((?:low|medium|high|minimal|thinking)\))?$/i.exec(vendorless);
    if (label) names.push(normalizeClaude('claude-'+label[1].toLowerCase()+'-'+label[2]));
    if (/^gpt-oss(?:-120b(?:-(?:low|medium|high))?| 120b(?: \((?:low|medium|high)\))?)$/i.test(vendorless)) names.push('gpt-oss-120b');
  }
  return [...names.map(prefix),...names];
}

const kinds = ['input','output','cacheRead','cacheWrite'] as const;
export function usageCost(model: string, provider: string, ticks: number, uncosted: TokenCounts, total: TokenCounts = uncosted) {
  const rate = modelKeys(model, provider).find(name => Object.hasOwn(usageRates, name));
  const authoritative = ticks / 10_000_000_000;
  const split = {input:0,output:0,cacheRead:0,cacheWrite:0};
  if (!rate) return { usd: authoritative, split:{...split,input:authoritative}, unpriced: Object.values(uncosted).some(n => n > 0) };
  const rates=usageRates[rate];
  const shape=kinds.map((key,index)=>(total[key]-uncosted[key])*rates[index]);
  const weight=shape.reduce((sum,n)=>sum+n,0);
  for (const [index,key] of kinds.entries()) {
    split[key]=uncosted[key]*rates[index]/1_000_000;
    if(weight>0) split[key]+=authoritative*shape[index]/weight;
  }
  if(!weight) split.input+=authoritative;
  return {usd:kinds.reduce((sum,key)=>sum+split[key],0), split, unpriced:false};
}
