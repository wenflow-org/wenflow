import { PAYLOAD_STABILITY } from '../../services/ai-teaching/payload-stability';
import { evaluatePayloadPrefix, type PayloadPrefixSample } from '../check-payload-prefix-stability';

function validSamples(): PayloadPrefixSample[] {
  return Object.entries(PAYLOAD_STABILITY).map(([skillId, spec]) => {
    const keys = [...spec.stable, '__unstableTailForTest'];
    const payload = Object.fromEntries(keys.map((key) => [key, { marker: key }]));
    return { skillId, payloads: [JSON.stringify(payload)] };
  });
}

describe('evaluatePayloadPrefix strict 门禁', () => {
  it('每个声明 skill 都有合规真实样本时，strict 通过', () => {
    const result = evaluatePayloadPrefix(validSamples(), true);
    expect(result.exitCode).toBe(0);
    expect(result.violations).toBe(0);
    expect(result.missing).toBe(0);
    expect(result.withData).toBe(Object.keys(PAYLOAD_STABILITY).length);
  });

  it('干净空库无样本时，strict 必须失败（不能再以 SKIP 假绿），报告模式仍返回 0', () => {
    const empty = Object.keys(PAYLOAD_STABILITY).map((skillId) => ({ skillId, payloads: [] }));
    const strict = evaluatePayloadPrefix(empty, true);
    expect(strict.exitCode).toBe(1);
    expect(strict.missing).toBe(Object.keys(PAYLOAD_STABILITY).length);
    expect(strict.withData).toBe(0);
    expect(strict.lines.every((line) => line.includes('FAIL(missing)'))).toBe(true);

    const report = evaluatePayloadPrefix(empty, false);
    expect(report.exitCode).toBe(0);
    expect(report.missing).toBe(strict.missing);
  });

  it('samples 数组真正漏掉一个已声明 skill 时，strict 仍按声明表计缺遥测并失败', () => {
    const samples = validSamples().filter((_, index) => index !== 0);
    const result = evaluatePayloadPrefix(samples, true);
    expect(result.exitCode).toBe(1);
    expect(result.missing).toBe(1);
    expect(result.withData).toBe(samples.length);
  });

  it('某 skill 只有不可解析载荷时计为缺遥测并失败', () => {
    const samples = validSamples();
    samples[0] = { ...samples[0], payloads: ['not-json', '[]'] };
    const result = evaluatePayloadPrefix(samples, true);
    expect(result.exitCode).toBe(1);
    expect(result.missing).toBe(1);
    expect(result.withData).toBe(samples.length - 1);
  });

  it('最新样本稳定段键序违规时 strict 失败，历史样本不覆盖最新失败', () => {
    const samples = validSamples();
    const index = samples.findIndex((sample) => sample.skillId === 'teaching-turn');
    expect(index).toBeGreaterThanOrEqual(0);
    samples[index] = {
      skillId: 'teaching-turn',
      payloads: [
        JSON.stringify({ controls: {}, scenario: {}, learner: {} }),
        ...samples[index].payloads
      ]
    };
    const result = evaluatePayloadPrefix(samples, true);
    expect(result.exitCode).toBe(1);
    expect(result.violations).toBe(1);
    expect(result.missing).toBe(0);
    expect(result.lines.some((line) => line.includes('FAIL teaching-turn'))).toBe(true);
  });
});
