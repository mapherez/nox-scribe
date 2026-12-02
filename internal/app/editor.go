package app

import (
	"encoding/json"
	"net/http"
	"path/filepath"
	"strings"
	"unicode"
)

type editorialProgress struct {
	Total       int `json:"total"`
	Translated  int `json:"translated"`
	Approved    int `json:"approved"`
	Suggestions int `json:"suggestions"`
}

func editableBlock(b block) bool {
	meta, _ := b.Meta.(map[string]any)
	return strings.TrimSpace(b.Source) != "" && b.Status != "protected" && meta["kind"] != "code" && meta["kind"] != "separator"
}

func countSegments(raw string) (editorialProgress, error) {
	var p editorialProgress
	var blocks []block
	if err := json.Unmarshal([]byte(raw), &blocks); err != nil {
		return p, err
	}
	for _, b := range blocks {
		if !editableBlock(b) {
			continue
		}
		p.Total++
		if strings.TrimSpace(b.Target) != "" {
			p.Translated++
		}
		if b.Status == "approved" && strings.TrimSpace(b.Target) != "" {
			p.Approved++
		}
		if s, ok := b.Suggestion.(map[string]any); ok && b.Status != "approved" && b.Status != "rejected" {
			if proposed, _ := s["proposed"].(string); strings.TrimSpace(proposed) != "" {
				p.Suggestions++
			}
		}
	}
	return p, nil
}

func exportFilename(path, title, lang, format string) string {
	// New exports have a directory per version. Old flat paths only contain internal IDs.
	if filepath.Base(filepath.Dir(path)) != "files" {
		return filepath.Base(path)
	}
	safe := func(v string) string {
		return strings.Trim(strings.Map(func(r rune) rune {
			if unicode.IsLetter(r) || unicode.IsDigit(r) || r == '_' || r == '-' {
				return r
			}
			return '-'
		}, v), "-")
	}
	return safe(title) + "_" + safe(lang) + "." + format
}

// Project readers may consult attached terminology without gaining access to edit a collection.
func (s *server) projectTerms(w http.ResponseWriter, r *http.Request, p principal) {
	id := r.PathValue("project")
	if !s.requireProject(w, p, id, false) {
		return
	}
	rows, err := s.db.Query(`SELECT t.id,t.source,t.target,t.mode,g.name FROM glossary_terms t JOIN project_glossaries a ON a.glossary_id=t.glossary_id JOIN glossaries g ON g.id=t.glossary_id WHERE a.project_id=? ORDER BY t.source,g.name`, id)
	if err != nil {
		dbError(w, err)
		return
	}
	defer rows.Close()
	terms := []map[string]string{}
	for rows.Next() {
		var term, src, dst, mode, name string
		if err := rows.Scan(&term, &src, &dst, &mode, &name); err != nil {
			dbError(w, err)
			return
		}
		terms = append(terms, map[string]string{"id": term, "source": src, "target": dst, "mode": mode, "name": name})
	}
	if err := rows.Err(); err != nil {
		dbError(w, err)
		return
	}
	writeJSON(w, 200, terms)
}

// A shared glossary must never reveal an example from a project the caller cannot open.
func (s *server) termExample(w http.ResponseWriter, r *http.Request, p principal) {
	glossary := r.PathValue("glossary")
	if !s.ownsGlossary(p, glossary) {
		writeError(w, 404, "glossary unavailable")
		return
	}
	var source string
	if s.db.QueryRow("SELECT source FROM glossary_terms WHERE id=? AND glossary_id=?", r.PathValue("term"), glossary).Scan(&source) != nil {
		writeError(w, 404, "Termo indisponível.")
		return
	}
	query := `SELECT d.name,d.blocks FROM documents d JOIN project_glossaries g ON g.project_id=d.project_id WHERE g.glossary_id=?`
	args := []any{glossary}
	if !p.Owner {
		query += " AND d.project_id IN (SELECT project_id FROM members WHERE subject=? OR (subject='' AND email=?))"
		args = append(args, p.Subject, p.Email)
	}
	rows, err := s.db.QueryContext(r.Context(), query+" ORDER BY d.created DESC,d.rowid DESC", args...)
	if err != nil {
		dbError(w, err)
		return
	}
	defer rows.Close()
	term := strings.ToLower(source)
	for rows.Next() {
		var title, raw string
		if err = rows.Scan(&title, &raw); err != nil {
			dbError(w, err)
			return
		}
		var blocks []block
		if err = json.Unmarshal([]byte(raw), &blocks); err != nil {
			dbError(w, err)
			return
		}
		number := 0
		for _, b := range blocks {
			if !editableBlock(b) {
				continue
			}
			number++
			if strings.TrimSpace(b.Target) != "" && strings.Contains(strings.ToLower(b.Source), term) {
				writeJSON(w, 200, map[string]any{"document": title, "number": number, "source": b.Source, "target": b.Target})
				return
			}
		}
	}
	if err = rows.Err(); err != nil {
		dbError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
