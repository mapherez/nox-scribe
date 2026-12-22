package app

import (
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

type modelSettings struct {
	BaseURL        string `json:"base_url"`
	HasKey         bool   `json:"has_api_key"`
	Model          string `json:"model"`
	Review         string `json:"review_model"`
	Thinking       string `json:"thinking"`
	ReviewThinking string `json:"review_thinking"`
	key            string
}

type connectionInput struct {
	BaseURL string `json:"base_url"`
	Key     string `json:"api_key"`
}

var modelHost = regexp.MustCompile(`^[a-zA-Z0-9_-]+(\.[a-zA-Z0-9_-]+)*\.?$`)
var modelPath = regexp.MustCompile(`^(/[a-zA-Z0-9._~+-]+)*$`)

// Keep in sync with model_base_url in worker/omlx.py. A bare origin uses
// /v1. An explicit base path belongs to the provider or reverse proxy.
func modelBaseURL(raw string) string {
	raw = strings.TrimSpace(raw)
	u, err := url.Parse(raw)
	if err != nil || !inSet(u.Scheme, "http", "https") || u.User != nil ||
		strings.ContainsAny(raw, "?#%") || strings.HasSuffix(u.Host, ":") {
		return ""
	}
	host := u.Hostname()
	if strings.HasPrefix(u.Host, "[") {
		if ip, err := netip.ParseAddr(host); err != nil || !ip.Is6() {
			return ""
		}
	} else if !modelHost.MatchString(host) {
		return ""
	}
	if port := u.Port(); port != "" {
		n, e := strconv.Atoi(port)
		if e != nil || n < 1 || n > 65535 {
			return ""
		}
	}
	path := strings.TrimRight(u.Path, "/")
	if !modelPath.MatchString(path) || strings.Contains(path+"/", "/./") || strings.Contains(path+"/", "/../") {
		return ""
	}
	if path == "" {
		path = "/v1"
	}
	return u.Scheme + "://" + u.Host + path
}

func (s *server) modelSettings() (modelSettings, error) {
	var c modelSettings
	base, key := os.Getenv("OMLX_BASE_URL"), os.Getenv("OMLX_API_KEY")
	// Older Compose installations could specify only a key.
	if base == "" && key != "" {
		base = "http://host.docker.internal:8000/v1"
	}
	// One SQLite snapshot keeps the secret, destination and model choices together.
	err := s.db.QueryRow(`SELECT
 COALESCE((SELECT value FROM config WHERE key='omlx_base_url'),?),
 COALESCE((SELECT value FROM config WHERE key='omlx_api_key'),?),
 COALESCE((SELECT value FROM config WHERE key='default_model'),''),
 COALESCE((SELECT value FROM config WHERE key='review_model'),''),
 COALESCE((SELECT value FROM config WHERE key='thinking'),'default'),
 COALESCE((SELECT value FROM config WHERE key='review_thinking'),'default')`,
		base, key).Scan(&c.BaseURL, &c.key, &c.Model, &c.Review, &c.Thinking, &c.ReviewThinking)
	c.BaseURL = modelBaseURL(c.BaseURL)
	c.HasKey = c.key != "" && c.BaseURL != ""
	return c, err
}

func thinkingFlag(v string) *bool {
	if !inSet(v, "on", "off") {
		return nil
	}
	enabled := v == "on"
	return &enabled
}

func (s *server) configureJob(w http.ResponseWriter, review bool, opts *jobOptions) string {
	c, err := s.modelSettings()
	if err != nil {
		dbError(w, err)
		return ""
	}
	if c.Model == "" {
		writeError(w, 400, "Escolhe um modelo nas Definições da aplicação antes de iniciar a tradução ou revisão.")
		return ""
	}
	model, thinking := c.selection(review)
	opts.Thinking = thinking
	return model
}

func (c modelSettings) selection(review bool) (string, *bool) {
	if review {
		if c.Review != "" && c.Model != "" {
			return c.Review, thinkingFlag(c.ReviewThinking)
		}
		return c.Model, thinkingFlag(c.ReviewThinking)
	}
	return c.Model, thinkingFlag(c.Thinking)
}

func (s *server) getWorkspaceSettings(w http.ResponseWriter, r *http.Request, p principal) {
	if !p.Owner {
		writeError(w, 403, "Só o proprietário pode consultar a configuração de tradução.")
		return
	}
	c, err := s.modelSettings()
	if err != nil {
		dbError(w, err)
		return
	}
	w.Header().Set("Cache-Control", "private, no-store")
	writeJSON(w, 200, c)
}

// A saved credential may only be reused at its original endpoint.
func (s *server) connection(w http.ResponseWriter, in connectionInput) (modelSettings, bool) {
	c, err := s.modelSettings()
	if err != nil {
		dbError(w, err)
		return c, false
	}
	if in.BaseURL != "" {
		base := modelBaseURL(in.BaseURL)
		if base != c.BaseURL {
			c.key = ""
		}
		c.BaseURL = base
	}
	if c.BaseURL == "" {
		writeError(w, 400, "Indica o URL base HTTP ou HTTPS da API, sem credenciais, parâmetros ou fragmentos.")
		return c, false
	}
	if in.Key != "" {
		c.key = strings.TrimSpace(in.Key)
	}
	if c.key == "" || len(c.key) > 4096 || strings.IndexFunc(c.key, func(r rune) bool { return r < 33 || r > 126 }) >= 0 {
		writeError(w, 400, "Indica uma chave de API válida para este servidor.")
		return c, false
	}
	return c, true
}

func (s *server) setWorkspaceSettings(w http.ResponseWriter, r *http.Request, p principal) {
	if !p.Owner {
		writeError(w, 403, "Só o proprietário pode alterar a configuração de tradução.")
		return
	}
	var input struct {
		connectionInput
		Model          string `json:"model"`
		Review         string `json:"review_model"`
		Thinking       string `json:"thinking"`
		ReviewThinking string `json:"review_thinking"`
	}
	if decode(r, &input) != nil || input.BaseURL == "" || input.Model == "" ||
		!inSet(input.Thinking, "", "on", "off", "default") || !inSet(input.ReviewThinking, "", "on", "off", "default") {
		writeError(w, 400, "Confere a ligação e escolhe um modelo válido.")
		return
	}
	c, ok := s.connection(w, input.connectionInput)
	if !ok {
		return
	}
	d := modelDiagnostic{settings: c}
	models, err := d.models(r)
	if err != nil {
		writeError(w, 503, err.Error())
		return
	}
	if !slices.Contains(models, input.Model) || (input.Review != "" && !slices.Contains(models, input.Review)) {
		writeError(w, 400, "Modelo indisponível. Atualiza a lista e escolhe um modelo disponível.")
		return
	}
	if input.Thinking == "" {
		input.Thinking = c.Thinking
	}
	if input.ReviewThinking == "" {
		input.ReviewThinking = c.ReviewThinking
	}
	tx, err := s.db.Begin()
	if err != nil {
		dbError(w, err)
		return
	}
	defer tx.Rollback()
	values := map[string]string{
		"omlx_base_url": c.BaseURL, "omlx_api_key": c.key,
		"default_model": input.Model, "review_model": input.Review,
		"thinking": input.Thinking, "review_thinking": input.ReviewThinking,
	}
	for k, v := range values {
		if _, err = tx.Exec("INSERT INTO config(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", k, v); err != nil {
			dbError(w, err)
			return
		}
	}
	if err = tx.Commit(); err != nil {
		dbError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
