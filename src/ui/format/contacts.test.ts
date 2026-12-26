import { describe, expect, it } from "vitest";
import { buildContactChannels, hasReachableContactChannel } from "./contacts";

describe("contact channel sanitization", () => {
  it("builds safe tel, WhatsApp, and mailto links for valid synthetic contact info", () => {
    const channels = buildContactChannels({
      phone: "+1 (555) 010-2345",
      email: "  vendor@example.com  ",
    });

    expect(channels).toEqual({
      whatsappHref: "https://wa.me/15550102345",
      telHref: "tel:+15550102345",
      mailtoHref: "mailto:vendor@example.com",
    });
    expect(hasReachableContactChannel({ phone: "+1 (555) 010-2345", email: "" })).toBe(true);
  });

  it("supports dots and dashes in phone numbers and enforces minimum digit thresholds", () => {
    // 3 digits -> valid tel, too short for WhatsApp (< 7)
    expect(buildContactChannels({ phone: "555", email: "" })).toEqual({
      whatsappHref: null,
      telHref: "tel:555",
      mailtoHref: null,
    });
    expect(hasReachableContactChannel({ phone: "555", email: "" })).toBe(true);

    // 6 digits -> valid tel, still < 7 for WhatsApp
    expect(buildContactChannels({ phone: "555.019", email: "" })).toEqual({
      whatsappHref: null,
      telHref: "tel:555019",
      mailtoHref: null,
    });

    // 7 digits -> valid tel and WhatsApp
    expect(buildContactChannels({ phone: "555.0199", email: "" })).toEqual({
      whatsappHref: "https://wa.me/5550199",
      telHref: "tel:5550199",
      mailtoHref: null,
    });

    // < 3 digits -> rejected for both
    expect(buildContactChannels({ phone: "+12", email: "" })).toEqual({
      whatsappHref: null,
      telHref: null,
      mailtoHref: null,
    });
    expect(hasReachableContactChannel({ phone: "+12", email: "" })).toBe(false);
  });

  it("rejects unsafe protocols, control characters, misplaced pluses, and malformed emails", () => {
    expect(
      buildContactChannels({
        phone: "javascript:alert(1234567)",
        email: "javascript:alert(1)@example.com",
      }),
    ).toEqual({
      whatsappHref: null,
      telHref: null,
      mailtoHref: null,
    });

    expect(
      buildContactChannels({
        phone: "data:text/html,12345678",
        email: "data:foo@example.com",
      }),
    ).toEqual({
      whatsappHref: null,
      telHref: null,
      mailtoHref: null,
    });

    expect(
      buildContactChannels({
        phone: "555+0199",
        email: "missing-at-symbol.example.com",
      }),
    ).toEqual({
      whatsappHref: null,
      telHref: null,
      mailtoHref: null,
    });

    expect(
      buildContactChannels({
        phone: "5550199\n123",
        email: "vendor name@example.com",
      }),
    ).toEqual({
      whatsappHref: null,
      telHref: null,
      mailtoHref: null,
    });

    expect(
      buildContactChannels({
        phone: "",
        email: "vendor@example.com\r\nbcc:evil@example.com",
      }),
    ).toEqual({
      whatsappHref: null,
      telHref: null,
      mailtoHref: null,
    });

    expect(
      buildContactChannels({
        phone: "",
        email: "vendor@example.com?subject=injected",
      }),
    ).toEqual({
      whatsappHref: null,
      telHref: null,
      mailtoHref: null,
    });

    // RFC 6068 multi-recipient injection, quotes, and pre-encoded header/query sequences
    for (const unsafeEmail of [
      "vendor@example.com,evil@example.com",
      "vendor@example.com;evil@example.com",
      '"vendor"@example.com',
      "vendor'a@example.com",
      "vendor@example.com%3Fsubject=hi",
      "vendor@example.com%0Abcc:evil@example.com",
    ]) {
      expect(buildContactChannels({ phone: "", email: unsafeEmail }).mailtoHref).toBeNull();
    }

    // Valid plus-tagged and non-ASCII emails encode safely
    expect(buildContactChannels({ phone: "", email: "vendor+quotes@example.com" }).mailtoHref).toBe(
      "mailto:vendor+quotes@example.com",
    );
    expect(buildContactChannels({ phone: "", email: "josé@example.com" }).mailtoHref).toBe(
      "mailto:jos%C3%A9@example.com",
    );

    expect(hasReachableContactChannel({ phone: "", email: "@example.com" })).toBe(false);
    expect(hasReachableContactChannel({ phone: "", email: "vendor@" })).toBe(false);
    expect(hasReachableContactChannel({ phone: "", email: "a@b@c.com" })).toBe(false);
    expect(hasReachableContactChannel({ phone: "", email: "vendor@example.com" })).toBe(true);
  });
});
