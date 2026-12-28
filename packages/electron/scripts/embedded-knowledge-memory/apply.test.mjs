import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { applyMemoryIndexOverlay, memoryIndexOverlayDigest, matchesMemoryIndexOverlay } from './apply.mjs';

function sourceFixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'knowledge-overlay-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'internal/router'), { recursive: true });
  fs.mkdirSync(path.join(root, 'internal/container'), { recursive: true });
  fs.writeFileSync(path.join(root, 'go.mod'), 'module github.com/Tencent/WeKnora\n');
  fs.writeFileSync(path.join(root, 'internal/router/router.go'), `package router
import (
  "github.com/Tencent/WeKnora/internal/handler"
)
type RouterParams struct {
  KBHandler                    *handler.KnowledgeBaseHandler
}
func fixture() {
    RegisterKnowledgeBaseRoutes(v1, params.KBHandler, rbacGuards)
}
`);
  fs.writeFileSync(path.join(root, 'internal/container/container.go'), `package container
import (
  "github.com/Tencent/WeKnora/internal/handler"
)
func fixture() {
    must(container.Provide(handler.NewKnowledgeBaseHandler))
}
`);
  fs.mkdirSync(path.join(root, 'internal/application/service/retriever'), { recursive: true });
  fs.writeFileSync(path.join(root, 'internal/application/service/retriever/keywords_vector_hybrid_indexer.go'),
    '  embeddings, err = embedder.BatchEmbedWithPool(ctx, embedder, contentList)\n  if err == nil { return embeddings, nil }\n');
  fs.writeFileSync(path.join(root, 'internal/application/service/knowledge_process.go'),
    '  isPermanentEmbedding := errors.Is(err, retriever.ErrPermanentEmbedding)\n');
  return root;
}

test('applies source and routing once, and records a reproducible digest', (t) => {
  const root = sourceFixture(t);
  const first = applyMemoryIndexOverlay(root);
  const applied = fs.readFileSync(path.join(root, 'internal/router/router.go'), 'utf8');
  const second = applyMemoryIndexOverlay(root);
  assert.deepEqual(first, second);
  assert.equal(first.sha256, memoryIndexOverlayDigest());
  assert.equal(fs.readFileSync(path.join(root, 'internal/router/router.go'), 'utf8'), applied);
  assert.ok(fs.statSync(path.join(root, 'internal/memoryindex/store.go')).size > 1000);
  assert.ok(fs.statSync(path.join(root, 'cmd/sw-embedding-transport/main.go')).size > 100);
  assert.ok(fs.statSync(path.join(root, 'internal/router/routes_memory_index.go')).size > 1000);
  const service = path.join(root, 'internal/application/service');
  const batch = fs.readFileSync(path.join(service, 'retriever/keywords_vector_hybrid_indexer.go'), 'utf8');
  assert.equal(batch.match(/if IsEmbeddingAccessError\(err\)/g)?.length, 1);
  assert.match(batch, /if IsEmbeddingAccessError\(err\) \{\s+return nil, fmt\.Errorf\("%w: %w", ErrPermanentEmbedding, err\)\s+\}\s+if err == nil/);
  assert.match(fs.readFileSync(path.join(service, 'knowledge_process.go'), 'utf8'),
    /isPermanentEmbedding := errors\.Is\(err, retriever\.ErrPermanentEmbedding\) \|\| retriever\.IsEmbeddingAccessError\(err\)/);
  assert.ok(fs.existsSync(path.join(service, 'retriever/embedding_access.go')));
  assert.equal(matchesMemoryIndexOverlay({ memoryIndexOverlay: first }), true);
  assert.equal(matchesMemoryIndexOverlay({}), false);
});

test('rejects an upstream hook change before modifying source', (t) => {
  const root = sourceFixture(t);
  fs.writeFileSync(path.join(root, 'internal/container/container.go'), 'package container\n');
  const originalRouter = fs.readFileSync(path.join(root, 'internal/router/router.go'), 'utf8');
  assert.throws(() => applyMemoryIndexOverlay(root), /hook/);
  assert.equal(fs.existsSync(path.join(root, 'internal/memoryindex')), false);
  assert.equal(fs.readFileSync(path.join(root, 'internal/router/router.go'), 'utf8'), originalRouter);
});

test('rejects a changed document retry hook before writing any overlay files', (t) => {
  const root = sourceFixture(t);
  const service = path.join(root, 'internal/application/service');
  const batch = path.join(service, 'retriever/keywords_vector_hybrid_indexer.go');
  const original = fs.readFileSync(batch, 'utf8');
  fs.writeFileSync(path.join(service, 'knowledge_process.go'), 'isPermanentEmbedding := false\n');
  assert.throws(() => applyMemoryIndexOverlay(root), /document indexing retries/);
  assert.equal(fs.readFileSync(batch, 'utf8'), original);
  assert.equal(fs.existsSync(path.join(service, 'retriever/embedding_access.go')), false);
});
