import { cookieAttrs, readCookie } from './session';

// A short-lived cookie that ties a Google sign-in to the browser it began in. Each attempt has its
// own, so two tabs don’t get in each other’s way.

const MAX_AGE_S = 15 * 60;

/** `__Host-` means only this exact site, over https, can have set it. */
const cookieName = (request: Request, state: string) => `${new URL(request.url).protocol === 'https:' ? '__Host-' : ''}lig_signin_${state}`;

export const browserCookie = (request: Request, state: string) => `${cookieName(request, state)}=1${cookieAttrs(request)}; Max-Age=${MAX_AGE_S}`;

export const clearBrowserCookie = (request: Request, state: string) => `${cookieName(request, state)}=${cookieAttrs(request)}; Max-Age=0`;

/** `state` comes from the address bar, so anything that isn’t one of our tokens is turned away. */
export const sameBrowser = (request: Request, state: string) => /^[\w-]{20,100}$/.test(state) && readCookie(request, cookieName(request, state)) === '1';
