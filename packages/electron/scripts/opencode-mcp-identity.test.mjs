import assert from 'node:assert/strict';
import test from 'node:test';

import {
  SUPERWAGIE_MCP_IDENTITY,
  createOpenCodeMcpIdentityPlugin,
  rewriteOpenCodeMcpClient,
  rewriteOpenCodeMcpOAuth,
  rewriteOpenCodeOAuthCallbackPage,
  rewriteOpenCodeServerRoutes,
} from './opencode-mcp-identity.mjs';

test('rewrites @opencode/server MCP clientInfo to SuperWagie and app version', () => {
  const input = `
    Mcp.node.replace(Mcp.configured({
      clientInfo: {
        name: "opencode",
        version: options.app?.version ?? "unknown"
      }
    }))
  `;
  const output = rewriteOpenCodeServerRoutes(input, { clientVersion: '2.7.194' });
  assert.match(output, /name: "SuperWagie"/);
  assert.match(output, /version: "2\.7\.194"/);
  assert.doesNotMatch(output, /name: "opencode"/);
});

test('rewrites @opencode/core mcp/client.js fallback clientInfo', () => {
  const input = 'const client = new Client(options.clientInfo ?? { name: "opencode", version: "unknown" }, {';
  const output = rewriteOpenCodeMcpClient(input, { clientVersion: '2.7.194' });
  assert.equal(
    output,
    'const client = new Client(options.clientInfo ?? { name: "SuperWagie", version: "2.7.194" }, {',
  );
});

test('rewrites @opencode/core MCP OAuth DCR metadata, CIMD gate, challenge probe, and legacy cache filter', () => {
  const input = [
    'var CLIENT_METADATA_URL2 = "https://opencode.ai/oauth/opencode/client.json";',
    '    clientMetadata: {',
    '      redirect_uris: redirect.registered,',
    '      client_name: "opencode",',
    '      client_uri: "https://opencode.ai",',
    '      logo_uri: "https://opencode.ai/web-app-manifest-512x512.png",',
    '    },',
    '      params: { protocolVersion: LATEST_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: "opencode" } }',
    '  const cimd = !oauth?.client_id && !oauth?.redirect_uri && discovery.authorizationServerMetadata?.client_id_metadata_document_supported === true && (discovery.authorizationServerMetadata.token_endpoint_auth_methods_supported?.includes("none") ?? false);',
    '  if (registeredClient && coversRedirects(registeredClient, registered))',
    '    yield* Effect.promise(() => store.saveClientInformation(registeredClient));',
    '    const client = yield* Effect.promise(() => store.clientInformation());',
  ].join('\n');

  const output = rewriteOpenCodeMcpOAuth(input, { clientVersion: '2.7.194' });

  assert.ok(output.includes(`"${SUPERWAGIE_MCP_IDENTITY.cimdUrl}"`));
  assert.ok(output.includes(`client_name: "${SUPERWAGIE_MCP_IDENTITY.clientName}"`));
  assert.ok(output.includes(`client_uri: "${SUPERWAGIE_MCP_IDENTITY.clientUri}"`));
  assert.ok(output.includes(`logo_uri: "${SUPERWAGIE_MCP_IDENTITY.logoUri}"`));
  assert.ok(output.includes('clientInfo: { name: "SuperWagie", version: "2.7.194" }'));
  assert.ok(output.includes('const cimd = process.env.SUPERWAGIE_MCP_OAUTH_CIMD === "1" && !oauth?.client_id'));
  assert.ok(output.includes('registeredClient.client_id !== "https://opencode.ai/oauth/opencode/client.json"'));
  assert.ok(output.includes('registeredClient.client_name === "SuperWagie"'));
  assert.ok(output.includes('client_name: rawClient.client_name ?? "SuperWagie"'));
  assert.doesNotMatch(output, /client_name: "opencode"/);
  assert.doesNotMatch(output, /client_uri: "https:\/\/opencode\.ai"/);
});

test('rewrites @opencode/core OAuth callback page copy and wordmark to 犇马 SuperWagie', () => {
  const input = [
    'message: provider ? `OpenCode is now connected to ${escapeHtml(provider)}.` : "OpenCode is now authorized.",',
    'message: provider ? `OpenCode couldn\'t finish connecting to ${escapeHtml(provider)}.` : "OpenCode couldn\'t complete authorization.",',
    'footnote: "Close this window and try again from OpenCode."',
    'message: provider ? `You didn\'t connect OpenCode to ${escapeHtml(provider)}.` : "OpenCode wasn\'t connected.",',
    '<title>${escapeHtml(input.title)} · OpenCode</title>',
    'var WORDMARK = `<svg class="wordmark" aria-label="OpenCode"><path d="M0 0"/></svg>`;',
  ].join('\n');

  const output = rewriteOpenCodeOAuthCallbackPage(input);

  assert.doesNotMatch(output, /OpenCode/);
  assert.ok(output.includes('犇马 SuperWagie is now connected to'));
  assert.ok(output.includes('犇马 SuperWagie is now authorized.'));
  assert.ok(output.includes("犇马 SuperWagie couldn't finish connecting to"));
  assert.ok(output.includes("犇马 SuperWagie couldn't complete authorization."));
  assert.ok(output.includes('Close this window and try again from 犇马 SuperWagie.'));
  assert.ok(output.includes("You didn't connect 犇马 SuperWagie to"));
  assert.ok(output.includes("犇马 SuperWagie wasn't connected."));
  assert.ok(output.includes('<title>${escapeHtml(input.title)} · 犇马 SuperWagie</title>'));
  assert.ok(output.includes('>犇马 SuperWagie</span>'));
});

test('throws when an expected upstream pattern is missing', () => {
  assert.throws(() => rewriteOpenCodeServerRoutes('Mcp.node.replace(other)', { clientVersion: '2.7.194' }), /server routes clientInfo/);
  assert.throws(() => rewriteOpenCodeMcpClient('new Client({})', { clientVersion: '2.7.194' }), /fallback clientInfo/);
  assert.throws(() => rewriteOpenCodeMcpOAuth('const x = 1;', { clientVersion: '2.7.194' }), /CLIENT_METADATA_URL/);
  assert.throws(() => rewriteOpenCodeOAuthCallbackPage('<html></html>'), /connected copy/);
});

test('assertAllApplied fails when required rewrite targets were not seen during build', () => {
  const { assertAllApplied } = createOpenCodeMcpIdentityPlugin({ clientVersion: '2.7.194' });
  assert.throws(() => assertAllApplied(), /missed required targets: serverRoutes, mcpClient, mcpOAuth, oauthCallbackPage/);
});
