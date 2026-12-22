package app

import (
	"net/http"
	"os"
	"strings"
)

func (s *server) jobModel(projectID string) (string, error) {
	return s.modelFor(projectID, false)
}

func (s *server) modelFor(projectID string, review bool) (string, error) {
	var model string
	err := s.db.QueryRow(`SELECT COALESCE(CASE WHEN ? THEN NULLIF(review_model,'') END,NULLIF(model,''),
 (SELECT NULLIF(value,'') FROM config WHERE key='review_model' AND ?),
 (SELECT NULLIF(value,'') FROM config WHERE key='default_model'),?) FROM projects WHERE id=?`, review, review, os.Getenv("OMLX_DEFAULT_MODEL"), projectID).Scan(&model)
	return model, err
}

func (s *server) getWorkspaceSettings(w http.ResponseWriter, r *http.Request, p principal) {
	if !p.Owner {
		writeError(w, 403, "Só o proprietário pode consultar a configuração de tradução.")
		return
	}
	var model, review string
	if err := s.db.QueryRow("SELECT COALESCE((SELECT value FROM config WHERE key='default_model'),''),COALESCE((SELECT value FROM config WHERE key='review_model'),'')").Scan(&model, &review); err != nil {
		dbError(w, err)
		return
	}
	writeJSON(w, 200, map[string]string{"model": model, "review_model": review, "server_model": os.Getenv("OMLX_DEFAULT_MODEL")})
}

func (s *server) setWorkspaceSettings(w http.ResponseWriter, r *http.Request, p principal) {
	if !p.Owner {
		writeError(w, 403, "Só o proprietário pode alterar a configuração de tradução.")
		return
	}
	var input struct {
		Model  *string `json:"model"`
		Review *string `json:"review_model"`
	}
	if decode(r, &input) != nil || input.Model == nil || len(*input.Model) > 512 || (input.Review != nil && len(*input.Review) > 512) {
		writeError(w, 400, "Indica um modelo válido.")
		return
	}
	tx, err := s.db.Begin()
	if err != nil {
		dbError(w, err)
		return
	}
	defer tx.Rollback()
	for key, v := range map[string]*string{"default_model": input.Model, "review_model": input.Review} {
		if v == nil {
			continue
		}
		if _, err = tx.Exec("INSERT INTO config(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", key, strings.TrimSpace(*v)); err != nil {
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
