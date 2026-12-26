import { CloudflareEnv } from './types';

const DEFAULT_FIREBASE_PROJECT_ID = 'gen-lang-client-0406492520';
const FIRESTORE_DATABASE_ID = 'ai-studio-583dcbf7-a88a-44de-a60e-f23bdcfede6e';

export type FirestoreValue =
  | { stringValue: string }
  | { integerValue: string }
  | { doubleValue: number }
  | { booleanValue: boolean }
  | { timestampValue: string }
  | { nullValue: null }
  | { mapValue: { fields?: Record<string, FirestoreValue> } }
  | { arrayValue: { values?: FirestoreValue[] } };

export interface RawFirestoreDocument {
  name: string;
  fields?: Record<string, FirestoreValue>;
  createTime?: string;
  updateTime?: string;
}

export interface DecodedDocument<T = Record<string, unknown>> {
  id: string;
  name: string;
  updateTime?: string;
  data: T;
}

export interface FieldTransform {
  fieldPath: string;
  setToServerValue: 'REQUEST_TIME';
}

export interface FirestoreWrite {
  update?: {
    name: string;
    fields: Record<string, FirestoreValue>;
  };
  updateMask?: {
    fieldPaths: string[];
  };
  updateTransforms?: FieldTransform[];
  currentDocument?: {
    exists?: boolean;
    updateTime?: string;
  };
}

export function getFirestoreProjectId(env: CloudflareEnv): string {
  return (env.FIREBASE_PROJECT_ID || DEFAULT_FIREBASE_PROJECT_ID).trim();
}

export function getFirestoreBaseUrl(env: CloudflareEnv): string {
  const projectId = getFirestoreProjectId(env);
  return `https://firestore.googleapis.com/v1/projects/${projectId}/databases/${FIRESTORE_DATABASE_ID}/documents`;
}

export function getFirestoreDocumentName(env: CloudflareEnv, relativePath: string): string {
  const projectId = getFirestoreProjectId(env);
  const cleanPath = relativePath.replace(/^\/+/, '');
  return `projects/${projectId}/databases/${FIRESTORE_DATABASE_ID}/documents/${cleanPath}`;
}

export function decodeFirestoreValue(value: FirestoreValue | undefined): unknown {
  if (!value) {
    return undefined;
  }
  if ('stringValue' in value) return value.stringValue;
  if ('integerValue' in value) return Number(value.integerValue);
  if ('doubleValue' in value) return Number(value.doubleValue);
  if ('booleanValue' in value) return value.booleanValue;
  if ('timestampValue' in value) return value.timestampValue;
  if ('nullValue' in value) return null;
  if ('mapValue' in value) {
    const out: Record<string, unknown> = {};
    const fields = value.mapValue.fields || {};
    for (const [k, v] of Object.entries(fields)) {
      out[k] = decodeFirestoreValue(v);
    }
    return out;
  }
  if ('arrayValue' in value) {
    return (value.arrayValue.values || []).map((v) => decodeFirestoreValue(v));
  }
  return undefined;
}

export function encodeFirestoreValue(value: unknown): FirestoreValue {
  if (value === null || value === undefined) {
    return { nullValue: null };
  }
  if (typeof value === 'boolean') {
    return { booleanValue: value };
  }
  if (typeof value === 'number') {
    if (Number.isInteger(value)) {
      return { integerValue: String(value) };
    }
    return { doubleValue: value };
  }
  if (typeof value === 'string') {
    return { stringValue: value };
  }
  if (Array.isArray(value)) {
    return { arrayValue: { values: value.map((item) => encodeFirestoreValue(item)) } };
  }
  if (typeof value === 'object') {
    const fields: Record<string, FirestoreValue> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) {
        fields[k] = encodeFirestoreValue(v);
      }
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(value) };
}

export function encodeFields(record: Record<string, unknown>): Record<string, FirestoreValue> {
  const fields: Record<string, FirestoreValue> = {};
  for (const [key, value] of Object.entries(record)) {
    if (value !== undefined) {
      fields[key] = encodeFirestoreValue(value);
    }
  }
  return fields;
}

export function decodeDocument<T = Record<string, unknown>>(
  raw: RawFirestoreDocument
): DecodedDocument<T> {
  const parts = raw.name.split('/');
  const id = parts[parts.length - 1] || '';
  const data: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw.fields || {})) {
    data[k] = decodeFirestoreValue(v);
  }
  return {
    id,
    name: raw.name,
    updateTime: raw.updateTime,
    data: data as T,
  };
}

function authHeaders(idToken: string, includeJsonContentType = true): Record<string, string> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${idToken}`,
    Accept: 'application/json',
  };
  if (includeJsonContentType) {
    headers['Content-Type'] = 'application/json';
  }
  return headers;
}

async function parseErrorDetail(response: Response): Promise<{ code: string; message: string }> {
  try {
    const json = (await response.json()) as { error?: { message?: string; status?: string; code?: number } };
    return {
      code: json.error?.status || `HTTP_${response.status}`,
      message: json.error?.message || json.error?.status || `HTTP ${response.status}`,
    };
  } catch {
    return {
      code: `HTTP_${response.status}`,
      message: `HTTP ${response.status}`,
    };
  }
}

export class FirestoreRestError extends Error {
  status: number;
  code: string;
  collection: string;
  constructor(message: string, status: number, code: string, collection: string) {
    super(message);
    this.status = status;
    this.code = code;
    this.collection = collection;
  }
}

export async function getDocument<T = Record<string, unknown>>(
  idToken: string,
  relativePath: string,
  env: CloudflareEnv
): Promise<DecodedDocument<T> | null> {
  const baseUrl = getFirestoreBaseUrl(env);
  const cleanPath = relativePath.replace(/^\/+/, '');
  const response = await fetch(`${baseUrl}/${cleanPath}`, {
    method: 'GET',
    headers: authHeaders(idToken, false),
    signal: AbortSignal.timeout(12000),
  });

  if (response.status === 404) {
    return null;
  }
  if (!response.ok) {
    const detail = await parseErrorDetail(response);
    throw new FirestoreRestError(detail.message, response.status, detail.code, cleanPath);
  }

  const raw = (await response.json()) as RawFirestoreDocument;
  return decodeDocument<T>(raw);
}

export async function listAllDocuments<T = Record<string, unknown>>(
  idToken: string,
  collectionPath: string,
  env: CloudflareEnv,
  maxDocs = 1000
): Promise<DecodedDocument<T>[]> {
  const baseUrl = getFirestoreBaseUrl(env);
  const cleanPath = collectionPath.replace(/^\/+/, '');
  const parts = cleanPath.split('/').filter(Boolean);
  const collectionId = parts.pop() || cleanPath;
  const queryUrl = parts.length > 0 ? `${baseUrl}/${parts.join('/')}:runQuery` : `${baseUrl}:runQuery`;

  const response = await fetch(queryUrl, {
    method: 'POST',
    headers: authHeaders(idToken, true),
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId, allDescendants: false }],
        limit: maxDocs,
      },
    }),
    signal: AbortSignal.timeout(15000),
  });

  if (response.status === 404) {
    return [];
  }
  if (!response.ok) {
    const detail = await parseErrorDetail(response);
    throw new FirestoreRestError(detail.message, response.status, detail.code, cleanPath);
  }

  const rows = (await response.json()) as Array<{ document?: RawFirestoreDocument }>;
  const docs: DecodedDocument<T>[] = [];
  for (const row of rows) {
    if (row.document && row.document.name) {
      docs.push(decodeDocument<T>(row.document));
    }
  }
  return docs;
}

export async function runCollectionGroupQuery<T = Record<string, unknown>>(
  idToken: string,
  collectionId: string,
  env: CloudflareEnv,
  limit = 1000
): Promise<DecodedDocument<T>[]> {
  const baseUrl = getFirestoreBaseUrl(env);
  const response = await fetch(`${baseUrl}:runQuery`, {
    method: 'POST',
    headers: authHeaders(idToken),
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId, allDescendants: true }],
        limit,
      },
    }),
    signal: AbortSignal.timeout(15000),
  });

  if (!response.ok) {
    const detail = await parseErrorDetail(response);
    throw new FirestoreRestError(
      detail.message,
      response.status,
      detail.code,
      `${collectionId} (collectionGroup)`
    );
  }

  const rows = (await response.json()) as Array<{ document?: RawFirestoreDocument }>;
  const docs: DecodedDocument<T>[] = [];
  for (const row of rows) {
    if (row.document && row.document.name) {
      docs.push(decodeDocument<T>(row.document));
    }
  }
  return docs;
}

export async function commitWrites(
  idToken: string,
  writes: FirestoreWrite[],
  env: CloudflareEnv,
  collectionLabel = 'batch:commit'
): Promise<void> {
  const baseUrl = getFirestoreBaseUrl(env);
  const response = await fetch(`${baseUrl}:commit`, {
    method: 'POST',
    headers: authHeaders(idToken),
    body: JSON.stringify({ writes }),
    signal: AbortSignal.timeout(15000),
  });

  if (!response.ok) {
    const detail = await parseErrorDetail(response);
    throw new FirestoreRestError(detail.message, response.status, detail.code, collectionLabel);
  }
}
