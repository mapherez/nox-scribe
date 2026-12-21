package app

import (
	"encoding/json"
	"net/http"
	"strings"
)

type blocker struct {
	Code    string `json:"code"`
	BlockID string `json:"block_id,omitempty"`
	Action  string `json:"action"`
	Message string `json:"message"`
}

func conflict(w http.ResponseWriter, reasons []blocker) {
	writeJSON(w, 409, map[string]any{"error": reasons[0].Message, "blockers": reasons})
}

func integrity(code string) bool { return inSet(code, "empty", "structure", "placeholder", "anchor") }

func checkedQA(b block, format string, terms []termRule) []map[string]any {
	issues := checkText(b.Source, b.Target, format, terms)
	if meta, ok := b.Meta.(map[string]any); ok {
		original, _ := meta["rich_source"].(string)
		if format == "docx" && (strings.Count(original, "<b>") != strings.Count(b.Target, "<b>") || strings.Count(original, "<i>") != strings.Count(b.Target, "<i>")) {
			issues = append(issues, map[string]any{"type": "formatting", "message": "A ênfase do original pode não ter sido preservada."})
		}
	}
	old, _ := b.QA.([]any)
	for _, issue := range issues {
		code := issue["type"].(string)
		if integrity(code) {
			continue
		}
		for _, item := range old {
			q, _ := item.(map[string]any)
			if q["id"] == issue["id"] && q["id"] != nil && q["dismissed"] == true && q["actor"] != nil && q["reason"] != nil {
				for _, key := range []string{"dismissed", "reason", "actor", "decided_at"} {
					issue[key] = q[key]
				}
				break
			}
		}
	}
	return issues
}

func risks(b block, issues []map[string]any, action string) []blocker {
	var out []blocker
	for _, issue := range issues {
		code := issue["type"].(string)
		if action == "draft" && !inSet(code, "empty", "structure", "anchor") {
			continue
		}
		if action == "apply" && !integrity(code) {
			continue
		}
		if !integrity(code) && (issue["dismissed"] == true || issue["severity"] == "minor" || code == "formatting") {
			continue
		}
		todo := "correct"
		if !integrity(code) {
			todo = "justify"
		}
		out = append(out, blocker{code, b.ID, todo, issue["message"].(string)})
	}
	if action == "final" && b.Status != "approved" {
		out = append(out, blocker{"unapproved", b.ID, "approve", "Falta aprovação humana."})
	}
	if action == "final" || action == "approve" {
		suggestion, _ := b.Suggestion.(map[string]any)
		if suggestion["severity"] == "major" || suggestion["severity"] == "critical" {
			out = append(out, blocker{"review", b.ID, "review", "Decide a proposta grave antes de aprovar."})
		}
	}
	return out
}

func (s *server) confirmLanguages(w http.ResponseWriter, r *http.Request, p principal) {
	id := r.PathValue("document")
	project, err := s.projectForDocument(id)
	if err != nil {
		writeError(w, 404, "Documento indisponível.")
		return
	}
	if !s.requireProject(w, p, project, true) {
		return
	}
	var input struct {
		Source   string `json:"source_lang"`
		Target   string `json:"target_lang"`
		Revision int64  `json:"revision"`
	}
	if decode(r, &input) != nil || !languageCode.MatchString(input.Source) || !languageCode.MatchString(input.Target) {
		writeError(w, 400, "Indica códigos de língua válidos.")
		return
	}
	tx, err := s.db.Begin()
	if err != nil {
		dbError(w, err)
		return
	}
	defer tx.Rollback()
	result, err := tx.Exec("UPDATE documents SET source_lang=?, target_lang=?,pair_reason='' WHERE id=? AND pair_reason<>'' AND revision=? AND id IN (SELECT id FROM live_documents)", input.Source, input.Target, id, input.Revision)
	if err != nil {
		dbError(w, err)
		return
	}
	if n, _ := result.RowsAffected(); n == 0 {
		writeError(w, 409, "O documento mudou. Confirma novamente as línguas.")
		return
	}
	pair, _ := json.Marshal([]string{input.Source, input.Target})
	if _, err = tx.Exec("INSERT INTO changes(document_id,block_id,actor,action,before_text,after_text,created) VALUES(?,'',?,'confirm_languages','',?,unixepoch())", id, p.Subject, string(pair)); err == nil {
		err = tx.Commit()
	}
	if err != nil {
		dbError(w, err)
		return
	}
	w.WriteHeader(204)
}
