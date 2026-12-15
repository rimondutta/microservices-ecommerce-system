/**
 * Google Sheets Integration — Auto-save customer order details
 *
 * SETUP (one-time):
 * ─────────────────
 * 1. Go to https://console.cloud.google.com → Create project (or use existing)
 * 2. Enable "Google Sheets API" in APIs & Services → Library
 * 3. Go to APIs & Services → Credentials → Create Service Account
 * 4. On the Service Account, go to Keys tab → Add Key → JSON → Download
 * 5. Open your Google Sheet → Share it with the service account email
 *    (looks like: something@project.iam.gserviceaccount.com) → Editor
 * 6. Add these two env vars to your .env.local / Vercel Environment Variables:
 *
 *    GOOGLE_SERVICE_ACCOUNT_JSON={"type":"service_account","project_id":"...","private_key":"...","client_email":"..."}
 *    GOOGLE_SHEETS_SPREADSHEET_ID=1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgVE2upms
 *    (The Spreadsheet ID is the long string in the Sheet URL between /d/ and /edit)
 *
 * SHEET COLUMNS (auto-created header on first run):
 * A: Order ID  B: Date  C: Customer Name  D: Email  E: Phone
 * F: Address   G: City  H: Payment Method I: Items  J: Shipping Cost
 * K: Total (BDT)  L: Status
 */

import crypto from 'node:crypto';

export interface OrderSheetPayload {
  orderId: string;
  customerName: string;
  customerEmail?: string;
  phone?: string;
  addressLine1?: string;
  city?: string;
  paymentMethod?: string;
  items: Array<{ title: string; quantity: number; price: number }>;
  shippingCost?: number;
  totalAmount: number;
  fulfillmentStatus?: string;
}

const SHEET_NAME = 'Sheet1'; // The tab name inside the spreadsheet (rename in Google Sheets if desired)
const SHEETS_SCOPE = 'https://www.googleapis.com/auth/spreadsheets';
const DEFAULT_TOKEN_URI = 'https://oauth2.googleapis.com/token';
const SHEETS_API_BASE = 'https://sheets.googleapis.com/v4/spreadsheets';
const REQUEST_TIMEOUT_MS = 10_000;

const HEADER_ROW = [
  'Order ID',
  'Date',
  'Customer Name',
  'Email',
  'Phone',
  'Address',
  'City',
  'Payment Method',
  'Items',
  'Shipping Cost (BDT)',
  'Total (BDT)',
  'Status',
];

interface ServiceAccountCredentials {
  client_email?: string;
  private_key?: string;
  private_key_id?: string;
  token_uri?: string;
}

let cachedToken: { token: string; expiresAt: number; cacheKey: string } | null = null;

function encodeBase64Url(obj: object): string {
  return Buffer.from(JSON.stringify(obj)).toString('base64url');
}

async function getAccessToken(): Promise<string> {
  const raw = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
  if (!raw) throw new Error('GOOGLE_SERVICE_ACCOUNT_JSON env var is not set');

  const credentials = JSON.parse(raw) as ServiceAccountCredentials;
  if (!credentials.client_email || !credentials.private_key) {
    throw new Error('GOOGLE_SERVICE_ACCOUNT_JSON is missing client_email or private_key');
  }

  const tokenUri = credentials.token_uri || DEFAULT_TOKEN_URI;
  const cacheKey = `${credentials.client_email}|${tokenUri}`;
  if (cachedToken && cachedToken.cacheKey === cacheKey && Date.now() < cachedToken.expiresAt - 60_000) {
    return cachedToken.token;
  }

  const now = Math.floor(Date.now() / 1000);
  const header: Record<string, string> = { alg: 'RS256', typ: 'JWT' };
  if (credentials.private_key_id) {
    header.kid = credentials.private_key_id;
  }

  const claimSet = {
    iss: credentials.client_email,
    scope: SHEETS_SCOPE,
    aud: tokenUri,
    exp: now + 3600,
    iat: now,
  };

  const signingInput = `${encodeBase64Url(header)}.${encodeBase64Url(claimSet)}`;
  const privateKey = credentials.private_key.replace(/\\n/g, '\n');
  const signature = crypto
    .createSign('RSA-SHA256')
    .update(signingInput)
    .sign(privateKey, 'base64url');
  const assertion = `${signingInput}.${signature}`;

  const tokenRes = await fetch(tokenUri, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  if (!tokenRes.ok) {
    const errText = await tokenRes.text().catch(() => '');
    throw new Error(`Google OAuth token error (${tokenRes.status}): ${errText}`);
  }

  const tokenData = (await tokenRes.json()) as {
    access_token?: string;
    expires_in?: number;
  };
  if (!tokenData.access_token) {
    throw new Error('Google OAuth token response missing access_token');
  }

  const expiresInMs = (tokenData.expires_in ?? 3600) * 1000;
  cachedToken = {
    token: tokenData.access_token,
    expiresAt: Date.now() + expiresInMs,
    cacheKey,
  };

  return tokenData.access_token;
}

async function getSheetValues(
  spreadsheetId: string,
  range: string,
  accessToken: string
): Promise<string[][] | undefined> {
  const url = `${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}`;
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Google Sheets read error (${res.status}): ${errText}`);
  }

  const data = (await res.json()) as { values?: string[][] };
  return data.values;
}

async function appendSheetRows(
  spreadsheetId: string,
  range: string,
  values: Array<Array<string | number>>,
  accessToken: string,
  insertDataOption?: 'INSERT_ROWS' | 'OVERWRITE'
): Promise<void> {
  const params = new URLSearchParams({ valueInputOption: 'RAW' });
  if (insertDataOption) {
    params.set('insertDataOption', insertDataOption);
  }

  const url = `${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}:append?${params.toString()}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ values }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Google Sheets append error (${res.status}): ${errText}`);
  }
}

/**
 * Appends a single row to the Orders sheet for every new order.
 * Call this as a fire-and-forget task — it never blocks the checkout response.
 */
export async function appendOrderToSheet(payload: OrderSheetPayload): Promise<void> {
  const spreadsheetId = process.env.GOOGLE_SHEETS_SPREADSHEET_ID;
  if (!spreadsheetId) {
    console.warn('[GoogleSheets] GOOGLE_SHEETS_SPREADSHEET_ID not set — skipping');
    return;
  }

  const accessToken = await getAccessToken();

  // Check if header row exists; if the sheet is empty, prepend it
  const existingValues = await getSheetValues(
    spreadsheetId,
    `${SHEET_NAME}!A1:L1`,
    accessToken
  );

  const existingFirstRow = existingValues?.[0];
  const needsHeader =
    !existingFirstRow ||
    existingFirstRow.length === 0 ||
    existingFirstRow[0] !== 'Order ID';

  if (needsHeader) {
    await appendSheetRows(
      spreadsheetId,
      `${SHEET_NAME}!A1`,
      [HEADER_ROW],
      accessToken
    );
  }

  // Format the items summary: "Toy Car x2, Doll x1"
  const itemsSummary = payload.items
    .map((i) => `${i.title} x${i.quantity}`)
    .join(', ');

  const row = [
    payload.orderId,
    new Date().toLocaleString('en-BD', { timeZone: 'Asia/Dhaka' }),
    payload.customerName,
    payload.customerEmail || '',
    payload.phone || '',
    payload.addressLine1 || '',
    payload.city || '',
    payload.paymentMethod || 'cod',
    itemsSummary,
    payload.shippingCost ?? 0,
    payload.totalAmount,
    payload.fulfillmentStatus || 'unfulfilled',
  ];

  await appendSheetRows(
    spreadsheetId,
    `${SHEET_NAME}!A1`,
    [row],
    accessToken,
    'INSERT_ROWS'
  );

  console.log(`[GoogleSheets] Appended order ${payload.orderId} to sheet`);
}
