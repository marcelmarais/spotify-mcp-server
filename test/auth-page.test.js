import assert from 'node:assert/strict';
import test from 'node:test';
import { renderAuthPage } from '../build/auth-page.js';

test('success page lists the granted scopes and flags missing ones', () => {
  const html = renderAuthPage({
    ok: true,
    requested: ['user-read-private', 'ugc-image-upload'],
    granted: ['user-read-private'],
  });
  assert.match(html, /^<!doctype html>/i);
  assert.match(html, /<title>Connected to Spotify<\/title>/);
  assert.match(html, /user-read-private/);
  assert.match(html, /ugc-image-upload[\s\S]*not granted/);
  assert.match(html, /prefers-color-scheme: light/);
  assert.doesNotMatch(html, /https?:\/\//, 'no external resources');
});

test('success page without scope info still renders', () => {
  const html = renderAuthPage({
    ok: true,
    requested: ['a'],
    granted: undefined,
  });
  assert.match(html, /Connected to Spotify/);
  assert.doesNotMatch(html, /not granted/);
});

test('failure page names the reason and the way out, escaped', () => {
  const html = renderAuthPage({
    ok: false,
    reason: 'Spotify said: <access_denied>',
  });
  assert.match(html, /<title>Sign-in failed<\/title>/);
  assert.match(html, /Spotify said: &lt;access_denied&gt;/);
  assert.doesNotMatch(html, /<access_denied>/);
  assert.match(html, /npm run auth/);
});
