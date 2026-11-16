package app

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"
)

func (s *server) listModels(w http.ResponseWriter, r *http.Request, p principal) {
	base := strings.TrimRight(env("OMLX_BASE_URL", "http://host.docker.internal:8000/v1"), "/")
	u, err := url.Parse(base)
	if err != nil || u.Scheme != "http" || !inSet(u.Hostname(), "host.docker.internal", "localhost", "127.0.0.1") || u.User != nil {
		writeError(w, 500, "invalid local oMLX address")
		return
	}
	key := os.Getenv("OMLX_API_KEY")
	if key == "" && u.Hostname() == "host.docker.internal" {
		writeError(w, 500, "oMLX API key required")
		return
	}
	request, err := http.NewRequestWithContext(r.Context(), "GET", base+"/models", nil)
	if err != nil {
		dbError(w, err)
		return
	}
	if key != "" {
		request.Header.Set("Authorization", "Bearer "+key)
	}
	client := &http.Client{Timeout: 10 * time.Second, Transport: &http.Transport{Proxy: nil}, CheckRedirect: func(*http.Request, []*http.Request) error { return errors.New("oMLX redirect refused") }}
	response, err := client.Do(request)
	if err != nil {
		writeError(w, 503, "oMLX unavailable")
		return
	}
	defer response.Body.Close()
	if response.StatusCode != 200 {
		writeError(w, 503, "oMLX model list unavailable")
		return
	}
	var result struct {
		Data []struct {
			ID string `json:"id"`
		} `json:"data"`
	}
	if json.NewDecoder(response.Body).Decode(&result) != nil {
		writeError(w, 503, "invalid oMLX model list")
		return
	}
	models := []string{}
	for _, entry := range result.Data {
		if entry.ID != "" {
			models = append(models, entry.ID)
		}
	}
	writeJSON(w, 200, models)
}
