export type Platform = 'ios' | 'android' | 'desktop';

export function detectPlatform(userAgent: string, maxTouchPoints: number): Platform {
  if (/iPhone|iPad|iPod/.test(userAgent)) return 'ios';
  // iPadOS reports a Mac user agent, but Macs have no touch screen.
  if (/Macintosh/.test(userAgent) && maxTouchPoints > 1) return 'ios';
  if (/Android/.test(userAgent)) return 'android';
  return 'desktop';
}

// On iOS a mailto link keeps the body intact in Mail. Gmail on Android has lost
// mailto line breaks in some releases, and on desktop it may open no client at
// all, so those start from a copy of the body.
export const prefersMailto = (platform: Platform): boolean => platform === 'ios';

export const currentPlatform = (): Platform =>
  detectPlatform(navigator.userAgent, navigator.maxTouchPoints);
