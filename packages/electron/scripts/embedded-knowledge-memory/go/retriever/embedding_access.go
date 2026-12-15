package retriever

import (
	"encoding/json"
	"errors"
	"net/http"

	"github.com/Tencent/WeKnora/internal/models/api"
)

// IsEmbeddingAccessError identifies rejections that require a credential or
// billing change. Both batch backoff and document retries must stop together.
func IsEmbeddingAccessError(err error) bool {
	var response *api.HTTPError
	if !errors.As(err, &response) || response == nil {
		return false
	}
	switch response.StatusCode {
	case http.StatusUnauthorized, http.StatusPaymentRequired:
		return true
	case http.StatusBadRequest:
		// Some providers use HTTP 400 for a past-due account. Match the
		// structured code only, since the message can contain input text.
		var body struct {
			Error struct {
				Code string `json:"code"`
			} `json:"error"`
		}
		return json.Unmarshal([]byte(response.Body), &body) == nil && body.Error.Code == "Arrearage"
	default:
		return false
	}
}
