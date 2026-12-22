import {db, logAudit} from './db.ts';
import {decryptSecret} from './crypto.ts';

export interface WhatsappConfigRow {
  id: number;
  phone_number_id: string;
  encrypted_access_token: string;
  recipient_phone: string;
  approved_template_name: string;
  approved_template_lang: string;
  webhook_verify_token: string;
  last_inbound_at: string | null;
  enabled: number;
  updated_at: string;
}

export function getWhatsappStatus() {
  const row = db.prepare('SELECT * FROM whatsapp_config WHERE id = 1').get() as WhatsappConfigRow;
  const now = Date.now();
  const lastInboundMs = row.last_inbound_at ? new Date(row.last_inbound_at).getTime() : 0;
  const windowOpen = lastInboundMs > 0 && now - lastInboundMs < 24 * 60 * 60 * 1000;
  const windowRemainingHours = windowOpen ? Math.max(0, Math.round(((24 * 3600 * 1000 - (now - lastInboundMs)) / 3600000) * 10) / 10) : 0;

  return {
    phoneNumberId: row.phone_number_id,
    hasToken: Boolean(row.encrypted_access_token),
    recipientPhone: row.recipient_phone,
    approvedTemplateName: row.approved_template_name,
    approvedTemplateLang: row.approved_template_lang,
    webhookVerifyToken: row.webhook_verify_token || '',
    lastInboundAt: row.last_inbound_at,
    windowOpen,
    windowRemainingHours,
    enabled: Boolean(row.enabled),
    updatedAt: row.updated_at,
  };
}

export async function sendWhatsappMessageTo(
  recipientPhone: string,
  text: string,
  useTemplateIfClosed = true
): Promise<{ok: boolean; mode: 'session' | 'template'; detail: string}> {
  const row = db.prepare('SELECT * FROM whatsapp_config WHERE id = 1').get() as WhatsappConfigRow;
  if (!row.enabled) throw new Error('WhatsApp integration is disabled.');
  const token = decryptSecret(row.encrypted_access_token);
  const cleanRecipient = recipientPhone.replace(/[^\d]/g, '');
  if (!token || !row.phone_number_id || !cleanRecipient) {
    throw new Error('WhatsApp Phone Number ID, recipient phone, and access token are required.');
  }

  const status = getWhatsappStatus();
  const endpoint = `https://graph.facebook.com/v21.0/${encodeURIComponent(row.phone_number_id)}/messages`;

  let body: Record<string, unknown>;
  let mode: 'session' | 'template' = 'session';

  if (status.windowOpen) {
    body = {
      messaging_product: 'whatsapp',
      to: cleanRecipient,
      type: 'text',
      text: {body: text.slice(0, 1024)},
    };
  } else {
    if (!useTemplateIfClosed) {
      throw new Error('Outside the 24-hour customer service window. Meta requires an approved Message Template.');
    }
    mode = 'template';
    body = {
      messaging_product: 'whatsapp',
      to: cleanRecipient,
      type: 'template',
      template: {
        name: row.approved_template_name || 'izanagi_alert',
        language: {code: row.approved_template_lang || 'en_US'},
        components: [
          {
            type: 'body',
            parameters: [{type: 'text', text: text.slice(0, 200)}],
          },
        ],
      },
    };
  }

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    logAudit('system', 'whatsapp.send_failed', 'medium', 'error', {mode, status: res.status});
    throw new Error(`WhatsApp Cloud API HTTP ${res.status}: ${errText}`);
  }

  logAudit('system', 'whatsapp.send', 'low', 'success', {mode});
  return {
    ok: true,
    mode,
    detail: mode === 'session' ? 'Sent as free-form session message inside 24h window.' : `Sent using approved template "${row.approved_template_name}".`,
  };
}

export async function sendWhatsappNotification(text: string, useTemplateIfClosed = true): Promise<{ok: boolean; mode: 'session' | 'template'; detail: string}> {
  const row = db.prepare('SELECT recipient_phone FROM whatsapp_config WHERE id = 1').get() as {recipient_phone: string};
  return sendWhatsappMessageTo(row.recipient_phone, text, useTemplateIfClosed);
}
