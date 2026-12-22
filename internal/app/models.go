package app

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"os"
	"slices"
	"strings"
	"time"
)

// All requests are constructed here. The browser can choose a model, never a
// destination, credential, or prompt for the diagnostic.
type modelDiagnostic struct {
	API           bool   `json:"api"`
	Reachable     bool   `json:"reachable"`
	Authenticated bool   `json:"authenticated"`
	Available     bool   `json:"available"`
	Generation    bool   `json:"generation"`
	Message       string `json:"message"`
}

func (d *modelDiagnostic) call(r *http.Request, path string, payload any, result any) error {
	base := strings.TrimRight(env("OMLX_BASE_URL", "http://host.docker.internal:8000/v1"), "/")
	u, err := url.Parse(base)
	if err != nil || u.Scheme != "http" || !inSet(u.Hostname(), "host.docker.internal", "localhost", "127.0.0.1") || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return errors.New("Confere o endereço local do oMLX e o caminho /v1.")
	}
	key := os.Getenv("OMLX_API_KEY")
	if key == "" && u.Hostname() == "host.docker.internal" {
		return errors.New("Configura a chave local do oMLX.")
	}
	var body io.Reader
	method := "GET"
	if payload != nil {
		raw, _ := json.Marshal(payload)
		body = bytes.NewReader(raw)
		method = "POST"
	}
	req, err := http.NewRequestWithContext(r.Context(), method, base+path, body)
	if err != nil {
		return errors.New("Endereço do oMLX inválido.")
	}
	req.Header.Set("Content-Type", "application/json")
	if key != "" {
		req.Header.Set("Authorization", "Bearer "+key)
	}
	client := &http.Client{Timeout: 20 * time.Second, Transport: &http.Transport{Proxy: nil, DisableKeepAlives: true}, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	res, err := client.Do(req)
	if err != nil {
		return errors.New("Sem resposta do oMLX. Confirma se está ligado e verifica a porta.")
	}
	defer res.Body.Close()
	d.Reachable = true
	raw, err := io.ReadAll(io.LimitReader(res.Body, 1<<20))
	if res.StatusCode == 401 || res.StatusCode == 403 {
		d.Authenticated = false
		return errors.New("O oMLX recusou a chave. Confere OMLX_API_KEY.")
	}
	if res.StatusCode != 200 {
		msg := strings.ToLower(string(raw))
		switch {
		case strings.Contains(msg, "out of memory") || strings.Contains(msg, "insufficient memory"):
			return errors.New("Falta memória. Liberta memória ou escolhe um modelo menor.")
		case strings.Contains(msg, "context"):
			return errors.New("Aumenta a janela de contexto ou reduz o pedido.")
		case res.StatusCode >= 300 && res.StatusCode < 400:
			return errors.New("Redirecionamento recusado. Confere o endereço local.")
		default:
			return errors.New("Pedido recusado pelo oMLX. Confere o modelo e a configuração do servidor.")
		}
	}
	if err != nil || json.Unmarshal(raw, result) != nil {
		return errors.New("Resposta JSON inválida do oMLX. Confere a API /v1.")
	}
	d.Authenticated = true
	return nil
}

func (d *modelDiagnostic) models(r *http.Request) ([]string, error) {
	var result struct {
		Data []struct {
			ID string `json:"id"`
		} `json:"data"`
	}
	if err := d.call(r, "/models", nil, &result); err != nil {
		return nil, err
	}
	if result.Data == nil {
		return nil, errors.New("A resposta não inclui a lista de modelos.")
	}
	models := []string{}
	for _, entry := range result.Data {
		if entry.ID != "" {
			models = append(models, entry.ID)
		}
	}
	return models, nil
}
func (s *server) listModels(w http.ResponseWriter, r *http.Request, p principal) {
	var d modelDiagnostic
	models, err := d.models(r)
	if err != nil {
		writeError(w, 503, err.Error())
		return
	}
	writeJSON(w, 200, models)
}
func (s *server) testModel(w http.ResponseWriter, r *http.Request, p principal) {
	if !p.Owner {
		writeError(w, 403, "Apenas o proprietário pode testar a configuração.")
		return
	}
	var input struct {
		Model string `json:"model"`
	}
	if decode(r, &input) != nil || strings.TrimSpace(input.Model) == "" || len(input.Model) > 512 {
		writeError(w, 400, "Escolhe um modelo para testar.")
		return
	}
	d := modelDiagnostic{API: true}
	models, err := d.models(r)
	if err != nil {
		d.Message = err.Error()
	} else if !slices.Contains(models, input.Model) {
		d.Message = "Modelo indisponível. Escolhe um dos modelos carregados."
	} else {
		d.Available = true
		var answer struct {
			Choices []struct {
				Finish  string `json:"finish_reason"`
				Message struct {
					Content string
					Refusal string
				}
			}
		}
		payload := map[string]any{"model": input.Model, "stream": false, "max_tokens": 64, "messages": []map[string]string{{"role": "user", "content": "Responde apenas OK."}}}
		if err = d.call(r, "/chat/completions", payload, &answer); err != nil {
			d.Message = err.Error()
		} else if len(answer.Choices) == 0 || answer.Choices[0].Message.Refusal != "" || answer.Choices[0].Finish != "stop" || strings.TrimSpace(answer.Choices[0].Message.Content) == "" {
			d.Message = "Geração recusada, interrompida ou vazia. Confere os limites do modelo."
		} else {
			d.Generation = true
			d.Message = "O modelo respondeu ao pedido de teste."
		}
	}
	writeJSON(w, 200, d)
}
