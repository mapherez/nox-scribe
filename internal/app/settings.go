package app

import (
	"net/http"
	"os"
	"strings"
)

func (s *server) jobModel(projectID string) (string, error) {
	var model string
	err := s.db.QueryRow(`SELECT COALESCE(NULLIF(model,''),(SELECT NULLIF(value,'') FROM config WHERE key='default_model'),?)
		FROM projects WHERE id=?`, os.Getenv("OMLX_DEFAULT_MODEL"), projectID).Scan(&model)
	return model, err
}

func (s *server) getWorkspaceSettings(w http.ResponseWriter, r *http.Request, p principal) {
	if !p.Owner {
		writeError(w, 403, "Só o proprietário pode consultar a configuração de tradução.")
		return
	}
	var model string
	if err := s.db.QueryRow("SELECT COALESCE((SELECT value FROM config WHERE key='default_model'),'')").Scan(&model); err != nil {
		dbError(w, err)
		return
	}
	writeJSON(w, 200, map[string]string{"model": model, "server_model": os.Getenv("OMLX_DEFAULT_MODEL")})
}

func (s *server) setWorkspaceSettings(w http.ResponseWriter, r *http.Request, p principal) {
	if !p.Owner {
		writeError(w, 403, "Só o proprietário pode alterar a configuração de tradução.")
		return
	}
	var input struct {
		Model *string `json:"model"`
	}
	if decode(r, &input) != nil || input.Model == nil || len(*input.Model) > 512 {
		writeError(w, 400, "Indica um modelo válido.")
		return
	}
	if _, err := s.db.Exec("INSERT INTO config(key,value) VALUES('default_model',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", strings.TrimSpace(*input.Model)); err != nil {
		dbError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
