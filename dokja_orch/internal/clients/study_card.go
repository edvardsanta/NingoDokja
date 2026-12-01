package clients

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"

	chat "read_books/dokja_domain/dokja_chat"
)

// RenderStudyCard uses the same configured math service as formula rendering.
func (c *ChatProviderClient) RenderStudyCard(ctx context.Context, card chat.StudyCard) ([]byte, error) {
	endpoint := strings.TrimRight(os.Getenv("DOKJA_MATH_ENDPOINT"), "/")
	if endpoint == "" {
		return nil, fmt.Errorf("math service unavailable")
	}
	body, err := json.Marshal(card)
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint+"/math/study-card", bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	response, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK || response.Header.Get("Content-Type") != "image/png" {
		return nil, fmt.Errorf("math service could not render study card")
	}
	data, err := io.ReadAll(io.LimitReader(response.Body, chat.MaxImageBytes+1))
	if len(data) > chat.MaxImageBytes {
		return nil, fmt.Errorf("study card exceeds image limit")
	}
	return data, err
}
