import { payloadForN8n } from './event-processor';

describe('payloadForN8n', () => {
  const payload = { name: 'Ada', _simulate: 'fail_until_replay' };

  it('strips payload._simulate when DEMO_MODE is false', () => {
    expect(payloadForN8n(payload, false)).toEqual({ name: 'Ada' });
    // The stored payload is not modified.
    expect(payload).toHaveProperty('_simulate');
  });

  it('keeps payload._simulate when DEMO_MODE is true', () => {
    expect(payloadForN8n(payload, true)).toBe(payload);
  });

  it('leaves non-object payloads alone', () => {
    expect(payloadForN8n([1, 2], false)).toEqual([1, 2]);
    expect(payloadForN8n('text', false)).toBe('text');
  });
});
