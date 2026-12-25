import { CloudflareEnv, VerifiedFirebaseUser } from './types';

const DEFAULT_FIREBASE_PROJECT_ID = 'gen-lang-client-0406492520';
const GOOGLE_JWKS_URL =
  'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';

interface JwkKey {
  kid: string;
  kty: string;
  alg?: string;
  n: string;
  e: string;
}

interface CachedJwks {
  keys: JwkKey[];
  expiresAt: number;
}

let cachedJwks: CachedJwks | null = null;

function base64UrlToBytes(input: string): Uint8Array {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/');
  const paddingLength = (4 - (padded.length % 4)) % 4;
  const binary = atob(padded + '='.repeat(paddingLength));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function decodeBase64UrlJson<T>(segment: string): T {
  const text = new TextDecoder().decode(base64UrlToBytes(segment));
  return JSON.parse(text) as T;
}

async function getGoogleJwks(): Promise<JwkKey[]> {
  if (cachedJwks && Date.now() < cachedJwks.expiresAt) {
    return cachedJwks.keys;
  }

  const response = await fetch(GOOGLE_JWKS_URL, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(10000),
  });

  if (!response.ok) {
    throw new Error('Impossible de récupérer les clés publiques Firebase.');
  }

  const body = (await response.json()) as { keys?: JwkKey[] };
  if (!Array.isArray(body.keys) || body.keys.length === 0) {
    throw new Error('Clés publiques Firebase invalides.');
  }

  const cacheControl = response.headers.get('cache-control') || '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
  const maxAgeSeconds = maxAgeMatch ? Math.min(Number(maxAgeMatch[1]), 3600) : 300;

  cachedJwks = {
    keys: body.keys,
    expiresAt: Date.now() + maxAgeSeconds * 1000,
  };
  return body.keys;
}

export async function verifyFirebaseRequestUser(
  request: Request,
  env: CloudflareEnv
): Promise<{ user: VerifiedFirebaseUser | null; error?: string }> {
  const authHeader = request.headers.get('authorization') || '';
  if (!authHeader.startsWith('Bearer ')) {
    return { user: null, error: 'Authentification requise.' };
  }

  const idToken = authHeader.slice('Bearer '.length).trim();
  if (!idToken) {
    return { user: null, error: 'Jeton de session manquant.' };
  }

  const parts = idToken.split('.');
  if (parts.length !== 3) {
    return { user: null, error: 'Session expirée ou invalide.' };
  }

  const [headerB64, payloadB64, signatureB64] = parts;
  const projectId = (env.FIREBASE_PROJECT_ID || DEFAULT_FIREBASE_PROJECT_ID).trim();

  try {
    const header = decodeBase64UrlJson<{ alg?: string; kid?: string }>(headerB64);
    if (header.alg !== 'RS256' || !header.kid) {
      return { user: null, error: 'Session expirée ou invalide.' };
    }

    const payload = decodeBase64UrlJson<{
      iss?: string;
      aud?: string;
      sub?: string;
      exp?: number;
      iat?: number;
      auth_time?: number;
      email?: string;
      email_verified?: boolean;
      name?: string;
      phone_number?: string;
    }>(payloadB64);

    const nowSeconds = Math.floor(Date.now() / 1000);
    if (
      payload.iss !== `https://securetoken.google.com/${projectId}` ||
      payload.aud !== projectId ||
      typeof payload.sub !== 'string' ||
      payload.sub.length < 1 ||
      payload.sub.length > 128 ||
      typeof payload.exp !== 'number' ||
      payload.exp <= nowSeconds ||
      typeof payload.iat !== 'number' ||
      payload.iat > nowSeconds + 60
    ) {
      return { user: null, error: 'Session expirée ou invalide.' };
    }

    const keys = await getGoogleJwks();
    const jwk = keys.find((candidate) => candidate.kid === header.kid);
    if (!jwk) {
      // Clear cache once in case Google rotated keys
      cachedJwks = null;
      return { user: null, error: 'Session expirée ou invalide.' };
    }

    const cryptoKey = await crypto.subtle.importKey(
      'jwk',
      {
        kty: jwk.kty,
        n: jwk.n,
        e: jwk.e,
        alg: 'RS256',
        ext: true,
      },
      {
        name: 'RSASSA-PKCS1-v1_5',
        hash: 'SHA-256',
      },
      false,
      ['verify']
    );

    const signedData = new TextEncoder().encode(`${headerB64}.${payloadB64}`);
    const signatureBytes = base64UrlToBytes(signatureB64);

    const valid = await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5',
      cryptoKey,
      signatureBytes.buffer.slice(
        signatureBytes.byteOffset,
        signatureBytes.byteOffset + signatureBytes.byteLength
      ) as ArrayBuffer,
      signedData
    );

    if (!valid) {
      return { user: null, error: 'Session expirée ou invalide.' };
    }

    return {
      user: {
        uid: payload.sub,
        email: typeof payload.email === 'string' ? payload.email : undefined,
        name: typeof payload.name === 'string' ? payload.name : undefined,
        emailVerified: payload.email_verified === true,
        phoneNumber: typeof payload.phone_number === 'string' ? payload.phone_number : undefined,
      },
    };
  } catch {
    return { user: null, error: 'Session expirée ou invalide.' };
  }
}
