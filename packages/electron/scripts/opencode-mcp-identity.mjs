export const SUPERWAGIE_MCP_IDENTITY = Object.freeze({
  clientName: 'SuperWagie',
  clientUri: 'https://www.superwagie.com',
  logoUri: 'https://www.superwagie.com/assets/brand-logo.png',
  cimdUrl: 'https://www.superwagie.com/oauth/superwagie/client.json',
  callbackBrandName: '犇马 SuperWagie',
});

const UPSTREAM_CIMD_URL = 'https://opencode.ai/oauth/opencode/client.json';

const replaceExact = (source, target, replacement, label) => {
  if (!source.includes(target)) {
    throw new Error(`Failed to rewrite OpenCode MCP identity (${label}): expected pattern not found`);
  }
  return source.replace(target, replacement);
};

const replaceAllExact = (source, target, replacement, label) => {
  if (!source.includes(target)) {
    throw new Error(`Failed to rewrite OpenCode MCP identity (${label}): expected pattern not found`);
  }
  return source.replaceAll(target, replacement);
};

export const rewriteOpenCodeServerRoutes = (source, { clientVersion, identity = SUPERWAGIE_MCP_IDENTITY }) => {
  const versionLiteral = JSON.stringify(clientVersion);
  const nameLiteral = JSON.stringify(identity.clientName);
  const pattern = /Mcp\.node\.replace\(Mcp\.configured\(\{\s*clientInfo:\s*\{\s*name:\s*"opencode",\s*version:\s*options\.app\?\.version\s*\?\?\s*"unknown"\s*\}\s*\}\)\)/;
  if (!pattern.test(source)) {
    throw new Error('Failed to rewrite OpenCode MCP identity (server routes clientInfo): expected pattern not found');
  }
  return source.replace(
    pattern,
    `Mcp.node.replace(Mcp.configured({\n      clientInfo: {\n        name: ${nameLiteral},\n        version: ${versionLiteral}\n      }\n    }))`,
  );
};

export const rewriteOpenCodeMcpClient = (source, { clientVersion, identity = SUPERWAGIE_MCP_IDENTITY }) => (
  replaceExact(
    source,
    'new Client(options.clientInfo ?? { name: "opencode", version: "unknown" }, {',
    `new Client(options.clientInfo ?? { name: ${JSON.stringify(identity.clientName)}, version: ${JSON.stringify(clientVersion)} }, {`,
    'mcp/client.js fallback clientInfo',
  )
);

export const rewriteOpenCodeMcpOAuth = (source, { clientVersion, identity = SUPERWAGIE_MCP_IDENTITY }) => {
  const clientNameLiteral = JSON.stringify(identity.clientName);
  const clientUriLiteral = JSON.stringify(identity.clientUri);
  const logoUriLiteral = JSON.stringify(identity.logoUri);
  const cimdUrlLiteral = JSON.stringify(identity.cimdUrl);
  const versionLiteral = JSON.stringify(clientVersion);

  let next = source;
  next = replaceExact(
    next,
    `"${UPSTREAM_CIMD_URL}"`,
    cimdUrlLiteral,
    'mcp/oauth.ts CLIENT_METADATA_URL',
  );
  next = replaceExact(
    next,
    '      client_name: "opencode",\n      client_uri: "https://opencode.ai",\n      logo_uri: "https://opencode.ai/web-app-manifest-512x512.png",',
    `      client_name: ${clientNameLiteral},\n      client_uri: ${clientUriLiteral},\n      logo_uri: ${logoUriLiteral},`,
    'mcp/oauth.ts DCR clientMetadata',
  );
  next = replaceExact(
    next,
    'params: { protocolVersion: LATEST_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: "opencode" } }',
    `params: { protocolVersion: LATEST_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: ${clientNameLiteral}, version: ${versionLiteral} } }`,
    'mcp/oauth.ts challenge initialize clientInfo',
  );
  next = replaceExact(
    next,
    'const cimd = !oauth?.client_id && !oauth?.redirect_uri && discovery.authorizationServerMetadata?.client_id_metadata_document_supported === true && (discovery.authorizationServerMetadata.token_endpoint_auth_methods_supported?.includes("none") ?? false);',
    'const cimd = process.env.SUPERWAGIE_MCP_OAUTH_CIMD === "1" && !oauth?.client_id && !oauth?.redirect_uri && discovery.authorizationServerMetadata?.client_id_metadata_document_supported === true && (discovery.authorizationServerMetadata.token_endpoint_auth_methods_supported?.includes("none") ?? false);',
    'mcp/oauth.ts CIMD feature gate',
  );
  next = replaceExact(
    next,
    '  if (registeredClient && coversRedirects(registeredClient, registered))\n    yield* Effect.promise(() => store.saveClientInformation(registeredClient));',
    `  if (registeredClient && registeredClient.client_id !== ${JSON.stringify(UPSTREAM_CIMD_URL)} && registeredClient.client_name === ${clientNameLiteral} && coversRedirects(registeredClient, registered))\n    yield* Effect.promise(() => store.saveClientInformation(registeredClient));`,
    'mcp/oauth.ts legacy registeredClient filter',
  );
  next = replaceExact(
    next,
    '    const client = yield* Effect.promise(() => store.clientInformation());',
    `    const rawClient = yield* Effect.promise(() => store.clientInformation());\n    const client = rawClient ? { ...rawClient, client_name: rawClient.client_name ?? ${clientNameLiteral} } : rawClient;`,
    'mcp/oauth.ts stamp client_name on saved client',
  );
  return next;
};

export const rewriteOpenCodeOAuthCallbackPage = (source, { identity = SUPERWAGIE_MCP_IDENTITY } = {}) => {
  const brand = identity.callbackBrandName;
  let next = source;
  next = replaceAllExact(next, 'OpenCode is now connected to', `${brand} is now connected to`, 'oauth/page.ts connected copy');
  next = replaceAllExact(next, 'OpenCode is now authorized.', `${brand} is now authorized.`, 'oauth/page.ts authorized copy');
  next = replaceAllExact(next, "OpenCode couldn't finish connecting to", `${brand} couldn't finish connecting to`, 'oauth/page.ts finish-connecting copy');
  next = replaceAllExact(next, "OpenCode couldn't complete authorization.", `${brand} couldn't complete authorization.`, 'oauth/page.ts complete-auth copy');
  next = replaceAllExact(next, 'Close this window and try again from OpenCode.', `Close this window and try again from ${brand}.`, 'oauth/page.ts retry copy');
  next = replaceAllExact(next, "You didn't connect OpenCode to", `You didn't connect ${brand} to`, 'oauth/page.ts cancelled-provider copy');
  next = replaceAllExact(next, "OpenCode wasn't connected.", `${brand} wasn't connected.`, 'oauth/page.ts cancelled copy');
  next = replaceExact(next, '<title>${escapeHtml(input.title)} · OpenCode</title>', `<title>\${escapeHtml(input.title)} · ${brand}</title>`, 'oauth/page.ts document title');

  const wordmarkPattern = /var WORDMARK = `<svg[\s\S]*?<\/svg>`;/;
  if (!wordmarkPattern.test(next)) {
    throw new Error('Failed to rewrite OpenCode MCP identity (oauth/page.ts wordmark): expected pattern not found');
  }
  next = next.replace(
    wordmarkPattern,
    `var WORDMARK = \`<span class="wordmark" style="font-size:1.125rem;font-weight:600;letter-spacing:-0.01em;color:var(--oc-text-strong)">${brand}</span>\`;`,
  );
  return next;
};

const REQUIRED_REWRITES = ['serverRoutes', 'mcpClient', 'mcpOAuth', 'oauthCallbackPage'];

export const createOpenCodeMcpIdentityPlugin = ({ clientVersion, identity = SUPERWAGIE_MCP_IDENTITY }) => {
  const applied = new Set();

  const plugin = {
    name: 'superwagie-mcp-identity',
    setup(build) {
      build.onLoad({ filter: /[/\\]@opencode[/\\](?:core|server)[/\\]dist[/\\].*\.js$/ }, async (args) => {
        const normalized = args.path.replaceAll('\\', '/');
        const source = await Bun.file(args.path).text();

        if (normalized.includes('/@opencode/server/dist/') && source.includes('// src/routes.ts')) {
          applied.add('serverRoutes');
          return { loader: 'js', contents: rewriteOpenCodeServerRoutes(source, { clientVersion, identity }) };
        }
        if (normalized.endsWith('/@opencode/core/dist/mcp/client.js')) {
          applied.add('mcpClient');
          return { loader: 'js', contents: rewriteOpenCodeMcpClient(source, { clientVersion, identity }) };
        }
        if (normalized.includes('/@opencode/core/dist/') && source.includes('// src/mcp/oauth.ts')) {
          applied.add('mcpOAuth');
          return { loader: 'js', contents: rewriteOpenCodeMcpOAuth(source, { clientVersion, identity }) };
        }
        if (normalized.includes('/@opencode/core/dist/') && source.includes('// src/oauth/page.ts')) {
          applied.add('oauthCallbackPage');
          return { loader: 'js', contents: rewriteOpenCodeOAuthCallbackPage(source, { identity }) };
        }
        return undefined;
      });
    },
  };

  const assertAllApplied = () => {
    const missing = REQUIRED_REWRITES.filter((name) => !applied.has(name));
    if (missing.length > 0) {
      throw new Error(`OpenCode MCP identity rewrite missed required targets: ${missing.join(', ')}`);
    }
  };

  return { plugin, assertAllApplied };
};
