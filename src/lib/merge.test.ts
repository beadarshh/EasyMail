import { describe, expect, it } from "vitest";
import { assembleHtml, csvToRecipients, fillTemplate, htmlToText, parseCsv, usedTags } from "./merge";
import { signatureFor, SIGNATURE_STYLES, DEFAULT_FIELDS } from "./signature";

describe("parseCsv", () => {
  it("handles quotes, escaped quotes, embedded commas/newlines, CRLF and BOM", () => {
    const rows = parseCsv('﻿email,note\r\n"a@x.com","Hi, ""you""\nthere"\r\nb@x.com,plain\r\n');
    expect(rows).toEqual([
      ["email", "note"],
      ["a@x.com", 'Hi, "you"\nthere'],
      ["b@x.com", "plain"],
    ]);
  });

  it("detects semicolon-separated files", () => {
    expect(parseCsv("email;name\na@x.com;Ada")).toEqual([
      ["email", "name"],
      ["a@x.com", "Ada"],
    ]);
  });

  it("drops blank lines", () => {
    expect(parseCsv("a\n\n1\n\n")).toEqual([["a"], ["1"]]);
  });
});

describe("csvToRecipients", () => {
  const csv = "Name,E-mail Address,Company\nAda,ada@x.com,AE\nBad,not-an-email,X\nAda again,ADA@x.com,AE\nGrace,grace@y.org,\n";

  it("finds the email column, skips invalid rows and duplicates", () => {
    const list = csvToRecipients(csv);
    expect(list.emailColumn).toBe("E-mail Address");
    expect(list.recipients.map((r) => r.email)).toEqual(["ada@x.com", "grace@y.org"]);
    expect(list.invalid).toEqual([{ row: 3, value: "not-an-email" }]);
    expect(list.duplicates).toBe(1);
    expect(list.recipients[0].vars).toMatchObject({ Name: "Ada", Company: "AE" });
  });

  it("honours a chosen email column", () => {
    expect(csvToRecipients("a,b\nx,b@y.com", "b").recipients[0].email).toBe("b@y.com");
  });
});

describe("fillTemplate", () => {
  const vars = { "First Name": "Ada", company: "<AE>", empty: "" };

  it("matches tags however the column is spelled", () => {
    expect(fillTemplate("Hi {{first_name}} / {{ First Name }}", vars, { html: false })).toBe("Hi Ada / Ada");
  });

  it("uses fallbacks for missing or empty values", () => {
    expect(fillTemplate("{{empty|friend}} {{nope | there}} [{{nope}}]", vars, { html: false })).toBe("friend there []");
  });

  it("escapes values in HTML", () => {
    expect(fillTemplate("<b>{{company}}</b>", vars, { html: true })).toBe("<b>&lt;AE&gt;</b>");
    expect(fillTemplate("{{company}}", vars, { html: false })).toBe("<AE>");
  });

  it("lists used tags", () => {
    expect(usedTags("{{a}} {{ B c | x }}", "{{a}}")).toEqual(["a", "b_c"]);
  });
});

describe("assembling an email", () => {
  it("puts the signature above the quoted text", () => {
    const html = assembleHtml("<p>Body</p>", "<p>Sig</p>", "<blockquote>Old</blockquote>");
    expect(html.indexOf("Sig")).toBeLessThan(html.indexOf("Old"));
    expect(html).toContain('class="easymail-signature"');
  });

  it("adds nothing for an empty signature", () => {
    expect(assembleHtml("<p>Body</p>", "")).toBe("<p>Body</p>");
  });

  it("makes readable plain text", () => {
    expect(htmlToText("<p>Hi&nbsp;there</p><p>a<br/>b</p>")).toBe("Hi there\na\nb");
  });
});

describe("signatures", () => {
  const cfg = {
    items: [
      { id: "s1", name: "Main", html: "main" },
      { id: "s2", name: "Alt", html: "alt" },
    ],
    defaultId: "s1",
    byIdentity: { idA: "s2", idB: "none" },
  };

  it("picks the From address's signature, then the default", () => {
    expect(signatureFor(cfg, "idA")?.id).toBe("s2");
    expect(signatureFor(cfg, "idB")).toBeNull();
    expect(signatureFor(cfg, "other")?.id).toBe("s1");
  });

  it("builds every style with the tags left in for sending", () => {
    for (const s of SIGNATURE_STYLES) expect(s.build(DEFAULT_FIELDS)).toContain("{{sender_name}}");
  });
});
