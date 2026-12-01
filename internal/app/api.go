package app

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"
)

type project struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	Kind       string `json:"kind"`
	Context    string `json:"context"`
	Tone       string `json:"tone"`
	Audience   string `json:"audience"`
	SourceLang string `json:"source_lang"`
	TargetLang string `json:"target_lang"`
	Model      string `json:"model"`
	Role       string `json:"role,omitempty"`
}
type block struct {
	ID         string `json:"id"`
	Source     string `json:"source"`
	Target     string `json:"target"`
	Status     string `json:"status"`
	Suggestion any    `json:"suggestion,omitempty"`
	QA         any    `json:"qa,omitempty"`
	Memory     any    `json:"memory,omitempty"`
	Meta       any    `json:"meta,omitempty"`
}
type document struct {
	ID        string   `json:"id"`
	ProjectID string   `json:"project_id"`
	Name      string   `json:"name"`
	Format    string   `json:"format"`
	Mode      string   `json:"mode"`
	Status    string   `json:"status"`
	Blocks    []block  `json:"blocks,omitempty"`
	Warnings  []string `json:"warnings"`
}
type job struct {
	ID         string `json:"id"`
	DocumentID string `json:"document_id"`
	Kind       string `json:"kind"`
	Status     string `json:"status"`
	Progress   int    `json:"progress"`
	Total      int    `json:"total"`
	Error      string `json:"error"`
	Model      string `json:"model"`
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}
func writeError(w http.ResponseWriter, status int, message string) {
	writeJSON(w, status, map[string]string{"error": message})
}
func decode(r *http.Request, v any) error {
	return json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(v)
}
func dbError(w http.ResponseWriter, e error) {
	log.Printf("storage error: %v", e)
	writeError(w, 500, "internal storage error")
}
func inSet(v string, items ...string) bool {
	for _, x := range items {
		if v == x {
			return true
		}
	}
	return false
}

func (s *server) role(p principal, projectID string) (string, error) {
	var exists int
	if err := s.db.QueryRow("SELECT 1 FROM projects WHERE id=?", projectID).Scan(&exists); err != nil {
		return "", err
	}
	if p.Owner {
		return "owner", nil
	}
	var role string
	err := s.db.QueryRow("SELECT role FROM members WHERE project_id=? AND (subject=? OR (subject='' AND email=?)) LIMIT 1", projectID, p.Subject, p.Email).Scan(&role)
	if err != nil {
		return "", err
	}
	_, _ = s.db.Exec("UPDATE members SET subject=? WHERE project_id=? AND email=? AND subject=''", p.Subject, projectID, p.Email)
	return role, nil
}
func (s *server) requireProject(w http.ResponseWriter, p principal, id string, edit bool) bool {
	role, err := s.role(p, id)
	if err != nil {
		writeError(w, 404, "project unavailable")
		return false
	}
	if edit && role == "reader" {
		writeError(w, 403, "read-only project")
		return false
	}
	return true
}
func (s *server) projectForDocument(id string) (string, error) {
	var projectID string
	err := s.db.QueryRow("SELECT project_id FROM documents WHERE id=?", id).Scan(&projectID)
	return projectID, err
}

func (s *server) routes() http.Handler {
	m := http.NewServeMux()
	m.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) { writeJSON(w, 200, map[string]string{"status": "ok"}) })
	m.HandleFunc("GET /auth/nox/start", s.loginStart)
	m.HandleFunc("GET /auth/nox/callback", s.loginCallback)
	m.HandleFunc("GET /api/me", s.protected(func(w http.ResponseWriter, r *http.Request, p principal) { writeJSON(w, 200, p) }))
	m.HandleFunc("GET /api/models", s.protected(s.listModels))
	m.HandleFunc("POST /api/logout", s.protected(s.logout))
	m.HandleFunc("GET /api/projects", s.protected(s.listProjects))
	m.HandleFunc("POST /api/projects", s.protected(s.createProject))
	m.HandleFunc("GET /api/projects/{project}", s.protected(s.getProject))
	m.HandleFunc("PATCH /api/projects/{project}", s.protected(s.updateProject))
	m.HandleFunc("GET /api/projects/{project}/members", s.protected(s.listMembers))
	m.HandleFunc("PUT /api/projects/{project}/members/{email}", s.protected(s.setMember))
	m.HandleFunc("DELETE /api/projects/{project}/members/{email}", s.protected(s.removeMember))
	m.HandleFunc("GET /api/projects/{project}/documents", s.protected(s.listDocuments))
	m.HandleFunc("POST /api/projects/{project}/documents", s.protected(s.createDocument))
	m.HandleFunc("GET /api/documents/{document}", s.protected(s.getDocument))
	m.HandleFunc("POST /api/documents/{document}/confirm", s.protected(s.confirmDocument))
	m.HandleFunc("PATCH /api/documents/{document}/blocks/{block}", s.protected(s.updateBlock))
	m.HandleFunc("GET /api/documents/{document}/history", s.protected(s.history))
	m.HandleFunc("POST /api/documents/{document}/jobs", s.protected(s.createJob))
	m.HandleFunc("GET /api/documents/{document}/jobs", s.protected(s.listJobs))
	m.HandleFunc("POST /api/jobs/{job}/cancel", s.protected(s.cancelJob))
	m.HandleFunc("GET /api/documents/{document}/exports", s.protected(s.listExports))
	m.HandleFunc("GET /api/exports/{export}", s.protected(s.downloadExport))
	m.HandleFunc("GET /api/glossaries", s.protected(s.listGlossaries))
	m.HandleFunc("POST /api/glossaries", s.protected(s.createGlossary))
	m.HandleFunc("GET /api/glossaries/{glossary}/terms", s.protected(s.listTerms))
	m.HandleFunc("POST /api/glossaries/{glossary}/terms", s.protected(s.addTerm))
	m.HandleFunc("DELETE /api/glossaries/{glossary}/terms/{term}", s.protected(s.deleteTerm))
	m.HandleFunc("GET /api/memories", s.protected(s.listMemories))
	m.HandleFunc("POST /api/memories", s.protected(s.createMemory))
	m.HandleFunc("GET /api/memories/{memory}/entries", s.protected(s.listMemoryEntries))
	m.HandleFunc("POST /api/memories/{memory}/entries", s.protected(s.addMemoryEntry))
	m.HandleFunc("PUT /api/projects/{project}/glossaries/{glossary}", s.protected(s.attachGlossary))
	m.HandleFunc("DELETE /api/projects/{project}/glossaries/{glossary}", s.protected(s.detachGlossary))
	m.HandleFunc("PUT /api/projects/{project}/memories/{memory}", s.protected(s.attachMemory))
	m.HandleFunc("DELETE /api/projects/{project}/memories/{memory}", s.protected(s.detachMemory))
	m.HandleFunc("GET /api/projects/{project}/resources", s.protected(s.projectResources))
	m.Handle("/", staticHandler())
	return m
}

func (s *server) listProjects(w http.ResponseWriter, r *http.Request, p principal) {
	query := `SELECT id,name,kind,context,tone,audience,source_lang,target_lang,model FROM projects WHERE id IN (SELECT project_id FROM members WHERE subject=? OR (subject='' AND email=?)) ORDER BY created DESC`
	args := []any{p.Subject, p.Email}
	if p.Owner {
		query = `SELECT id,name,kind,context,tone,audience,source_lang,target_lang,model FROM projects ORDER BY created DESC`
		args = nil
	}
	rows, err := s.db.Query(query, args...)
	if err != nil {
		dbError(w, err)
		return
	}
	out := []project{}
	for rows.Next() {
		var x project
		if err = rows.Scan(&x.ID, &x.Name, &x.Kind, &x.Context, &x.Tone, &x.Audience, &x.SourceLang, &x.TargetLang, &x.Model); err != nil {
			rows.Close()
			dbError(w, err)
			return
		}
		out = append(out, x)
	}
	rows.Close()
	for i := range out {
		out[i].Role, _ = s.role(p, out[i].ID)
	}
	writeJSON(w, 200, out)
}
func (s *server) createProject(w http.ResponseWriter, r *http.Request, p principal) {
	if !p.Owner {
		writeError(w, 403, "owner only")
		return
	}
	var x project
	if err := decode(r, &x); err != nil {
		writeError(w, 400, "invalid project")
		return
	}
	x.Name = strings.TrimSpace(x.Name)
	if x.Name == "" || x.SourceLang == "" || x.TargetLang == "" || !inSet(x.Kind, "general", "literary", "marketing", "scientific", "technical") {
		writeError(w, 400, "name, languages and valid kind required")
		return
	}
	x.ID = randomHex(16)
	now := time.Now().Unix()
	tx, err := s.db.Begin()
	if err != nil {
		dbError(w, err)
		return
	}
	defer tx.Rollback()
	_, err = tx.Exec(`INSERT INTO projects(id,name,kind,context,tone,audience,source_lang,target_lang,model,created) VALUES(?,?,?,?,?,?,?,?,?,?)`, x.ID, x.Name, x.Kind, x.Context, x.Tone, x.Audience, x.SourceLang, x.TargetLang, x.Model, now)
	if err != nil {
		dbError(w, err)
		return
	}
	_, err = tx.Exec("INSERT INTO memories(id,name,owner_subject,created) VALUES(?,?,?,?)", "project-"+x.ID, x.Name+" — projeto", p.Subject, now)
	if err == nil {
		_, err = tx.Exec("INSERT INTO project_memories(project_id,memory_id) VALUES(?,?)", x.ID, "project-"+x.ID)
	}
	if err == nil {
		_, err = tx.Exec("INSERT INTO glossaries(id,name,owner_subject,created) VALUES(?,?,?,?)", "project-"+x.ID, x.Name+" — termos", p.Subject, now)
	}
	if err == nil {
		_, err = tx.Exec("INSERT INTO project_glossaries(project_id,glossary_id) VALUES(?,?)", x.ID, "project-"+x.ID)
	}
	if err != nil {
		dbError(w, err)
		return
	}
	if err = tx.Commit(); err != nil {
		dbError(w, err)
		return
	}
	x.Role = "owner"
	writeJSON(w, 201, x)
}
func (s *server) getProject(w http.ResponseWriter, r *http.Request, p principal) {
	id := r.PathValue("project")
	if !s.requireProject(w, p, id, false) {
		return
	}
	var x project
	err := s.db.QueryRow(`SELECT id,name,kind,context,tone,audience,source_lang,target_lang,model FROM projects WHERE id=?`, id).Scan(&x.ID, &x.Name, &x.Kind, &x.Context, &x.Tone, &x.Audience, &x.SourceLang, &x.TargetLang, &x.Model)
	if err != nil {
		dbError(w, err)
		return
	}
	x.Role, _ = s.role(p, id)
	writeJSON(w, 200, x)
}
func (s *server) updateProject(w http.ResponseWriter, r *http.Request, p principal) {
	id := r.PathValue("project")
	if !p.Owner {
		writeError(w, 403, "owner only")
		return
	}
	if !s.requireProject(w, p, id, true) {
		return
	}
	var x project
	if err := decode(r, &x); err != nil {
		writeError(w, 400, "invalid project")
		return
	}
	if strings.TrimSpace(x.Name) == "" || x.SourceLang == "" || x.TargetLang == "" || !inSet(x.Kind, "general", "literary", "marketing", "scientific", "technical") {
		writeError(w, 400, "invalid project fields")
		return
	}
	_, err := s.db.Exec(`UPDATE projects SET name=?,kind=?,context=?,tone=?,audience=?,source_lang=?,target_lang=?,model=? WHERE id=?`, x.Name, x.Kind, x.Context, x.Tone, x.Audience, x.SourceLang, x.TargetLang, x.Model, id)
	if err != nil {
		dbError(w, err)
		return
	}
	s.db.Exec("UPDATE glossaries SET name=? WHERE id=?", x.Name+" — termos", "project-"+id)
	s.db.Exec("UPDATE memories SET name=? WHERE id=?", x.Name+" — projeto", "project-"+id)
	x.ID = id
	x.Role = "owner"
	writeJSON(w, 200, x)
}

func (s *server) listMembers(w http.ResponseWriter, r *http.Request, p principal) {
	id := r.PathValue("project")
	if !s.requireProject(w, p, id, false) {
		return
	}
	rows, err := s.db.Query("SELECT email,role FROM members WHERE project_id=? ORDER BY email", id)
	if err != nil {
		dbError(w, err)
		return
	}
	defer rows.Close()
	out := []map[string]string{}
	for rows.Next() {
		var email, role string
		if rows.Scan(&email, &role) == nil {
			out = append(out, map[string]string{"email": email, "role": role})
		}
	}
	writeJSON(w, 200, out)
}
func (s *server) setMember(w http.ResponseWriter, r *http.Request, p principal) {
	if !p.Owner {
		writeError(w, 403, "owner only")
		return
	}
	id := r.PathValue("project")
	if !s.requireProject(w, p, id, true) {
		return
	}
	email := strings.ToLower(strings.TrimSpace(r.PathValue("email")))
	if !strings.Contains(email, "@") || email == s.ownerEmail {
		writeError(w, 400, "invalid collaborator email")
		return
	}
	var input struct {
		Role string `json:"role"`
	}
	if decode(r, &input) != nil || !inSet(input.Role, "editor", "reader") {
		writeError(w, 400, "role must be editor or reader")
		return
	}
	_, err := s.db.Exec("INSERT INTO members(project_id,email,role) VALUES(?,?,?) ON CONFLICT(project_id,email) DO UPDATE SET role=excluded.role", id, email, input.Role)
	if err != nil {
		dbError(w, err)
		return
	}
	writeJSON(w, 200, map[string]string{"email": email, "role": input.Role})
}
func (s *server) removeMember(w http.ResponseWriter, r *http.Request, p principal) {
	if !p.Owner {
		writeError(w, 403, "owner only")
		return
	}
	id := r.PathValue("project")
	if !s.requireProject(w, p, id, true) {
		return
	}
	s.db.Exec("DELETE FROM members WHERE project_id=? AND email=?", id, strings.ToLower(r.PathValue("email")))
	w.WriteHeader(204)
}

func (s *server) listDocuments(w http.ResponseWriter, r *http.Request, p principal) {
	id := r.PathValue("project")
	if !s.requireProject(w, p, id, false) {
		return
	}
	rows, err := s.db.Query("SELECT id,project_id,name,format,mode,status FROM documents WHERE project_id=? ORDER BY created DESC", id)
	if err != nil {
		dbError(w, err)
		return
	}
	defer rows.Close()
	out := []document{}
	for rows.Next() {
		var x document
		if rows.Scan(&x.ID, &x.ProjectID, &x.Name, &x.Format, &x.Mode, &x.Status) == nil {
			out = append(out, x)
		}
	}
	writeJSON(w, 200, out)
}
func saveUpload(r *http.Request, key, path string) (bool, error) {
	f, _, err := r.FormFile(key)
	if errors.Is(err, http.ErrMissingFile) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	defer f.Close()
	out, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return false, err
	}
	defer out.Close()
	n, err := io.Copy(out, io.LimitReader(f, (26<<20)+1))
	if err != nil {
		return false, err
	}
	if n > 26<<20 {
		os.Remove(path)
		return false, errors.New("file exceeds 26 MiB")
	}
	return true, nil
}
func (s *server) createDocument(w http.ResponseWriter, r *http.Request, p principal) {
	projectID := r.PathValue("project")
	if !s.requireProject(w, p, projectID, true) {
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 50<<20)
	if err := r.ParseMultipartForm(2 << 20); err != nil {
		writeError(w, 400, "invalid upload or file too large")
		return
	}
	format := strings.ToLower(r.FormValue("format"))
	mode := r.FormValue("mode")
	if !inSet(format, "txt", "md", "docx") || !inSet(mode, "translation", "review") {
		writeError(w, 400, "unsupported format or mode")
		return
	}
	if format == "docx" {
		file, _, err := r.FormFile("source_file")
		if err != nil {
			writeError(w, 400, "DOCX requires an original file")
			return
		}
		file.Close()
		if mode == "review" {
			file, _, err = r.FormFile("target_file")
			if err != nil {
				writeError(w, 400, "DOCX review requires a translated file")
				return
			}
			file.Close()
		}
	}
	name := strings.TrimSpace(r.FormValue("name"))
	if name == "" {
		name = "Novo documento"
	}
	id := randomHex(16)
	source := filepath.Join(s.dataDir, "files", id+".source."+format)
	target := filepath.Join(s.dataDir, "files", id+".target."+format)
	committed := false
	defer func() {
		if !committed {
			os.Remove(source)
			os.Remove(target)
		}
	}()
	provided, err := saveUpload(r, "source_file", source)
	if err != nil {
		writeError(w, 400, "cannot save source file")
		return
	}
	if !provided {
		if err = os.WriteFile(source, []byte(r.FormValue("source_text")), 0600); err != nil {
			dbError(w, err)
			return
		}
	}
	if mode == "review" {
		provided, err = saveUpload(r, "target_file", target)
		if err != nil {
			writeError(w, 400, "cannot save translation file")
			return
		}
		if !provided {
			if err = os.WriteFile(target, []byte(r.FormValue("target_text")), 0600); err != nil {
				dbError(w, err)
				return
			}
		}
	} else {
		target = ""
	}
	now := time.Now().Unix()
	tx, err := s.db.Begin()
	if err != nil {
		dbError(w, err)
		return
	}
	defer tx.Rollback()
	_, err = tx.Exec(`INSERT INTO documents(id,project_id,name,format,mode,source_file,target_file,created) VALUES(?,?,?,?,?,?,?,?)`, id, projectID, name, format, mode, source, target, now)
	if err != nil {
		dbError(w, err)
		return
	}
	jobID := randomHex(16)
	_, err = tx.Exec(`INSERT INTO jobs(id,project_id,document_id,kind,created,updated) VALUES(?,?,?,'import',?,?)`, jobID, projectID, id, now, now)
	if err != nil {
		dbError(w, err)
		return
	}
	if err = tx.Commit(); err != nil {
		dbError(w, err)
		return
	}
	committed = true
	writeJSON(w, 201, map[string]string{"id": id, "job_id": jobID})
}
func (s *server) getDocument(w http.ResponseWriter, r *http.Request, p principal) {
	id := r.PathValue("document")
	projectID, err := s.projectForDocument(id)
	if err != nil {
		writeError(w, 404, "document unavailable")
		return
	}
	if !s.requireProject(w, p, projectID, false) {
		return
	}
	var x document
	var raw, warnings string
	err = s.db.QueryRow("SELECT id,project_id,name,format,mode,status,blocks,warnings FROM documents WHERE id=?", id).Scan(&x.ID, &x.ProjectID, &x.Name, &x.Format, &x.Mode, &x.Status, &raw, &warnings)
	if err != nil {
		dbError(w, err)
		return
	}
	_ = json.Unmarshal([]byte(raw), &x.Blocks)
	_ = json.Unmarshal([]byte(warnings), &x.Warnings)
	writeJSON(w, 200, x)
}
func (s *server) confirmDocument(w http.ResponseWriter, r *http.Request, p principal) {
	id := r.PathValue("document")
	projectID, err := s.projectForDocument(id)
	if err != nil {
		writeError(w, 404, "document unavailable")
		return
	}
	if !s.requireProject(w, p, projectID, true) {
		return
	}
	result, err := s.db.Exec("UPDATE documents SET status='ready' WHERE id=? AND status='needs_confirmation'", id)
	if err != nil {
		dbError(w, err)
		return
	}
	n, _ := result.RowsAffected()
	if n == 0 {
		writeError(w, 409, "document does not need confirmation")
		return
	}
	w.WriteHeader(204)
}

func (s *server) updateBlock(w http.ResponseWriter, r *http.Request, p principal) {
	id := r.PathValue("document")
	projectID, err := s.projectForDocument(id)
	if err != nil {
		writeError(w, 404, "document unavailable")
		return
	}
	if !s.requireProject(w, p, projectID, true) {
		return
	}
	var input struct {
		Target  string `json:"target"`
		Action  string `json:"action"`
		QAIndex int    `json:"qa_index"`
		Reason  string `json:"reason"`
	}
	if decode(r, &input) != nil || !inSet(input.Action, "edit", "approve", "reject_suggestion", "accept_suggestion", "dismiss_qa") {
		writeError(w, 400, "invalid block action")
		return
	}
	var raw string
	if err = s.db.QueryRow("SELECT blocks FROM documents WHERE id=?", id).Scan(&raw); err != nil {
		dbError(w, err)
		return
	}
	var blocks []block
	if json.Unmarshal([]byte(raw), &blocks) != nil {
		writeError(w, 500, "invalid document state")
		return
	}
	var item *block
	for i := range blocks {
		if blocks[i].ID == r.PathValue("block") {
			item = &blocks[i]
			break
		}
	}
	if item == nil {
		writeError(w, 404, "block unavailable")
		return
	}
	before := item.Target
	if input.Action == "approve" && strings.TrimSpace(item.Source) != "" && strings.TrimSpace(input.Target) == "" {
		writeError(w, 400, "A tradução está vazia.")
		return
	}
	if input.Action == "accept_suggestion" {
		suggestion, ok := item.Suggestion.(map[string]any)
		if !ok {
			writeError(w, 400, "no suggestion")
			return
		}
		proposed, _ := suggestion["proposed"].(string)
		if proposed == "" {
			writeError(w, 400, "no proposed text")
			return
		}
		item.Target = proposed
		item.Status = "approved"
	} else if input.Action == "reject_suggestion" {
		item.Status = "rejected"
	} else if input.Action == "dismiss_qa" {
		items, ok := item.QA.([]any)
		if !ok || input.QAIndex < 0 || input.QAIndex >= len(items) || strings.TrimSpace(input.Reason) == "" {
			writeError(w, 400, "warning and reason required")
			return
		}
		warning, ok := items[input.QAIndex].(map[string]any)
		if !ok {
			writeError(w, 400, "invalid warning")
			return
		}
		warning["dismissed"] = true
		warning["reason"] = strings.TrimSpace(input.Reason)
	} else {
		item.Target = input.Target
		if input.Action == "approve" {
			item.Status = "approved"
		} else {
			item.Status = "edited"
		}
	}
	if inSet(input.Action, "edit", "approve", "accept_suggestion") {
		issues := makeQA(item.Source, item.Target, projectID, s)
		if meta, ok := item.Meta.(map[string]any); ok {
			original, _ := meta["rich_source"].(string)
			if strings.Contains(original, "<b>") && !strings.Contains(item.Target, "<b>") || strings.Contains(original, "<i>") && !strings.Contains(item.Target, "<i>") {
				issues = append(issues, map[string]any{"type": "formatting", "message": "A ênfase do original pode não ter sido preservada."})
			}
		}
		item.QA = issues
	}
	updated, _ := json.Marshal(blocks)
	result, err := s.db.Exec("UPDATE documents SET blocks=? WHERE id=? AND blocks=?", string(updated), id, raw)
	if err != nil {
		dbError(w, err)
		return
	}
	n, _ := result.RowsAffected()
	if n == 0 {
		writeError(w, 409, "document changed; reload and try again")
		return
	}
	s.db.Exec("INSERT INTO changes(document_id,block_id,actor,action,before_text,after_text,created) VALUES(?,?,?,?,?,?,?)", id, item.ID, p.Subject, input.Action, before, item.Target, time.Now().Unix())
	if item.Status == "approved" && item.Source != "" && item.Target != "" {
		var src, dst string
		_ = s.db.QueryRow("SELECT source_lang,target_lang FROM projects WHERE id=?", projectID).Scan(&src, &dst)
		hash := normalizedHash(item.Source)
		s.db.Exec("INSERT INTO memory_entries(id,memory_id,source_lang,target_lang,source_hash,source,target,origin_document,created) VALUES(?,?,?,?,?,?,?,?,?)", randomHex(16), "project-"+projectID, src, dst, hash, item.Source, item.Target, id, time.Now().Unix())
	}
	writeJSON(w, 200, item)
}
func normalizedHash(v string) string {
	return tokenHash(strings.Join(strings.Fields(strings.ToLower(v)), " "))
}
func (s *server) history(w http.ResponseWriter, r *http.Request, p principal) {
	id := r.PathValue("document")
	projectID, err := s.projectForDocument(id)
	if err != nil {
		writeError(w, 404, "document unavailable")
		return
	}
	if !s.requireProject(w, p, projectID, false) {
		return
	}
	rows, err := s.db.Query("SELECT block_id,actor,action,before_text,after_text,created FROM changes WHERE document_id=? ORDER BY id DESC LIMIT 5000", id)
	if err != nil {
		dbError(w, err)
		return
	}
	defer rows.Close()
	out := []map[string]any{}
	for rows.Next() {
		var b, a, act, before, after string
		var created int64
		if rows.Scan(&b, &a, &act, &before, &after, &created) == nil {
			out = append(out, map[string]any{"block_id": b, "actor": a, "action": act, "before": before, "after": after, "created": created})
		}
	}
	writeJSON(w, 200, out)
}

func (s *server) createJob(w http.ResponseWriter, r *http.Request, p principal) {
	id := r.PathValue("document")
	projectID, err := s.projectForDocument(id)
	if err != nil {
		writeError(w, 404, "document unavailable")
		return
	}
	if !s.requireProject(w, p, projectID, true) {
		return
	}
	var input struct {
		Kind   string `json:"kind"`
		Model  string `json:"model"`
		Format string `json:"format"`
	}
	if decode(r, &input) != nil || !inSet(input.Kind, "translate", "review", "export") {
		writeError(w, 400, "invalid job kind")
		return
	}
	var mode, status, format, projectModel string
	_ = s.db.QueryRow("SELECT mode,status,format FROM documents WHERE id=?", id).Scan(&mode, &status, &format)
	if status != "ready" {
		writeError(w, 409, "document is not ready")
		return
	}
	if input.Kind == "translate" && mode != "translation" {
		writeError(w, 400, "job does not match document mode")
		return
	}
	if input.Kind == "review" {
		var raw string
		if err = s.db.QueryRow("SELECT blocks FROM documents WHERE id=?", id).Scan(&raw); err != nil {
			dbError(w, err)
			return
		}
		var blocks []block
		if json.Unmarshal([]byte(raw), &blocks) != nil {
			writeError(w, 500, "invalid document state")
			return
		}
		for _, b := range blocks {
			if strings.TrimSpace(b.Source) != "" && strings.TrimSpace(b.Target) == "" {
				writeError(w, 409, "translate every segment before reviewing")
				return
			}
		}
	}
	if input.Kind == "export" && !inSet(input.Format, "txt", "md", "docx") {
		writeError(w, 400, "invalid export format")
		return
	}
	if input.Model == "" {
		_ = s.db.QueryRow("SELECT model FROM projects WHERE id=?", projectID).Scan(&projectModel)
		input.Model = projectModel
	}
	if input.Kind != "export" && input.Model == "" {
		input.Model = os.Getenv("OMLX_DEFAULT_MODEL")
	}
	if input.Kind != "export" && input.Model == "" {
		writeError(w, 400, "configure a model")
		return
	}
	options, _ := json.Marshal(map[string]string{"format": input.Format})
	jobID := randomHex(16)
	now := time.Now().Unix()
	_, err = s.db.Exec("INSERT INTO jobs(id,project_id,document_id,kind,model,options,created,updated) VALUES(?,?,?,?,?,?,?,?)", jobID, projectID, id, input.Kind, input.Model, string(options), now, now)
	if err != nil {
		dbError(w, err)
		return
	}
	writeJSON(w, 201, map[string]string{"id": jobID})
}
func (s *server) listJobs(w http.ResponseWriter, r *http.Request, p principal) {
	id := r.PathValue("document")
	projectID, err := s.projectForDocument(id)
	if err != nil {
		writeError(w, 404, "document unavailable")
		return
	}
	if !s.requireProject(w, p, projectID, false) {
		return
	}
	rows, err := s.db.Query("SELECT id,document_id,kind,status,progress,total,error,model FROM jobs WHERE document_id=? ORDER BY created DESC,rowid DESC LIMIT 30", id)
	if err != nil {
		dbError(w, err)
		return
	}
	defer rows.Close()
	out := []job{}
	for rows.Next() {
		var x job
		if rows.Scan(&x.ID, &x.DocumentID, &x.Kind, &x.Status, &x.Progress, &x.Total, &x.Error, &x.Model) == nil {
			out = append(out, x)
		}
	}
	writeJSON(w, 200, out)
}
func (s *server) cancelJob(w http.ResponseWriter, r *http.Request, p principal) {
	id := r.PathValue("job")
	var projectID string
	if s.db.QueryRow("SELECT project_id FROM jobs WHERE id=?", id).Scan(&projectID) != nil {
		writeError(w, 404, "job unavailable")
		return
	}
	if !s.requireProject(w, p, projectID, true) {
		return
	}
	s.db.Exec("UPDATE jobs SET status='cancelled',updated=? WHERE id=? AND status IN ('queued','running')", time.Now().Unix(), id)
	w.WriteHeader(204)
}
func (s *server) listExports(w http.ResponseWriter, r *http.Request, p principal) {
	id := r.PathValue("document")
	projectID, err := s.projectForDocument(id)
	if err != nil {
		writeError(w, 404, "document unavailable")
		return
	}
	if !s.requireProject(w, p, projectID, false) {
		return
	}
	rows, err := s.db.Query("SELECT id,format,created FROM exports WHERE document_id=? ORDER BY created DESC", id)
	if err != nil {
		dbError(w, err)
		return
	}
	defer rows.Close()
	out := []map[string]any{}
	for rows.Next() {
		var eid, fmt string
		var created int64
		if rows.Scan(&eid, &fmt, &created) == nil {
			out = append(out, map[string]any{"id": eid, "format": fmt, "created": created})
		}
	}
	writeJSON(w, 200, out)
}
func (s *server) downloadExport(w http.ResponseWriter, r *http.Request, p principal) {
	var docID, format, path string
	if s.db.QueryRow("SELECT document_id,format,path FROM exports WHERE id=?", r.PathValue("export")).Scan(&docID, &format, &path) != nil {
		writeError(w, 404, "export unavailable")
		return
	}
	projectID, _ := s.projectForDocument(docID)
	if !s.requireProject(w, p, projectID, false) {
		return
	}
	if !strings.HasPrefix(filepath.Clean(path), filepath.Join(s.dataDir, "files")+string(os.PathSeparator)) {
		writeError(w, 500, "invalid export path")
		return
	}
	w.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename=scribe-%s.%s", docID, format))
	http.ServeFile(w, r, path)
}

var _ = sql.ErrNoRows
