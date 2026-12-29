import { computeSignature, verifySignature } from './webhook-signature';

describe('verifySignature', () => {
  const secret = 'unit-test-secret-0123456789';
  const rawBody = Buffer.from('{"id":"a"}');
  const now = 1_800_000_000;
  const timestamp = String(now);
  const valid = `sha256=${computeSignature(secret, timestamp, rawBody)}`;

  const check = (overrides: Partial<Parameters<typeof verifySignature>[0]>) =>
    verifySignature({
      secret,
      rawBody,
      signatureHeader: valid,
      timestampHeader: timestamp,
      nowSeconds: now,
      ...overrides,
    });

  it('accepts a correct signature', () => {
    expect(check({})).toBe(true);
  });

  it('accepts timestamps up to 300 seconds off either way', () => {
    expect(check({ nowSeconds: now + 300 })).toBe(true);
    expect(check({ nowSeconds: now - 300 })).toBe(true);
    expect(check({ nowSeconds: now + 301 })).toBe(false);
    expect(check({ nowSeconds: now - 301 })).toBe(false);
  });

  it('rejects a changed body, a wrong secret and malformed headers', () => {
    expect(check({ rawBody: Buffer.from('{"id":"b"}') })).toBe(false);
    expect(check({ secret: 'another-secret-0123456789' })).toBe(false);
    expect(check({ signatureHeader: valid.replace('sha256=', '') })).toBe(
      false,
    );
    expect(check({ signatureHeader: 'sha256=abc' })).toBe(false);
    expect(check({ signatureHeader: undefined })).toBe(false);
    expect(check({ timestampHeader: undefined })).toBe(false);
    expect(check({ timestampHeader: '17e8' })).toBe(false);
  });

  it('signs the exact bytes, not a re-serialised body', () => {
    const spaced = Buffer.from('{ "id": "a" }');
    expect(check({ rawBody: spaced })).toBe(false);
  });
});
