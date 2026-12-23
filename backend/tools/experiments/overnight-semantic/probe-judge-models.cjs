require('E:/wenflow/backend/node_modules/ts-node/register/transpile-only');
const { callPrompt } = require('E:/wenflow/backend/src/composers/prompt-composer');
(async()=>{
  const models = process.argv.slice(2).length ? process.argv.slice(2) : ['agnes-3.0-flash','muse-ember-1.1','agnes-2.5-flash','deepseek-v4.1-flash'];
  for (const model of models) {
    const t0 = Date.now();
    try {
      const r = await callPrompt({
        agentId: 'skill:overnight-semantic-judge-probe',
        defaultSystemPrompt: '你是 JSON 输出测试器。只输出一个 JSON 对象，不要解释。',
        requireActivePrompt: false,
        caller: { skillId: 'overnight-semantic-judge-probe' },
        buildUserPayload: (p) => p,
        normalizeOutput: (parsed) => parsed,
      }, { question: '请输出 {"ok":true,"judge":"probe"}' }, { generationOverride: { model, temperature: 0, maxTokens: 1200 }, stream: false });
      console.log('MODEL', model, 'ms', Date.now()-t0, 'success', r.success, 'model', r.debug && r.debug.model, 'err', r.error && r.error.message, 'out', JSON.stringify(r.output).slice(0,200), 'tokens', JSON.stringify(r.debug && r.debug.tokenUsage));
    } catch (e) { console.log('MODEL', model, 'threw', e && e.message || e); }
  }
  process.exit(0);
})().catch(e=>{console.error(e && e.stack || e); process.exit(1);});
