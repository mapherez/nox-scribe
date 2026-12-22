package app

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
)

func TestModelDiagnostics(t *testing.T) {
	s := deliveryServer(t)
	for _, scenario := range []struct {
		list, chat            int
		model, response, want string
	}{
		{401, 0, "m", "", "chave"}, {403, 0, "m", "", "chave"}, {200, 0, "missing", "", "disponível"},
		{200, 200, "m", "invalid", "JSON"}, {200, 500, "m", "out of memory secret-synthetic", "memória"},
		{200, 200, "m", `{"model":"other","choices":[{"message":{"content":"OK"},"finish_reason":"stop"}]}`, "modelo diferente"},
		{200, 200, "m", `{"choices":[{"message":{"content":"OK"},"finish_reason":"stop"}]}`, `"generation":true`},
	} {
		t.Run(scenario.want, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Header.Get("Authorization") != "Bearer secret-synthetic" {
					t.Error("missing key")
				}
				if r.URL.Path == "/v1/models" {
					w.WriteHeader(scenario.list)
					w.Write([]byte(`{"data":[{"id":"m"}]}`))
					return
				}
				if r.URL.Path != "/v1/chat/completions" || r.Method != "POST" || scenario.chat == 0 {
					t.Error(r.URL.Path)
					w.WriteHeader(400)
					return
				}
				w.WriteHeader(scenario.chat)
				w.Write([]byte(scenario.response))
			}))
			defer server.Close()
			w := editorialRequest(s.testModel, "", `{"base_url":"`+server.URL+`","api_key":"secret-synthetic","model":"`+scenario.model+`"}`)
			if !strings.Contains(w.Body.String(), scenario.want) || strings.Contains(w.Body.String(), "secret-synthetic") {
				t.Fatal(w.Code, w.Body.String())
			}
		})
	}
}

func TestModelBaseURL(t *testing.T) {
	raw, err := os.ReadFile("testdata/model_urls.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases [][2]string
	if err = json.Unmarshal(raw, &cases); err != nil {
		t.Fatal(err)
	}
	for _, pair := range cases {
		if got := modelBaseURL(pair[0]); got != pair[1] {
			t.Errorf("base for %q: got %q, want %q", pair[0], got, pair[1])
		}
	}
}

func TestModelRedirectDoesNotForwardKey(t *testing.T) {
	s := deliveryServer(t)
	destination := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { t.Error("unexpected redirected request") }))
	defer destination.Close()
	redirect := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, destination.URL+"/v1/models", http.StatusTemporaryRedirect)
	}))
	defer redirect.Close()
	w := editorialRequest(s.testModel, "", `{"base_url":"`+redirect.URL+`","api_key":"synthetic","model":"sample"}`)
	if !strings.Contains(w.Body.String(), "Redirecionamento recusado") {
		t.Fatal(w.Code, w.Body.String())
	}
}

func TestServerRequiresExplicitWorkspaceSettings(t *testing.T) {
	s := deliveryServer(t)
	t.Setenv("OMLX_API_KEY", "legacy")
	for _, url := range []string{"", "https://legacy.example.org/v1"} {
		t.Setenv("OMLX_BASE_URL", url)
		c, err := s.modelSettings()
		if err != nil || c.BaseURL != "" || c.HasKey || c.key != "" {
			t.Fatal("unexpected initial connection", err)
		}
	}
	if _, err := s.db.Exec("INSERT INTO config VALUES('default_model','legacy')"); err != nil {
		t.Fatal(err)
	}
	w := httptest.NewRecorder()
	if s.configureJob(w, false, &jobOptions{}) != "" || w.Code != 400 {
		t.Fatal("job must wait for explicit settings")
	}
}
