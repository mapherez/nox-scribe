package app

import (
	"encoding/json"
	"fmt"
	"net/http"
	"path/filepath"
	"regexp"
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
	var blocks []block
	if err := json.Unmarshal([]byte(raw), &blocks); err != nil {
		return editorialProgress{}, err
	}
	return blockProgress(blocks), nil
}

func blockProgress(blocks []block) editorialProgress {
	var p editorialProgress
	for _, b := range blocks {
		if !editableBlock(b) {
			continue
		}
		p.Total++
		meta, _ := b.Meta.(map[string]any)
		format, _ := meta["kind"].(string)
		present := strings.TrimSpace(plainTarget(b.Target, format)) != ""
		if present {
			p.Translated++
		}
		if b.Status == "approved" && present {
			p.Approved++
		}
		if s, ok := b.Suggestion.(map[string]any); ok && b.Status != "approved" && b.Status != "rejected" {
			if proposed, _ := s["proposed"].(string); strings.TrimSpace(proposed) != "" {
				p.Suggestions++
			}
		}
	}
	return p
}

type documentSection struct {
	ID     string `json:"id"`
	LastID string `json:"last_id"`
	Title  string `json:"title"`
	Index  int    `json:"index"`
	End    int    `json:"end"`
}

var markdownHeading = regexp.MustCompile(`^[ \t]*#{1,6}[ \t]+`)

func segmentRange(segments []block, firstID, lastID string) *documentSection {
	first := -1
	for i, b := range segments {
		if b.ID == firstID {
			first = i
		}
		if b.ID == lastID && first >= 0 {
			title := fmt.Sprintf("Segmentos %d–%d", first+1, i+1)
			if first == i {
				title = fmt.Sprintf("Segmento %d", i+1)
			}
			return &documentSection{ID: firstID, LastID: lastID, Title: title, Index: first, End: i + 1}
		}
	}
	return nil
}

// Indices refer to editable segments, so protected code and separators never count as work.
func documentOutline(blocks []block) ([]block, []documentSection) {
	var segments []block
	var sections []documentSection
	for _, b := range blocks {
		if !editableBlock(b) {
			continue
		}
		meta, _ := b.Meta.(map[string]any)
		prefix, _ := meta["prefix"].(string)
		if meta["heading"] == true || markdownHeading.MatchString(prefix) {
			title := strings.TrimSpace(markdownHeading.ReplaceAllString(b.Source, ""))
			sections = append(sections, documentSection{ID: b.ID, Title: title, Index: len(segments)})
		}
		segments = append(segments, b)
	}
	if len(sections) == 0 {
		for i := 0; i < len(segments); i += 20 {
			title := "Início do documento"
			if len(segments) > 20 {
				title = fmt.Sprintf("Segmentos %d–%d", i+1, min(i+20, len(segments)))
			}
			sections = append(sections, documentSection{ID: segments[i].ID, Title: title, Index: i})
		}
	} else if sections[0].Index > 0 {
		sections = append([]documentSection{{ID: segments[0].ID, Title: "Início do documento"}}, sections...)
	}
	for i := range sections {
		end := len(segments)
		if i+1 < len(sections) {
			end = sections[i+1].Index
		}
		sections[i].End = end
		sections[i].LastID = segments[end-1].ID
	}
	return segments, sections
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
	const columns = "SELECT id,source,target,mode,name,glossary_id,version,alternatives,ambiguous FROM "
	query := columns + "project_rules WHERE project_id=?"
	args := []any{id}
	if doc := r.URL.Query().Get("document"); doc != "" {
		query = columns + "document_rules WHERE project_id=? AND document_id=?"
		args = append(args, doc)
	}
	rows, err := s.db.Query(query+" ORDER BY source,name", args...)
	if err != nil {
		dbError(w, err)
		return
	}
	defer rows.Close()
	terms := []map[string]any{}
	for rows.Next() {
		var term, src, dst, mode, name, g, alt string
		var version int
		var ambiguous bool
		if err := rows.Scan(&term, &src, &dst, &mode, &name, &g, &version, &alt, &ambiguous); err != nil {
			dbError(w, err)
			return
		}
		var alternatives []string
		json.Unmarshal([]byte(alt), &alternatives)
		terms = append(terms, map[string]any{"glossary_id": g, "alternatives": alternatives, "version": version, "ambiguous": ambiguous, "id": term, "source": src, "target": dst, "mode": mode, "name": name})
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
	if s.db.QueryRow("SELECT source FROM live_glossary_terms WHERE id=? AND glossary_id=?", r.PathValue("term"), glossary).Scan(&source) != nil {
		writeError(w, 404, "Termo indisponível.")
		return
	}
	query := `SELECT d.name,d.blocks FROM live_documents d JOIN project_glossaries g ON g.project_id=d.project_id WHERE g.glossary_id=?`
	args := []any{glossary}
	if !p.Owner {
		query += " AND d.project_id IN (SELECT project_id FROM members WHERE subject=? OR (subject='' AND email=?))"
		args = append(args, p.Subject, p.Email)
	}
	rows, err := s.db.QueryContext(r.Context(), query+" ORDER BY d.created DESC,d.seq DESC", args...)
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
