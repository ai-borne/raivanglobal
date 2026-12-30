/** Consultation enquiries from raivanglobal.com: checked, emailed, never stored or logged. */

import 'server-only';

import { ENQUIRY } from '@/config/website';
import { sendLeadEmail } from '@/lib/admin/email';
import { env } from '@/lib/env';
import { logger } from '@/lib/logger';

export interface Enquiry {
  name: string;
  contact: string;
  kind: string;
}

type EnquiryError = (typeof ENQUIRY.ERROR)[keyof typeof ENQUIRY.ERROR];

const SINGLE_EMAIL = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;

/** One line of plain text: control characters could forge extra lines in the email. */
function clean(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  return value
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .trim()
    .slice(0, max);
}

/** Only bots fill the field that people cannot see. */
export function isBot(form: Record<string, unknown>): boolean {
  return clean(form.website, 1) !== '';
}

export function parseEnquiry(form: Record<string, unknown>): Enquiry | null {
  const name = clean(form.name, ENQUIRY.NAME_MAX);
  const contact = clean(form.contact, ENQUIRY.CONTACT_MAX);
  if (!name || contact.length < ENQUIRY.CONTACT_MIN) return null;
  const kind = form.kind === 'business' ? ENQUIRY.KIND.BUSINESS : ENQUIRY.KIND.PRIVATE;
  return { name, contact, kind };
}

/** Returns what went wrong, or null once Resend has accepted the email. */
export async function sendEnquiry({ name, contact, kind }: Enquiry): Promise<EnquiryError | null> {
  const to = env.ENQUIRY_TO.split(',')
    .map((address) => address.trim())
    .filter(Boolean);
  if (to.length === 0) {
    logger.error('ENQUIRY_TO is not set: website enquiries are being lost', 'enquiry');
    return ENQUIRY.ERROR.UNCONFIGURED;
  }
  const { success } = await sendLeadEmail({
    to,
    subject: `${ENQUIRY.SUBJECT_PREFIX} ${name}`,
    body: `Name: ${name}\nContact: ${contact}\nFor: ${kind}\n\n${ENQUIRY.EMAIL_FOOTER}`,
    replyTo: SINGLE_EMAIL.test(contact) ? contact : undefined,
    timeoutMs: ENQUIRY.EMAIL_TIMEOUT_MS,
  });
  return success ? null : ENQUIRY.ERROR.DELIVERY;
}
