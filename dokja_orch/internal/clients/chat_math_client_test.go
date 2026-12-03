package clients

import (
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"reflect"

	"path/filepath"
	chat "read_books/dokja_domain/dokja_chat"
	"testing"
)

func TestMathClientUsesThePrivateSocket(t *testing.T) {
	t.Setenv("DOKJA_MATH_ENDPOINT", "")
	path := filepath.Join(t.TempDir(), "inference.sock")
	listener, err := net.Listen("unix", path)
	if err != nil {
		t.Fatal(err)
	}
	server := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.URL.Path != "/math/render" {
			t.Error("wrong rendering route")
		}
		var request map[string]string
		json.NewDecoder(r.Body).Decode(&request)
		if request["expression"] != `\frac{x}{2}` {
			t.Error("formula changed in transit")
		}
		json.NewEncoder(w).Encode(map[string]any{"data_b64": []byte("image bytes"), "content_type": "image/png"})
	})}
	go server.Serve(listener)
	t.Cleanup(func() { server.Close() })
	data, err := NewChatProviderClient(path).RenderMath(t.Context(), `\frac{x}{2}`)
	if err != nil || string(data) != "image bytes" {
		t.Fatalf("render result: data=%q err=%v", data, err)
	}
}

func TestMathClientPrefersTheConfiguredMathService(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/math/render" {
			t.Error("wrong rendering route")
		}
		json.NewEncoder(w).Encode(map[string]any{"data_b64": []byte("service image"), "content_type": "image/png"})
	}))
	defer server.Close()
	t.Setenv("DOKJA_MATH_ENDPOINT", server.URL)
	data, err := NewChatProviderClient(filepath.Join(t.TempDir(), "absent.sock")).RenderMath(t.Context(), `\binom{n}{p}`)
	if err != nil || string(data) != "service image" {
		t.Fatalf("data=%q err=%v", data, err)
	}
}

func TestStudyCardClientUsesConfiguredMathService(t *testing.T) {
	card := chat.StudyCard{Title: "Probability", Options: []chat.StudyOption{{Heading: "Example", Latex: "1/2"}}}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var received chat.StudyCard
		if r.Method != http.MethodPost || r.URL.Path != "/math/study-card" || json.NewDecoder(r.Body).Decode(&received) != nil || !reflect.DeepEqual(received, card) {
			t.Error("incorrect study card request")
		}
		w.Header().Set("Content-Type", "image/png")
		w.Write([]byte("png bytes"))
	}))
	defer server.Close()
	t.Setenv("DOKJA_MATH_ENDPOINT", server.URL)
	data, err := NewChatProviderClient("").RenderStudyCard(t.Context(), card)
	if err != nil || string(data) != "png bytes" {
		t.Fatal("lost study image", err)
	}
}
