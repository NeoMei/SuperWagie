package retriever

import (
	"context"
	"errors"
	"fmt"
	"testing"

	"github.com/Tencent/WeKnora/internal/models/api"
	"github.com/Tencent/WeKnora/internal/models/embedding"
	"github.com/stretchr/testify/require"
)

type rejectedBatch struct {
	embedding.Embedder
	calls     int
	rejection error
}

func (m *rejectedBatch) BatchEmbedWithPool(context.Context, embedding.Embedder, []string) ([][]float32, error) {
	m.calls++
	if m.calls == 1 {
		return nil, m.rejection
	}
	return [][]float32{{1}}, nil
}

func TestEmbeddingAccessRejection(t *testing.T) {
	for _, tc := range []struct {
		name     string
		err      error
		terminal bool
	}{
		{"unauthorized", &api.HTTPError{StatusCode: 401}, true},
		{"payment", fmt.Errorf("batch: %w", &api.HTTPError{StatusCode: 402}), true},
		{"overdue", &api.HTTPError{StatusCode: 400, Body: `{"error":{"code":"Arrearage"}}`}, true},
		{"other bad request", &api.HTTPError{StatusCode: 400, Body: `{"error":{"message":"Arrearage"}}`}, false},
		{"unstructured", errors.New("status 402"), false},
		{"rate limit", &api.HTTPError{StatusCode: 429}, false},
		{"gateway", &api.HTTPError{StatusCode: 503}, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			model := &rejectedBatch{rejection: tc.err}
			vectors, err := batchEmbedWithBackoff(context.Background(), model, []string{"test"})
			if tc.terminal {
				require.ErrorIs(t, err, tc.err)
				require.Equal(t, 1, model.calls)
				return
			}
			require.NoError(t, err)
			require.Equal(t, 2, model.calls)
			require.Equal(t, [][]float32{{1}}, vectors)
		})
	}
}
