import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const METADATA_PATH = path.join(ROOT, 'dist', 'oauth', 'superwagie', 'client.json');

test('site build emits MCP OAuth CIMD metadata for SuperWagie', () => {
  const metadata = JSON.parse(fs.readFileSync(METADATA_PATH, 'utf8'));

  assert.equal(metadata.client_id, 'https://www.superwagie.com/oauth/superwagie/client.json');
  assert.equal(metadata.client_name, 'SuperWagie');
  assert.equal(metadata.client_uri, 'https://www.superwagie.com');
  assert.equal(metadata.logo_uri, 'https://www.superwagie.com/assets/brand-logo.png');
  assert.equal(metadata.application_type, 'native');
  assert.deepEqual(metadata.redirect_uris, [
    'http://127.0.0.1/callback',
    'http://localhost/callback',
    'http://127.0.0.1/mcp/oauth/callback',
  ]);
  assert.deepEqual(metadata.grant_types, ['authorization_code', 'refresh_token']);
  assert.deepEqual(metadata.response_types, ['code']);
  assert.equal(metadata.token_endpoint_auth_method, 'none');
  assert.deepEqual(metadata.token_endpoint_auth_methods_supported, ['none']);
});
