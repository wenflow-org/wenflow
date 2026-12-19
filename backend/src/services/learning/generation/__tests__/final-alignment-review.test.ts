import { validateFinalAlignmentReviewOutput } from '../final-alignment-review';

describe('final-alignment reviewer output validator', () => {
  it('accepts the four verdicts and normalizes evidence/caveats', () => {
    for (const verdict of ['aligned', 'legitimate_deviation', 'drift', 'insufficient_evidence']) {
      const v = validateFinalAlignmentReviewOutput({ verdict, confidence: 'high', summary: '结论', evidence: ['证据1'], caveats: [] });
      expect(v.valid).toBe(true);
    }
    const v = validateFinalAlignmentReviewOutput({ verdict: 'drift', confidence: 'medium', summary: '结论', evidence: ['证据1', ' 证据2 '], caveats: ['限制'], adjustedStopping: '修订 stopping' });
    if (!v.valid) throw new Error('should be valid');
    expect(v.value.evidence).toEqual(['证据1', '证据2']);
    expect(v.value.adjustedStopping).toBe('修订 stopping');
  });

  it('rejects unknown verdict, bad confidence and missing evidence', () => {
    expect(validateFinalAlignmentReviewOutput({ verdict: 'passed', confidence: 'high', summary: 'x', evidence: ['e'] }).valid).toBe(false);
    expect(validateFinalAlignmentReviewOutput({ verdict: 'aligned', confidence: 'certain', summary: 'x', evidence: ['e'] }).valid).toBe(false);
    expect(validateFinalAlignmentReviewOutput({ verdict: 'aligned', confidence: 'high', summary: 'x', evidence: [] }).valid).toBe(false);
  });
});
