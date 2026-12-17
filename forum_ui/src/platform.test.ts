import { describe, expect, it } from 'vitest';
import { detectPlatform, prefersMailto } from './platform';

const IPHONE_SAFARI = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const IPHONE_CHROME = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/130.0.0.0 Mobile/15E148 Safari/604.1';
const IPAD = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36';
const MAC_CHROME = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';

describe('platform detection', () => {
  it.each([
    ['Safari on iPhone', IPHONE_SAFARI, 5, 'ios'],
    ['Chrome on iPhone', IPHONE_CHROME, 5, 'ios'],
    ['iPad with a desktop user agent', IPAD, 5, 'ios'],
    ['Android', ANDROID, 5, 'android'],
    ['a Mac', MAC_CHROME, 0, 'desktop'],
    ['Safari on a Mac', IPAD, 0, 'desktop']
  ])('recognises %s', (_, userAgent, touchPoints, platform) => {
    expect(detectPlatform(userAgent, touchPoints)).toBe(platform);
  });

  it('prefers mailto only on iOS', () => {
    expect(prefersMailto('ios')).toBe(true);
    expect(prefersMailto('android')).toBe(false);
    expect(prefersMailto('desktop')).toBe(false);
  });
});
