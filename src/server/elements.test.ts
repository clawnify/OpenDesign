import test from "node:test";
import assert from "node:assert/strict";
import { extractAndSanitizeSvg } from "./elements";

test("extractAndSanitizeSvg unwraps fenced SVG and adds xmlns if missing", () => {
  const raw = "Here is your icon:\n```svg\n<svg viewBox=\"0 0 64 64\"><circle cx=\"32\" cy=\"32\" r=\"24\" fill=\"#e11d48\"/></svg>\n```";
  const svg = extractAndSanitizeSvg(raw);
  assert.ok(svg);
  assert.ok(svg.includes('xmlns="http://www.w3.org/2000/svg"'));
  assert.ok(svg.includes('<circle cx="32" cy="32" r="24" fill="#e11d48"/>'));
});

test("extractAndSanitizeSvg strips scripts, foreignObject, event handlers, and external hrefs", () => {
  const malicious =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" onload="alert(1)">' +
    '<script>alert("xss")</script>' +
    '<foreignObject width="100" height="100"><div>hi</div></foreignObject>' +
    '<a href="javascript:alert(2)"><rect width="50" height="50" onclick="evil()" /></a>' +
    '<image xlink:href="https://evil.example/track.png" width="10" height="10" />' +
    '</svg>';
  const svg = extractAndSanitizeSvg(malicious);
  assert.ok(svg);
  assert.ok(!svg.includes("<script"));
  assert.ok(!svg.includes("foreignObject"));
  assert.ok(!svg.includes("onload"));
  assert.ok(!svg.includes("onclick"));
  assert.ok(!svg.includes("javascript:"));
  assert.ok(!svg.includes("evil.example"));
  assert.ok(svg.includes("<rect"));
});

test("extractAndSanitizeSvg rejects empty or non-SVG output", () => {
  assert.equal(extractAndSanitizeSvg("Sorry, I cannot do that."), null);
  assert.equal(extractAndSanitizeSvg("<svg viewBox=\"0 0 100 100\"></svg>"), null);
});
