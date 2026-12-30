/** The public website on raivanglobal.com (repo ai-borne/raivanglobal-website). */
export const WEBSITE = {
  ORIGINS: ['https://raivanglobal.com', 'https://www.raivanglobal.com'],
} as const;

/** Its consultation form. The recipient is ENQUIRY_TO in .env.docker, never here. */
export const ENQUIRY = {
  MAX_BODY_BYTES: 10_000,
  EMAIL_TIMEOUT_MS: 8_000,
  NAME_MAX: 120,
  CONTACT_MIN: 5,
  CONTACT_MAX: 160,
  SUBJECT_PREFIX: 'Consultation request:',
  KIND: { BUSINESS: 'A business', PRIVATE: 'Personal or family' },
  EMAIL_FOOTER: 'Sent from the RAIVAN Global website.',
  ERROR: {
    ORIGIN: 'origin',
    BODY: 'body',
    FIELDS: 'fields',
    RATE: 'rate',
    UNCONFIGURED: 'unconfigured',
    DELIVERY: 'delivery',
  },
} as const;
