import assert from "node:assert/strict";
import test from "node:test";
import { stripHtmlReplyHistory, stripPlainTextReplyHistory } from "./reply-content.ts";

// Markup shapes produced by each client's composer, with shortened content.
const gmailQuote = (inner) =>
  `<br><div class="gmail_quote gmail_quote_container"><div dir="ltr" class="gmail_attr">On Fri, Sep 4, 2026 at 5:44 PM Me &lt;<a href="mailto:me@a.test">me@a.test</a>&gt; wrote:<br></div>${inner}</div>`;
const gmailBlock = (inner) =>
  `<blockquote class="gmail_quote" style="margin:0px 0px 0px 0.8ex;border-left:1px solid rgb(204,204,204);padding-left:1ex">${inner}</blockquote>`;

const hidden = {
  "Gmail reply": `<div dir="ltr">NEW</div>${gmailQuote(gmailBlock('<div dir="ltr">OLD</div>'))}\r\n`,
  "Gmail reply to a forward": `<div dir="ltr">NEW</div>${gmailQuote(gmailBlock('<div class="gmail_quote">---------- Forwarded message ---------<br>OLD</div>'))}`,
  "Gmail reply containing a quotation": `<div dir="ltr">NEW<blockquote style="margin:0 0 0 40px">KEEP</blockquote></div>${gmailQuote(gmailBlock("OLD"))}`,
  "older Gmail reply": `<div dir="ltr">NEW</div><div class="gmail_extra"><br><div class="gmail_quote">On Fri, Me <span dir="ltr">&lt;me@a.test&gt;</span> wrote:<br>${gmailBlock("OLD")}</div><br></div>`,
  "Apple Mail reply": `<html><head><meta http-equiv="content-type" content="text/html; charset=utf-8"></head><body style="overflow-wrap: break-word;">NEW<br id="lineBreakAtBeginningOfMessage"><div><br><blockquote type="cite"><div>On Sep 4, 2026, at 5:44 PM, Me &lt;me@a.test&gt; wrote:</div><br class="Apple-interchange-newline"><div><div>OLD</div></div></blockquote></div><br></body></html>`,
  "iPhone reply": `<html><body dir="auto">NEW<br id="lineBreakAtBeginningOfSignature"><div dir="ltr">Sent from my iPhone</div><div dir="ltr"><br><blockquote type="cite">On Sep 4, 2026, at 5:44 PM, Me &lt;me@a.test&gt; wrote:<br><br></blockquote></div><blockquote type="cite"><div dir="ltr">\ufeffOLD</div></blockquote></body></html>`,
  "Proton reply": `<div style="font-family: Arial, sans-serif;">NEW</div><div class="protonmail_signature_block"><div>Sent with <a href="https://proton.me/">Proton Mail</a>.</div></div><div class="protonmail_quote">\n On Friday, September 4th, 2026 at 5:44 PM, Me &lt;me@a.test&gt; wrote:<br>\n <blockquote class="protonmail_quote" type="cite"><p>OLD</p></blockquote><br>\n </div>`,
  "Thunderbird reply": `<p>NEW</p><div class="moz-cite-prefix">On 9/4/26 17:44, Me wrote:<br></div><blockquote type="cite" cite="mid:1@a.test"><p>OLD</p></blockquote>`,
  "unmarked quote after an attribution": `<p>NEW</p><p>On Friday, Me &lt;me@a.test&gt; wrote:</p><blockquote>OLD</blockquote>`,
};

test("history beneath a new reply is hidden", () => {
  for (const [client, html] of Object.entries(hidden)) {
    const shown = stripHtmlReplyHistory(html);
    assert.match(shown, /NEW/, client);
    assert.doesNotMatch(shown, /OLD/, client);
    if (html.includes("KEEP")) assert.match(shown, /KEEP/, client);
  }
});

const kept = {
  "Gmail forward with a note": `<div dir="ltr">FYI</div><br><div class="gmail_quote gmail_quote_container"><div dir="ltr" class="gmail_attr">---------- Forwarded message ---------<br>From: <strong class="gmail_sendername" dir="auto">Shop</strong><br></div>KEEP</div>`,
  "Gmail answers between quotes": `<div dir="ltr">Hi, answers inline</div>${gmailQuote(`${gmailBlock("Q1")}<div>KEEP</div>${gmailBlock("Q2")}`)}`,
  "Gmail answer beneath the quote": `<div dir="ltr">Hi</div>${gmailQuote(`${gmailBlock("Q1")}<div><br></div><div>KEEP</div>`)}`,
  "Gmail screenshot beneath the quote": `<div dir="ltr">Hi</div>${gmailQuote(`${gmailBlock("Q1")}<div><img src="cid:KEEP"></div>`)}`,
  "Apple Mail forward with a note": `<html><body>FYI<br><div><br><blockquote type="cite"><div>Begin forwarded message:</div><br class="Apple-interchange-newline"><div style="margin: 0px;"><span><b>From: </b></span><span>Shop<br></span></div><div>KEEP</div></blockquote></div></body></html>`,
  "German Apple Mail forward": `<html><body>FYI<br><blockquote type="cite"><div>Anfang der weitergeleiteten Nachricht:</div><div><span><b>Von: </b></span>Shop</div><div><span><b>Betreff: </b></span>X</div><div><span><b>Datum: </b></span>Y</div><div>KEEP</div></blockquote></body></html>`,
  "Apple Mail answers between quotes": `<body>Hi<blockquote type="cite">On Friday, Me wrote:</blockquote><blockquote type="cite">Q1</blockquote><div>KEEP</div><blockquote type="cite">Q2</blockquote></body>`,
  "Proton forward": `<div>FYI</div><div class="protonmail_quote">------- Forwarded Message -------<br>From: Shop &lt;s@x.test&gt;<br>Subject: X<br><br><blockquote class="protonmail_quote" type="cite">KEEP</blockquote><br></div>`,
  "Outlook forward of a Gmail conversation": `<div class="elementToProof">FYI</div><div id="appendonsend"></div><hr><div id="divRplyFwdMsg" dir="ltr"><font><b>From:</b> Bob<br><b>Sent:</b> Friday<br><b>To:</b> Me<br><b>Subject:</b> X</font></div><div>Latest</div>${gmailQuote(gmailBlock("KEEP"))}`,
  "desktop Outlook forward": `<div class="WordSection1"><p class="MsoNormal">FYI<o:p></o:p></p><div style="border-top:solid #E1E1E1 1.0pt"><p class="MsoNormal"><b>From:</b> Bob<br><b>Sent:</b> Friday<br><b>To:</b> Me<br><b>Subject:</b> X</p></div><blockquote type="cite">KEEP</blockquote></div>`,
  "article ending in a quotation": `<p>As the author put it:</p><blockquote>KEEP</blockquote>`,
  "testimonial newsletter": `<p>Read this</p><blockquote class="testimonial">KEEP</blockquote><img src="https://x.test/open.gif">`,
  "Proton reply with nothing added": `<div><br></div><div class="protonmail_quote">On Friday, Me &lt;me@a.test&gt; wrote:<br><blockquote class="protonmail_quote" type="cite">KEEP</blockquote></div>`,
  "quote only, padded with invisible characters": `<style>p{color:red}</style><title>T</title><p>&nbsp;&#8203;&zwnj;\u200b</p><!-- note --><blockquote type="cite">KEEP</blockquote>`,
  "unclosed quote": `<p>Hi</p><blockquote type="cite">Q1<p>KEEP</p>`,
};

test("mail that would lose content is shown in full", () => {
  for (const [client, html] of Object.entries(kept)) {
    assert.equal(stripHtmlReplyHistory(html), html.trimEnd(), client);
  }
});

test("plain-text history is hidden for common clients", () => {
  for (const [client, text, expected] of [
    ["wrapped Gmail attribution", "NEW\r\n\r\nOn Fri, Sep 4, 2026 at 5:44 PM A Very Long Name <\r\nlong.address@a.test> wrote:\r\n\r\n> OLD\r\n>\r\n> OLD\r\n", "NEW"],
    ["Apple Mail", "NEW\n\n> On Sep 4, 2026, at 5:44 PM, Me <me@a.test> wrote:\n> \n> OLD\n", "NEW"],
    ["Proton", "NEW\n\nSent with Proton Mail secure email.\n\nOn Friday, September 4th, 2026 at 5:44 PM, Me <me@a.test> wrote:\n\n> OLD\n", "NEW\n\nSent with Proton Mail secure email."],
  ]) {
    assert.equal(stripPlainTextReplyHistory(text), expected, client);
  }
});

test("plain text that would lose content is shown in full", () => {
  for (const [client, text] of Object.entries({
    "prose that looks like an attribution": "Hi\nOn page 3 the author wrote:\nKEEP\nThoughts?",
    "Gmail forward of a conversation": "FYI\n\n---------- Forwarded message ---------\nFrom: Bob <b@x.test>\nSubject: X\n\nLatest\n\nOn Fri, Me <me@a.test> wrote:\n> KEEP",
    "Apple Mail forward": "FYI\n\n> Begin forwarded message:\n> \n> From: Shop <s@x.test>\n> Subject: X\n> \n> KEEP",
    "Outlook reply": "NEW\n\n________________________________\nFrom: Me <me@a.test>\nSent: Friday\nSubject: X\n\nKEEP",
    "Proton forward": "FYI\n\n------- Forwarded Message -------\nFrom: Shop\nSubject: X\n\n> KEEP",
    "answer beneath": "Hi\n\nOn Fri, Me <me@a.test> wrote:\n> Q\n\nKEEP",
  })) {
    assert.equal(stripPlainTextReplyHistory(text), text, client);
  }
});

test("hostile markup is processed in linear time", () => {
  const count = 60_000;
  for (const [name, html] of Object.entries({
    "sibling quotes": `<p>x</p>${'<blockquote type="cite"></blockquote>'.repeat(count)}`,
    "nested quotes": `<p>x</p>${'<blockquote type="cite">'.repeat(count)}${"</blockquote>".repeat(count)}`,
    "open comments": `<p>x</p>${"<!--".repeat(count)}<blockquote type="cite">y</blockquote>`,
    "open angles": `<p>x</p><blockquote type="cite">y</blockquote>${"<".repeat(count * 4)}`,
    "open styles": `<p>x</p><blockquote type="cite">y</blockquote>${"<style>".repeat(count)}`,
    "open divs": "<div ".repeat(count),
    dashes: `<p>${"-".repeat(count * 4)}</p><blockquote type="cite">y</blockquote>`,
  })) {
    const started = performance.now();
    stripHtmlReplyHistory(html);
    assert.ok(performance.now() - started < 1500, name);
  }
});
