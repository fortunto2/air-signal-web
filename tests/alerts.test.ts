import { test } from "node:test";
import assert from "node:assert/strict";
import { ALERT_AQI, alertMail, confirmMail, isToken, newToken, parseAlertSignup, shouldAlert } from "../src/lib/alerts";

const now = new Date("2026-12-15T12:00:00Z");

test("an alert goes out at the threshold, not below it", () => {
  assert.equal(shouldAlert(ALERT_AQI - 1, null, now), false);
  assert.equal(shouldAlert(ALERT_AQI, null, now), true);
  assert.equal(shouldAlert(null, null, now), false);
});

test("at most one alert a day per address and city", () => {
  assert.equal(shouldAlert(160, "2026-12-15T00:00:00Z", now), false); // 12 h ago
  assert.equal(shouldAlert(160, "2026-12-14T12:00:00Z", now), true); // exactly 24 h
  assert.equal(shouldAlert(160, "garbage", now), true);
});

test("a sign-up needs an address and a city; the trap field means a bot", () => {
  assert.deepEqual(parseAlertSignup({ email: " A@Example.com ", city: "42" }), { email: "a@example.com", cityId: 42 });
  assert.deepEqual(parseAlertSignup({ email: "a@example.com", city: "42", website: "x" }), { error: "spam" });
  assert.deepEqual(parseAlertSignup({ email: "not-an-email", city: "42" }), { error: "email" });
  assert.deepEqual(parseAlertSignup({ email: "a@example.com", city: "0" }), { error: "city" });
  assert.deepEqual(parseAlertSignup({ email: "a@example.com", city: "4.5" }), { error: "city" });
});

test("tokens are 128-bit hex and the links check the shape", () => {
  const t = newToken();
  assert.ok(isToken(t));
  assert.notEqual(t, newToken());
  assert.equal(isToken("abc"), false);
});

test("the mails carry the links they promise", () => {
  const c = confirmMail("Berlin", "https://airsignal.app/api/alerts?confirm=x");
  assert.match(c.text, /confirm=x/);
  const a = alertMail("Berlin", 162, "https://airsignal.app/germany/berlin", "https://airsignal.app/api/alerts?unsubscribe=y");
  assert.match(a.subject, /Berlin: Unhealthy \(AQI 162\)/);
  assert.match(a.text, /unsubscribe=y/);
  assert.match(a.text, /germany\/berlin/);
});
