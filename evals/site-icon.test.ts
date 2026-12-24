import assert from "node:assert/strict";
import test from "node:test";
import { iconCandidates, isPublicHost, logoUrl } from "../lib/site-icon";

test("the icons of a page: the large touch icon first, then vector, then by size", () => {
  const html = `<link rel="icon" href="/16.png" sizes="16x16"><link rel='shortcut icon' href=/old.ico><link rel="mask-icon" href="/mask.svg">
    <link href="https://cdn.site.com/t.png?a=1&amp;b=2" rel="apple-touch-icon" sizes="180x180"><link rel="icon" type="image/svg+xml" href="mark.svg"><link rel="stylesheet" href="/a.css">`;
  assert.deepEqual(iconCandidates(html, "https://acme.com/home/"), [
    "https://cdn.site.com/t.png?a=1&b=2", "https://acme.com/home/mark.svg", "https://acme.com/old.ico", "https://acme.com/16.png", "https://acme.com/apple-touch-icon.png",
  ]);
  assert.deepEqual(iconCandidates("", "https://acme.com/"), ["https://acme.com/apple-touch-icon.png", "https://acme.com/favicon.ico"]);
  assert.deepEqual(iconCandidates('<link rel="icon" href="http://acme.com/a.png">', "https://acme.com/").length, 2);
});

test("only plain public host names are read", () => {
  for (const host of ["acme.com", "getacme.co.uk", "x.ai", "a-b.xn--p1ai"]) assert.ok(isPublicHost(host), host);
  for (const host of ["localhost", "127.0.0.1", "10.0.0.1", "[::1]", "acme.com:8080", "acme.com/x", "box.internal", "", "-a.com"]) assert.ok(!isPublicHost(host), host);
  assert.equal(logoUrl("acme.com"), "/logo/acme.com");
});
