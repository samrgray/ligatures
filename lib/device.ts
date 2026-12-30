// What to call a signed-in device in Settings, from its browser’s User-Agent. Only this short name
// is kept: no IP address or location.

export const APP_DEVICE = 'iPhone app';

const find = (ua: string, names: [RegExp, string][]) => names.find(([re]) => re.test(ua))?.[1];

export function deviceName(userAgent: string | null): string {
  const ua = userAgent ?? '';
  // Order matters: most browsers also claim to be Chrome and Safari.
  const browser = find(ua, [
    [/\bEdg(e|A|iOS)?\//, 'Edge'],
    [/\bOPR\//, 'Opera'],
    [/\b(Firefox|FxiOS)\//, 'Firefox'],
    [/\b(Chrome|CriOS)\//, 'Chrome'],
    [/\bSafari\//, 'Safari'],
  ]);
  const system = find(ua, [
    [/iPhone/, 'iPhone'],
    [/iPad/, 'iPad'],
    [/Android/, 'Android'],
    [/Macintosh/, 'Mac'],
    [/Windows/, 'Windows'],
    [/CrOS/, 'Chromebook'],
    [/Linux/, 'Linux'],
  ]);
  if (browser && system) return `${browser} on ${system}`;
  return browser ?? system ?? 'Unknown device';
}
