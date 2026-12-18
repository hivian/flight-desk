import { describe, expect, it } from 'vitest';
import { openDatabase } from '../db/database.ts';
import { createHermesSettings, ROUTE_MISSING } from './hermes-settings.ts';

const off = { enabled: false, url: null };
const reviewsOn = { enabled: true, url: 'http://127.0.0.1:8644/webhooks/coach' };
const change = { mcpEnabled: false, mcpHost: '127.0.0.1', mcpPort: 8652, alerts: off, reviews: reviewsOn };

describe('Hermes settings', () => {
  it('starts reviews from the moment they are turned on, so the history is not sent at once', () => {
    let now = 1000;
    const settings = createHermesSettings(openDatabase(':memory:'), () => now);
    expect(settings.change(change)).toEqual({ error: ROUTE_MISSING });
    expect(settings.change({ ...change, reviews: { ...reviewsOn, secret: 'a-route-secret-16' } })).toEqual({ mcpChanged: false });
    now = 2000;
    settings.change(change);
    expect(settings.reviewTarget()).toEqual({ url: reviewsOn.url, secret: 'a-route-secret-16', since: 1000 });
    settings.change({ ...change, reviews: { ...reviewsOn, enabled: false } });
    expect(settings.reviewTarget()).toBeNull();
    settings.change(change);
    expect(settings.reviewTarget()).toMatchObject({ since: 2000 });
    expect(settings.change({ ...change, mcpEnabled: true })).toEqual({ mcpChanged: true });
  });

  it('dates a route turned on before the desk kept when from its first reading, not from the whole history', () => {
    const db = openDatabase(':memory:');
    const route = { enabled: true, url: reviewsOn.url, secret: 'a-route-secret-16' };
    // As an older journal stored it: on, without the moment it was turned on.
    db.prepare('INSERT INTO desk_setting (key, value_json) VALUES (?, ?)').run(
      'hermes',
      JSON.stringify({ mcp: { enabled: false, host: '127.0.0.1', port: 8652, tokenHash: null }, alerts: { ...route, enabled: false }, reviews: { ...route, since: null } }),
    );
    let now = 5000;
    const settings = createHermesSettings(db, () => now);
    expect(settings.reviewTarget()).toMatchObject({ since: 5000 });
    now = 9000;
    expect(settings.reviewTarget()).toMatchObject({ since: 5000 });
  });

  it('takes the alert route from the .env once, and keeps the one set in the desk afterwards', () => {
    const settings = createHermesSettings(openDatabase(':memory:'), () => 0);
    const route = { url: 'http://127.0.0.1:8644/webhooks/flight-desk', secret: 'the-env-secret-16' };
    expect(settings.importAlertRoute(route)).toBe(true);
    expect(settings.alertTarget()).toEqual(route);
    expect(settings.importAlertRoute({ ...route, secret: 'another-secret-16' })).toBe(false);
    expect(settings.change({ ...change, alerts: { enabled: false, url: route.url }, reviews: off })).toEqual({ mcpChanged: false });
    expect(settings.alertTarget()).toBeNull();
    expect(settings.importAlertRoute(route)).toBe(false);
  });

  it('refuses a stored document it cannot read rather than falling back to defaults over the secret', () => {
    const db = openDatabase(':memory:');
    db.prepare("INSERT INTO desk_setting (key, value_json) VALUES ('hermes', '{\"mcp\":{}}')").run();
    expect(() => createHermesSettings(db, () => 0).current()).toThrow();
  });
});
