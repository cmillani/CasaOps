import type { Contact } from "../../domain";

export interface ContactChannelLinks {
  readonly whatsappHref: string | null;
  readonly telHref: string | null;
  readonly mailtoHref: string | null;
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: intentional check rejecting ASCII control characters in contact URLs
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const SCHEME_PREFIX_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const PHONE_SEPARATORS_RE = /[\s().-]+/g;
const SANITIZED_PHONE_RE = /^\+?\d+$/;
const UNSAFE_EMAIL_CHARS_RE = /[\s:?#/\\<>,;"'%]/;

function sanitizePhone(rawPhone: string): {
  readonly telHref: string | null;
  readonly whatsappHref: string | null;
} {
  const trimmed = rawPhone.trim();
  if (trimmed === "" || CONTROL_CHAR_RE.test(trimmed) || SCHEME_PREFIX_RE.test(trimmed)) {
    return { telHref: null, whatsappHref: null };
  }

  const stripped = trimmed.replace(PHONE_SEPARATORS_RE, "");
  if (!SANITIZED_PHONE_RE.test(stripped)) {
    return { telHref: null, whatsappHref: null };
  }

  const digits = stripped.startsWith("+") ? stripped.slice(1) : stripped;
  const telHref = digits.length >= 3 ? `tel:${stripped}` : null;
  const whatsappHref = digits.length >= 7 ? `https://wa.me/${digits}` : null;
  return { telHref, whatsappHref };
}

function sanitizeEmail(rawEmail: string): string | null {
  const trimmed = rawEmail.trim();
  if (
    trimmed === "" ||
    CONTROL_CHAR_RE.test(trimmed) ||
    UNSAFE_EMAIL_CHARS_RE.test(trimmed) ||
    SCHEME_PREFIX_RE.test(trimmed)
  ) {
    return null;
  }

  const parts = trimmed.split("@");
  if (parts.length !== 2) {
    return null;
  }
  const [localPart, domainPart] = parts;
  if (
    localPart === undefined ||
    domainPart === undefined ||
    localPart.length === 0 ||
    domainPart.length === 0 ||
    domainPart.startsWith(".") ||
    domainPart.endsWith(".")
  ) {
    return null;
  }

  return `mailto:${encodeURI(trimmed)}`;
}

export function buildContactChannels(
  contact: Pick<Contact, "phone" | "email">,
): ContactChannelLinks {
  const { telHref, whatsappHref } = sanitizePhone(contact.phone);
  const mailtoHref = sanitizeEmail(contact.email);
  return {
    whatsappHref,
    telHref,
    mailtoHref,
  };
}

export function hasReachableContactChannel(contact: Pick<Contact, "phone" | "email">): boolean {
  const channels = buildContactChannels(contact);
  return (
    channels.whatsappHref !== null || channels.telHref !== null || channels.mailtoHref !== null
  );
}
