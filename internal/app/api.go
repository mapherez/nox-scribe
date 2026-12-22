package app

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"
)

type project struct {
	ReviewModel  string `json:"review_model,omitempty"`
	Address      string `json:"address"`
	Spelling     string `json:"spelling"`
	HasDocuments bool   `json:"has_documents,omitempty"`
	ID           string `json:"id"`
	Name         string `json:"name"`
	Kind         string `json:"kind"`
	Context      string `json:"context"`
	Tone         string `json:"tone"`
	Audience     string `json:"audience"`
	SourceLang   string `json:"source_lang"`
	TargetLang   string `json:"target_lang"`
	Model        string `json:"model"`
	Role         string `json:"role,omitempty"`
}
type block struct {
	ReviewJob       string            `json:"review_job,omitempty"`
	ReviewQuestion  string            `json:"review_question,omitempty"`
	Variations      map[string]string `json:"variations,omitempty"`
	Version         int64             `json:"version"`
	ReviewedVersion *int64            `json:"reviewed_version,omitempty"`
	ID              string            `json:"id"`
	Source          string            `json:"source"`
	Target          string            `json:"target"`
	Status          string            `json:"status"`
	Suggestion      any               `json:"suggestion,omitempty"`
	QA              any               `json:"qa,omitempty"`
	Memory          any               `json:"memory,omitempty"`
	Meta            any               `json:"meta,omitempty"`
}
type document struct {
	Consistency []consistencyGroup `json:"consistency,omitempty"`
	Divergences [][]string         `json:"divergences,omitempty"`
	SourceLang  string             `json:"source_lang"`
	TargetLang  string             `json:"target_lang"`
	PairReason  string             `json:"pair_reason,omitempty"`
	Revision    int64              `json:"revision"`
	Blockers    []blocker          `json:"blockers,omitempty"`
	ID          string             `json:"id"`
	ProjectID   string             `json:"project_id"`
	Name        string             `json:"name"`
	Format      string             `json:"format"`
	Mode        string             `json:"mode"`
	Status      string             `json:"status"`
	Blocks      []block            `json:"blocks,omitempty"`
	Sections    []documentSection  `json:"sections,omitempty"`
	Warnings    []string           `json:"warnings"`
	Progress    *editorialProgress `json:"progress,omitempty"`
}
type job struct {
	Diagnostics      json.RawMessage `json:"diagnostics,omitempty"`
	Parent           string          `json:"parent_job,omitempty"`
	Results          map[string]int  `json:"results,omitempty"`
	ID               string          `json:"id"`
	DocumentID       string          `json:"document_id"`
	Kind             string          `json:"kind"`
	Status           string          `json:"status"`
	Progress         int             `json:"progress"`
	Total            int             `json:"total"`
	Error            string          `json:"error"`
	Model            string          `json:"model"`
	Section          string          `json:"section,omitempty"`
	Started          int64           `json:"started,omitempty"`
	Segment          int             `json:"segment,omitempty"`
	SegmentStarted   int64           `json:"segment_started,omitempty"`
	Phase            string          `json:"phase,omitempty"`
	Preview          string          `json:"preview,omitempty"`
	CompletedSeconds float64         `json:"completed_seconds,omitempty"`
	Thinking         *bool           `json:"enable_thinking,omitempty"`
	ScopeFirst       string          `json:"scope_first_id,omitempty"`
	ResumeAvailable  bool            `json:"resume_available,omitempty"`
}

type jobOptions struct {
	Pipeline       bool             `json:"pipeline,omitempty"`
	ReviewModel    string           `json:"review_model,omitempty"`
	ReviewThinking *bool            `json:"review_thinking,omitempty"`
	Sample         bool             `json:"sample,omitempty"`
	Selection      []string         `json:"selection,omitempty"`
	Delivery       string           `json:"delivery,omitempty"`
	Revision       int64            `json:"revision,omitempty"`
	Format         string           `json:"format,omitempty"`
	MissingOnly    bool             `json:"missing_only"`
	Section        *documentSection `json:"section,omitempty"`
	Thinking       *bool            `json:"enable_thinking,omitempty"`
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
	if err := s.db.QueryRow("SELECT 1 FROM live_projects WHERE id=?", projectID).Scan(&exists); err != nil {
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
	err := s.db.QueryRow("SELECT project_id FROM live_documents WHERE id=?", id).Scan(&projectID)
	return projectID, err
}

func (s *server) routes() http.Handler {
	m := http.NewServeMux()
	s.trashRoutes(m)
	m.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) { writeJSON(w, 200, map[string]string{"status": "ok"}) })
	m.HandleFunc("GET /auth/nox/start", s.loginStart)
	m.HandleFunc("GET /auth/nox/callback", s.loginCallback)
	m.HandleFunc("GET /api/me", s.protected(s.me))
	m.HandleFunc("GET /api/collaborators", s.protected(s.listCollaborators))
	m.HandleFunc("POST /api/collaborators", s.protected(s.addCollaborator))
	m.HandleFunc("DELETE /api/collaborators/{email}", s.protected(s.removeCollaborator))
	m.HandleFunc("GET /api/settings", s.protected(s.getWorkspaceSettings))
	m.HandleFunc("PATCH /api/settings", s.protected(s.setWorkspaceSettings))
	m.HandleFunc("POST /api/models/test", s.protected(s.testModel))
	m.HandleFunc("GET /api/models", s.protected(s.listModels))
	m.HandleFunc("POST /api/logout", s.protected(s.logout))
	m.HandleFunc("GET /api/projects", s.protected(s.listProjects))
	m.HandleFunc("POST /api/projects", s.protected(s.createProject))
	m.HandleFunc("GET /api/projects/{project}", s.protected(s.getProject))
	m.HandleFunc("PATCH /api/projects/{project}", s.protected(s.updateProject))
	m.HandleFunc("GET /api/projects/{project}/members", s.protected(s.listMembers))
	m.HandleFunc("PUT /api/projects/{project}/members/{email}", s.protected(s.setMember))
	m.HandleFunc("DELETE /api/projects/{project}/members/{email}", s.protected(s.removeMember))
	m.HandleFunc("GET /api/documents", s.protected(s.listDocuments))
	m.HandleFunc("GET /api/projects/{project}/terms", s.protected(s.projectTerms))
	m.HandleFunc("GET /api/projects/{project}/documents", s.protected(s.listDocuments))
	m.HandleFunc("POST /api/projects/{project}/documents", s.protected(s.createDocument))
	m.HandleFunc("GET /api/documents/{document}", s.protected(s.getDocument))
	m.HandleFunc("POST /api/documents/{document}/languages", s.protected(s.confirmLanguages))
	m.HandleFunc("POST /api/documents/{document}/confirm", s.protected(s.confirmDocument))
	m.HandleFunc("PATCH /api/documents/{document}/blocks/{block}", s.protected(s.updateBlock))
	m.HandleFunc("GET /api/documents/{document}/undo", s.protected(s.listUndoTasks))
	m.HandleFunc("GET /api/documents/{document}/undo/{job}", s.protected(s.undoTask))
	m.HandleFunc("POST /api/documents/{document}/undo/{job}", s.protected(s.undoTask))
	m.HandleFunc("POST /api/documents/{document}/blocks/{block}/memory", s.protected(s.saveMemoryExcerpt))
	m.HandleFunc("GET /api/documents/{document}/blocks/{block}/memory", s.protected(s.blockMemoryMatches))
	m.HandleFunc("GET /api/documents/{document}/history", s.protected(s.history))
	m.HandleFunc("POST /api/documents/{document}/jobs", s.protected(s.createJob))
	m.HandleFunc("GET /api/documents/{document}/jobs", s.protected(s.listJobs))
	m.HandleFunc("POST /api/jobs/{job}/cancel", s.protected(s.cancelJob))
	m.HandleFunc("POST /api/jobs/{job}/resume", s.protected(s.resumeJob))
	m.HandleFunc("GET /api/documents/{document}/exports", s.protected(s.listExports))
	m.HandleFunc("GET /api/exports/{export}", s.protected(s.downloadExport))
	m.HandleFunc("GET /api/glossaries", s.protected(s.listGlossaries))
	m.HandleFunc("POST /api/glossaries", s.protected(s.createGlossary))
	m.HandleFunc("GET /api/glossaries/{glossary}/terms", s.protected(s.listTerms))
	m.HandleFunc("GET /api/glossaries/{glossary}/terms/{term}/example", s.protected(s.termExample))
	m.HandleFunc("POST /api/glossaries/{glossary}/terms", s.protected(s.addTerm))
	m.HandleFunc("PATCH /api/glossaries/{glossary}/terms/{term}", s.protected(s.addTerm))
	m.HandleFunc("DELETE /api/glossaries/{glossary}/terms/{term}", s.protected(s.deleteTerm))
	m.HandleFunc("GET /api/memories", s.protected(s.listMemories))
	m.HandleFunc("POST /api/memories", s.protected(s.createMemory))
	m.HandleFunc("GET /api/memories/{memory}/entries", s.protected(s.listMemoryEntries))
	m.HandleFunc("POST /api/memories/{memory}/entries", s.protected(s.addMemoryEntry))
	m.HandleFunc("PUT /api/memories/{memory}/promotions/{entry}", s.protected(s.changePromotion))
	m.HandleFunc("DELETE /api/memories/{memory}/promotions/{entry}", s.protected(s.changePromotion))
	m.HandleFunc("PUT /api/projects/{project}/glossaries/{glossary}", s.protected(s.attachGlossary))
	m.HandleFunc("DELETE /api/projects/{project}/glossaries/{glossary}", s.protected(s.detachGlossary))
	m.HandleFunc("PUT /api/projects/{project}/memories/{memory}", s.protected(s.attachMemory))
	m.HandleFunc("DELETE /api/projects/{project}/memories/{memory}", s.protected(s.detachMemory))
	m.HandleFunc("GET /api/projects/{project}/resources", s.protected(s.projectResources))
	m.Handle("/", staticHandler())
	return m
}

func (s *server) listProjects(w http.ResponseWriter, r *http.Request, p principal) {
	query := `SELECT id,name,kind,context,tone,audience,source_lang,target_lang,model,address,spelling,review_model,EXISTS(SELECT 1 FROM documents d WHERE d.project_id=live_projects.id) FROM live_projects WHERE id IN (SELECT project_id FROM members WHERE subject=? OR (subject='' AND email=?)) ORDER BY created DESC`
	args := []any{p.Subject, p.Email}
	if p.Owner {
		query = `SELECT id,name,kind,context,tone,audience,source_lang,target_lang,model,address,spelling,review_model,EXISTS(SELECT 1 FROM documents d WHERE d.project_id=live_projects.id) FROM live_projects ORDER BY created DESC`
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
		if err = rows.Scan(&x.ID, &x.Name, &x.Kind, &x.Context, &x.Tone, &x.Audience, &x.SourceLang, &x.TargetLang, &x.Model, &x.Address, &x.Spelling, &x.ReviewModel, &x.HasDocuments); err != nil {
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
	if x.Name == "" || !languageCode.MatchString(x.SourceLang) || !languageCode.MatchString(x.TargetLang) || !inSet(x.Kind, "general", "literary", "marketing", "scientific", "technical") {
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
	_, err = tx.Exec(`INSERT INTO projects(id,name,kind,context,tone,audience,source_lang,target_lang,model,address,spelling,review_model,created) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`, x.ID, x.Name, x.Kind, x.Context, x.Tone, x.Audience, x.SourceLang, x.TargetLang, x.Model, x.Address, x.Spelling, x.ReviewModel, now)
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
	err := s.db.QueryRow(`SELECT id,name,kind,context,tone,audience,source_lang,target_lang,model,address,spelling,review_model,EXISTS(SELECT 1 FROM documents d WHERE d.project_id=live_projects.id) FROM live_projects WHERE id=?`, id).Scan(&x.ID, &x.Name, &x.Kind, &x.Context, &x.Tone, &x.Audience, &x.SourceLang, &x.TargetLang, &x.Model, &x.Address, &x.Spelling, &x.ReviewModel, &x.HasDocuments)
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
	if strings.TrimSpace(x.Name) == "" || !languageCode.MatchString(x.SourceLang) || !languageCode.MatchString(x.TargetLang) || !inSet(x.Kind, "general", "literary", "marketing", "scientific", "technical") {
		writeError(w, 400, "invalid project fields")
		return
	}
	result, err := s.db.Exec(`UPDATE projects SET name=?,kind=?,context=?,tone=?,audience=?,source_lang=?,target_lang=?,model=?,address=?,spelling=?,review_model=? WHERE id=? AND ((source_lang=? AND target_lang=?) OR NOT EXISTS(SELECT 1 FROM documents WHERE project_id=?))`, x.Name, x.Kind, x.Context, x.Tone, x.Audience, x.SourceLang, x.TargetLang, x.Model, x.Address, x.Spelling, x.ReviewModel, id, x.SourceLang, x.TargetLang, id)
	if err == nil {
		if n, _ := result.RowsAffected(); n == 0 {
			writeError(w, 409, "Este projeto já tem documentos. Cria outro projeto para mudar as línguas.")
			return
		}
	}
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
	email, valid := collaboratorEmail(r.PathValue("email"))
	if !valid || email == s.ownerEmail {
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
	tx, err := s.db.BeginTx(r.Context(), nil)
	if err != nil {
		dbError(w, err)
		return
	}
	defer tx.Rollback()
	if _, err = tx.Exec("INSERT INTO collaborators(email) VALUES(?) ON CONFLICT(email) DO NOTHING", email); err == nil {
		_, err = tx.Exec(`INSERT INTO members(project_id,email,subject,role) SELECT ?,email,subject,? FROM collaborators WHERE email=?
			ON CONFLICT(project_id,email) DO UPDATE SET role=excluded.role`, id, input.Role, email)
	}
	if err == nil {
		err = tx.Commit()
	}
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
	if _, err := s.db.Exec("DELETE FROM members WHERE project_id=? AND email=?", id, strings.ToLower(r.PathValue("email"))); err != nil {
		dbError(w, err)
		return
	}
	w.WriteHeader(204)
}

func (s *server) listDocuments(w http.ResponseWriter, r *http.Request, p principal) {
	id := r.PathValue("project")
	// The fallback is only for migrated documents and out-of-band writes.
	// SQLite returns four counters even when the cache is cold.
	query := `SELECT id,project_id,name,format,mode,status,
 (SELECT counts FROM document_counts WHERE document_id=d.id),
 CASE WHEN NOT EXISTS(SELECT 1 FROM document_counts WHERE document_id=d.id) THEN
 (SELECT json_object('total',count(*),'translated',count(*) FILTER(WHERE filled),
 'approved',count(*) FILTER(WHERE filled AND state='approved'),
 'suggestions',count(*) FILTER(WHERE proposed AND state NOT IN ('approved','rejected')))
 FROM (SELECT coalesce(value->>'status','') AS state,
 trim(CASE WHEN value->>'$.meta.kind'='docx' THEN replace(replace(replace(replace(value->>'target','<b>',''),'</b>',''),'<i>',''),'</i>','') ELSE value->>'target' END,char(9,10,13,32,160))<>'' AS filled,
 trim(value->>'$.suggestion.proposed')<>'' AS proposed FROM json_each(d.blocks)
 WHERE trim(value->>'source',char(9,10,13,32,160))<>'' AND coalesce(value->>'status','')<>'protected'
 AND coalesce(value->>'$.meta.kind','') NOT IN ('separator','code'))) END,
 source_lang,target_lang,pair_reason,revision FROM live_documents d`
	var args []any
	if id != "" {
		if !s.requireProject(w, p, id, false) {
			return
		}
		query += " WHERE project_id=?"
		args = append(args, id)
	} else if !p.Owner {
		query += " WHERE project_id IN (SELECT project_id FROM members WHERE subject=? OR (subject='' AND email=?))"
		args = append(args, p.Subject, p.Email)
	}
	rows, err := s.db.Query(query+" ORDER BY created DESC,seq DESC", args...)
	if err != nil {
		dbError(w, err)
		return
	}
	defer rows.Close()
	out := []document{}
	var cold []int
	for rows.Next() {
		var d document
		var cached, fallback sql.NullString
		if err := rows.Scan(&d.ID, &d.ProjectID, &d.Name, &d.Format, &d.Mode, &d.Status, &cached, &fallback, &d.SourceLang, &d.TargetLang, &d.PairReason, &d.Revision); err != nil {
			dbError(w, err)
			return
		}
		if !cached.Valid {
			cold = append(cold, len(out))
			cached = fallback
		}
		if err := json.Unmarshal([]byte(cached.String), &d.Progress); err != nil {
			dbError(w, err)
			return
		}
		out = append(out, d)
	}
	if err := rows.Err(); err != nil {
		dbError(w, err)
		return
	}
	for _, i := range cold {
		d := out[i]
		counts, _ := json.Marshal(d.Progress)
		if _, err := s.db.Exec("INSERT OR IGNORE INTO document_counts SELECT id,? FROM documents WHERE id=? AND revision=?", string(counts), d.ID, d.Revision); err != nil {
			dbError(w, err)
			return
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
	start := r.FormValue("start") == "true"
	var model, reviewModel string
	pipeline := mode == "translation" && r.FormValue("pipeline") == "true"
	if start {
		model, err = s.modelFor(projectID, mode == "review")
		if err == nil && pipeline {
			reviewModel, err = s.modelFor(projectID, true)
			if val := strings.TrimSpace(r.FormValue("review_model")); val != "" {
				reviewModel = val
			}
		}
		if err != nil {
			dbError(w, err)
			return
		}
		if model == "" {
			writeError(w, 400, "Escolhe um modelo nas definições do projeto ou usa «Só importar».")
			return
		}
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
	if start {
		kind := "translate"
		if mode == "review" {
			kind = "review"
		}
		options := jobOptions{MissingOnly: true, Pipeline: pipeline, ReviewModel: reviewModel, Sample: r.FormValue("sample") == "true"}
		if pipeline && r.FormValue("review_thinking") != "" {
			v := r.FormValue("review_thinking") == "true"
			options.ReviewThinking = &v
		}
		if value := r.FormValue("enable_thinking"); value != "" {
			if !inSet(value, "true", "false") {
				writeError(w, 400, "Opção de thinking inválida.")
				return
			}
			enabled := value == "true"
			options.Thinking = &enabled
		}
		rawOptions, _ := json.Marshal(options)
		_, err = tx.Exec("INSERT INTO jobs(id,project_id,document_id,kind,status,model,options,created,updated) VALUES(?,?,?,?,'waiting_import',?,?,?,?)", randomHex(16), projectID, id, kind, model, string(rawOptions), now, now)
		if err != nil {
			dbError(w, err)
			return
		}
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
	var raw, warnings, trashVersion string
	err = s.db.QueryRow("SELECT id,project_id,name,format,mode,status,blocks,warnings,source_lang,target_lang,pair_reason,revision,COALESCE((SELECT value FROM config WHERE key='trash_version'),'') FROM live_documents WHERE id=?", id).Scan(&x.ID, &x.ProjectID, &x.Name, &x.Format, &x.Mode, &x.Status, &raw, &warnings, &x.SourceLang, &x.TargetLang, &x.PairReason, &x.Revision, &trashVersion)
	if err != nil {
		dbError(w, err)
		return
	}
	// The editor polls while a worker or another editor may be changing the document.
	etag := "\"" + tokenHash(id+"|"+x.Status+"|"+warnings+"|"+trashVersion+"|"+fmt.Sprint(x.Revision)) + "\""
	w.Header().Set("ETag", etag)
	w.Header().Set("Cache-Control", "private, no-store")
	if r.Header.Get("If-None-Match") == etag {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	_ = json.Unmarshal([]byte(raw), &x.Blocks)
	terms, err := s.documentRules(id)
	if err != nil {
		dbError(w, err)
		return
	}
	for i, b := range x.Blocks {
		if !editableBlock(b) {
			continue
		}
		issues := checkedQA(id, b, x.Format, terms)
		x.Blockers = append(x.Blockers, risks(b, issues, "final")...)
		x.Blocks[i].QA = issues
		checkProposals(id, b, x.Format, terms)
	}
	x.Divergences = divergentTranslations(x.Blocks, x.Format)
	x.Consistency = consistencyGroups(x.Blocks, x.Format, x.TargetLang, terms, x.Divergences)
	if err = s.visibleBlockMemories(x.Blocks, id); err != nil {
		dbError(w, err)
		return
	}
	_, x.Sections = documentOutline(x.Blocks)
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
	var raw, format string
	var revision int64
	if err = s.db.QueryRow("SELECT blocks,format,revision FROM live_documents WHERE id=? AND status='needs_confirmation'", id).Scan(&raw, &format, &revision); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			writeError(w, 409, "O documento não aguarda confirmação.")
		} else {
			dbError(w, err)
		}
		return
	}
	var blocks []block
	if err = json.Unmarshal([]byte(raw), &blocks); err != nil {
		dbError(w, err)
		return
	}
	var decision struct {
		Revision int64 `json:"revision"`
		Pairs    []int `json:"pairs"`
		Pending  bool  `json:"pending"`
	}
	if r.ContentLength != 0 && decode(r, &decision) != nil {
		writeError(w, 400, "Decisão inválida.")
		return
	}
	terms, err := s.documentRules(id)
	if err != nil {
		dbError(w, err)
		return
	}
	status, action := "ready", "confirm_import"
	if needsPairs(blocks) {
		if revision != decision.Revision || !alignPairs(id, blocks, decision.Pairs, decision.Pending, format, terms) {
			writeError(w, 409, "Confirma cada par uma única vez na versão atual ou assinala as lacunas.")
			return
		}
		if decision.Pending {
			status, action = "needs_confirmation", "save_alignment"
		}
		updated, err := json.Marshal(blocks)
		if err != nil {
			dbError(w, err)
			return
		}
		raw = string(updated)
	}
	tx, err := s.db.Begin()
	if err != nil {
		dbError(w, err)
		return
	}
	defer tx.Rollback()
	result, err := tx.Exec("UPDATE documents SET blocks=?,status=? WHERE id=? AND status='needs_confirmation' AND revision=? AND id IN(SELECT id FROM live_documents)", raw, status, id, revision)
	if err != nil {
		dbError(w, err)
		return
	}
	if n, _ := result.RowsAffected(); n == 0 {
		writeError(w, 409, "O documento mudou. Revê os pares.")
		return
	}
	pairs, _ := json.Marshal(decision.Pairs)
	if _, err = tx.Exec("INSERT INTO changes(document_id,block_id,actor,action,before_text,after_text,created) VALUES(?,'',?,?,'',?,unixepoch())", id, p.Subject, action, string(pairs)); err != nil {
		dbError(w, err)
		return
	}
	if status == "ready" {
		if _, err = tx.Exec("UPDATE jobs SET status='queued',updated=? WHERE document_id=? AND status='waiting_import'", time.Now().Unix(), id); err != nil {
			dbError(w, err)
			return
		}
	}
	if err = tx.Commit(); err != nil {
		dbError(w, err)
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
		Target      string  `json:"target"`
		Action      string  `json:"action"`
		BaseVersion *int64  `json:"base_version"`
		BaseTarget  *string `json:"base_target"`
		BaseStatus  *string `json:"base_status"`
		Proposal    *string `json:"proposal"`
		IssueID     string  `json:"issue_id"`
		Replacement *string `json:"replacement"`
		QAID        string  `json:"qa_id"`
		QAIndex     int     `json:"qa_index"`
		QAMessage   *string `json:"qa_message"`
		Reason      string  `json:"reason"`
	}
	if decode(r, &input) != nil || !inSet(input.Action, "edit", "approve", "reject_suggestion", "accept_suggestion", "apply_suggestion", "dismiss_qa", "accept_variation") {
		writeError(w, 400, "Ação de edição inválida.")
		return
	}
	var raw, format string
	var revision int64
	if err = s.db.QueryRow("SELECT blocks,format,revision FROM live_documents WHERE id=? AND status='ready'", id).Scan(&raw, &format, &revision); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			writeError(w, 409, "Conclui a importação antes de editar.")
			return
		}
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
	if !editableBlock(*item) {
		writeError(w, 400, "Este segmento está protegido.")
		return
	}
	if input.BaseVersion != nil && *input.BaseVersion != item.Version {
		writeError(w, 409, "O segmento mudou de versão. Compara os textos antes de gravar.")
		return
	}
	if input.Action == "edit" && input.Target == item.Target && item.Status == "edited" {
		s.writeEditedBlock(w, *item, id)
		return
	}
	if (input.BaseTarget != nil && *input.BaseTarget != item.Target) || (input.BaseStatus != nil && *input.BaseStatus != item.Status) {
		writeError(w, 409, "O segmento foi alterado noutra sessão.")
		return
	}
	before, oldStatus := item.Target, item.Status
	suggestion, _ := item.Suggestion.(map[string]any)
	if (oldStatus == "approved" || oldStatus == "rejected") && input.Action != "accept_variation" {
		suggestion = nil
		item.Suggestion = nil
	}
	baseVersion := item.Version
	var reviewJob string
	var pending []map[string]any
	if inSet(input.Action, "apply_suggestion", "accept_suggestion", "reject_suggestion") {
		pending = reviewIssues(suggestion)
		if len(pending) > 0 || input.IssueID != "" {
			suggestion = nil
			for _, issue := range pending {
				if issue["id"] == input.IssueID {
					suggestion = issue
					break
				}
			}
			if suggestion == nil || input.BaseVersion == nil {
				writeError(w, 409, "Seleciona um problema da versão atual.")
				return
			}
			reviewJob, _ = suggestion["job_id"].(string)
			if input.Action == "reject_suggestion" && serious(suggestion) && strings.TrimSpace(input.Reason) == "" {
				writeError(w, 400, "Justifica a rejeição desta proposta grave.")
				return
			}
		}
	} else if input.IssueID != "" || input.Replacement != nil {
		writeError(w, 400, "Ação incompatível com a proposta.")
		return
	}
	if input.Proposal != nil && (suggestion == nil || suggestion["proposed"] != *input.Proposal) {
		writeError(w, 409, "A proposta foi atualizada.")
		return
	}
	if input.Action == "approve" && strings.TrimSpace(item.Source) != "" && strings.TrimSpace(plainTarget(input.Target, format)) == "" {
		writeJSON(w, 400, map[string]any{"error": "A tradução está vazia.", "blockers": []blocker{{"empty", item.ID, "correct", "A tradução está vazia."}}})
		return
	}
	if input.Action == "accept_suggestion" || input.Action == "apply_suggestion" {
		proposed, _ := suggestion["proposed"].(string)
		if input.Replacement != nil {
			anchor, _ := suggestion["before"].(string)
			pos := strings.Index(before, anchor)
			if len(pending) == 0 || len(*input.Replacement) > 16384 || anchor == "" || pos < 0 || strings.Contains(before[pos+1:], anchor) || *input.Replacement == anchor {
				writeError(w, 409, "Confirma o trecho e a alteração.")
				return
			}
			proposed = strings.Replace(before, anchor, *input.Replacement, 1)
		}
		if strings.TrimSpace(proposed) == "" {
			writeError(w, 409, "Esta sugestão já foi resolvida.")
			return
		}
		if version, ok := suggestion["base_version"].(float64); ok && int64(version) != item.Version {
			writeError(w, 409, "A proposta pertence a outra versão do texto. Revê o segmento novamente.")
			return
		}
		if base, ok := suggestion["base_target"].(string); ok && base != before {
			writeError(w, 409, "O texto mudou desde esta proposta. Compara as versões antes de editar.")
			return
		}
		item.Target, item.Status, item.Suggestion = proposed, "edited", nil
	} else if input.Action == "reject_suggestion" {
		if suggestion == nil {
			writeError(w, 409, "Esta sugestão já foi resolvida.")
			return
		}
		item.Suggestion = nil
		item.Status = "edited"
	} else if input.Action == "accept_variation" {
		terms, err := s.documentRules(id)
		if err != nil {
			dbError(w, err)
			return
		}
		var lang string
		if err = s.db.QueryRow("SELECT target_lang FROM live_documents WHERE id=?", id).Scan(&lang); err != nil {
			dbError(w, err)
			return
		}
		allowed := false
		for _, g := range consistencyGroups(blocks, format, lang, terms, divergentTranslations(blocks, format)) {
			if g.ID == input.QAID && g.Blocks[0] == item.ID && !g.Accepted {
				allowed = true
				break
			}
		}
		if !allowed || strings.TrimSpace(input.Reason) == "" {
			writeError(w, 409, "Confere a divergência e indica o motivo.")
			return
		}
		if item.Variations == nil {
			item.Variations = map[string]string{}
		}
		item.Variations[input.QAID] = strings.TrimSpace(input.Reason)
	} else if input.Action == "dismiss_qa" {
		terms, err := s.documentRules(id)
		if err != nil {
			dbError(w, err)
			return
		}
		items := checkedQA(id, *item, format, terms)
		item.QA = items
		if input.QAIndex < 0 || input.QAIndex >= len(items) || strings.TrimSpace(input.Reason) == "" {
			writeError(w, 400, "warning and reason required")
			return
		}
		warning := items[input.QAIndex]
		if (input.QAID != "" && warning["id"] != input.QAID) || (input.QAID == "" && input.QAMessage != nil && warning["message"] != *input.QAMessage) {
			writeError(w, 409, "O aviso mudou. Volta a verificar o segmento.")
			return
		}
		code, _ := warning["type"].(string)
		if integrity(code) {
			writeError(w, 409, "Este problema exige correção.")
			return
		}
		if p.Subject == "" {
			writeError(w, 400, "É necessário identificar o autor.")
			return
		}
		warning["decision_version"] = item.Version
		warning["actor"] = p.Subject
		warning["decided_at"] = time.Now().Unix()
		warning["dismissed"] = true
		warning["reason"] = strings.TrimSpace(input.Reason)
	} else {
		item.Target = input.Target
		if input.Action == "approve" {
			item.Status = "approved"
		} else {
			if suggestion != nil && suggestion["base_version"] == nil {
				suggestion["base_version"] = item.Version
			}
			if suggestion != nil && suggestion["base_target"] == nil {
				suggestion["base_target"] = before
			}
			item.Status = "edited"
		}
	}
	if inSet(input.Action, "edit", "approve", "accept_suggestion", "apply_suggestion") {
		terms, err := s.documentRules(id)
		if err != nil {
			dbError(w, err)
			return
		}
		issues := checkedQA(id, *item, format, terms)
		if input.Action != "edit" {
			action := "apply"
			if input.Action == "approve" {
				action = "approve"
			}
			if reasons := risks(*item, issues, action); len(reasons) > 0 {
				conflict(w, reasons)
				return
			}
			item.Suggestion = nil
		}
		if before != item.Target {
			item.Version++
		}
		item.QA = issues
	}
	if len(pending) > 0 {
		remainingIssues(item, pending, input.IssueID, before, baseVersion)
		terms, err := s.documentRules(id)
		if err != nil {
			dbError(w, err)
			return
		}
		checkProposals(id, *item, format, terms)
	}
	if input.Action == "approve" || before != item.Target {
		item.ReviewQuestion = ""
	}
	updated, _ := json.Marshal(blocks)
	tx, err := s.db.Begin()
	if err != nil {
		dbError(w, err)
		return
	}
	defer tx.Rollback()
	result, err := tx.Exec("UPDATE documents SET blocks=? WHERE id=? AND revision=? AND id IN(SELECT id FROM live_documents)", string(updated), id, revision)
	if err != nil {
		dbError(w, err)
		return
	}
	if n, _ := result.RowsAffected(); n == 0 {
		writeError(w, 409, "O documento mudou durante a gravação. Tenta novamente.")
		return
	}
	_, err = tx.Exec("INSERT INTO changes(document_id,block_id,actor,action,before_text,after_text,created,reason,issue_id,review_job,base_version) VALUES(?,?,?,?,?,?,?,?,?,?,?)", id, item.ID, p.Subject, input.Action, before, item.Target, time.Now().Unix(), strings.TrimSpace(input.Reason), input.IssueID, reviewJob, baseVersion)
	if err != nil {
		dbError(w, err)
		return
	}
	if err = tx.Commit(); err != nil {
		dbError(w, err)
		return
	}
	s.writeEditedBlock(w, *item, id)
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
	rows, err := s.db.Query(`SELECT block_id,actor,action,before_text,after_text,created,reason,issue_id,review_job,base_version, COALESCE((SELECT email FROM members WHERE project_id=? AND subject=changes.actor LIMIT 1),'') FROM changes WHERE document_id=? ORDER BY id DESC LIMIT 5000`, projectID, id)
	if err != nil {
		dbError(w, err)
		return
	}
	defer rows.Close()
	out := []map[string]any{}
	for rows.Next() {
		var b, a, act, before, after, reason, label, issue, job string
		var created, version int64
		if rows.Scan(&b, &a, &act, &before, &after, &created, &reason, &issue, &job, &version, &label) == nil {
			if strings.HasPrefix(a, "model:") {
				label = "Modelo · " + strings.TrimPrefix(a, "model:")
			}
			out = append(out, map[string]any{"block_id": b, "actor": a, "actor_label": label, "reason": reason, "issue_id": issue, "review_job": job, "base_version": version, "action": act, "before": before, "after": after, "created": created})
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
		ReviewModel    string `json:"review_model"`
		ReviewThinking *bool  `json:"review_thinking"`
		Sample         bool   `json:"sample"`
		Kind           string `json:"kind"`
		Delivery       string `json:"delivery"`
		Revision       *int64 `json:"revision"`
		Model          string `json:"model"`
		Format         string `json:"format"`
		MissingOnly    bool   `json:"missing_only"`
		SectionID      string `json:"section_id"`
		Range          *struct {
			FirstID string `json:"first_id"`
			LastID  string `json:"last_id"`
		} `json:"range"`
		Thinking *bool `json:"enable_thinking"`
	}
	if decode(r, &input) != nil || !inSet(input.Kind, "translate", "translate_review", "review", "export") {
		writeError(w, 400, "invalid job kind")
		return
	}
	var mode, status, pairReason, format string
	var revision int64
	if err = s.db.QueryRow("SELECT mode,status,pair_reason,format,revision FROM live_documents WHERE id=?", id).Scan(&mode, &status, &pairReason, &format, &revision); err != nil {
		dbError(w, err)
		return
	}
	if status != "ready" {
		writeError(w, 409, "Conclui a importação antes de iniciar a tarefa.")
		return
	}
	pipeline := input.Kind == "translate_review"
	if pipeline {
		input.Kind = "translate"
		input.MissingOnly = true
	}
	if input.Kind == "translate" && mode != "translation" {
		writeError(w, 400, "Este documento foi importado para revisão.")
		return
	}
	options := jobOptions{Format: input.Format, MissingOnly: input.MissingOnly, Thinking: input.Thinking, Sample: input.Sample, Pipeline: pipeline}
	if pipeline {
		options.ReviewModel = strings.TrimSpace(input.ReviewModel)
		options.ReviewThinking = input.ReviewThinking
		if options.ReviewModel == "" {
			options.ReviewModel, err = s.modelFor(projectID, true)
			if err != nil {
				dbError(w, err)
				return
			}
			if options.ReviewModel == "" {
				options.ReviewModel = input.Model
			}
		}
	}
	if pairReason != "" && (input.Kind != "export" || input.Delivery == "final") {
		conflict(w, []blocker{{"languages", "", "confirm", pairReason + " Confirma as línguas."}})
		return
	}
	if input.Kind == "export" {
		if !inSet(input.Delivery, "", "draft", "final") {
			writeError(w, 400, "Tipo de exportação inválido.")
			return
		}
		options.Delivery = "draft"
		if input.Delivery == "final" {
			options.Delivery = "final"
		}
		if input.Revision != nil && *input.Revision != revision {
			writeError(w, 409, "O documento mudou. Confirma novamente a exportação.")
			return
		}
		options.Revision = revision
	}
	if input.SectionID != "" && input.Range != nil {
		writeError(w, 400, "Escolhe uma secção ou um intervalo.")
		return
	}
	if input.Kind == "export" && (input.SectionID != "" || input.Range != nil || input.Thinking != nil) {
		writeError(w, 400, "A exportação abrange o documento inteiro.")
		return
	}
	total := 0
	{
		var raw string
		if err = s.db.QueryRow("SELECT blocks FROM live_documents WHERE id=?", id).Scan(&raw); err != nil {
			dbError(w, err)
			return
		}
		var blocks []block
		if err = json.Unmarshal([]byte(raw), &blocks); err != nil {
			dbError(w, err)
			return
		}
		if input.SectionID != "" || input.Range != nil {
			segments, sections := documentOutline(blocks)
			if input.Range != nil {
				options.Section = segmentRange(segments, input.Range.FirstID, input.Range.LastID)
			} else {
				for _, section := range sections {
					if section.ID == input.SectionID {
						options.Section = &section
						break
					}
				}
			}
			if options.Section == nil {
				writeError(w, 400, "A seleção de segmentos é inválida. Verifica os limites no documento.")
				return
			}
			blocks = segments[options.Section.Index:options.Section.End]
		}
		if input.Kind == "export" {
			terms, err := s.documentRules(id)
			if err != nil {
				dbError(w, err)
				return
			}
			var reasons []blocker
			for _, b := range blocks {
				if editableBlock(b) {
					reasons = append(reasons, risks(b, checkedQA(id, b, format, terms), options.Delivery)...)
				}
			}
			if len(reasons) > 0 {
				conflict(w, reasons)
				return
			}
		}
		progress := blockProgress(blocks)
		if input.Kind != "export" {
			for _, b := range blocks {
				if editableBlock(b) {
					options.Selection = append(options.Selection, b.ID)
				}
			}
		}
		if pipeline && progress.Translated == progress.Total {
			input.Kind = "review"
			input.Model, options.Thinking = options.ReviewModel, options.ReviewThinking
			options.Pipeline = false
		}
		if missing := progress.Total - progress.Translated; input.Kind != "translate" && missing > 0 {
			where := "no documento"
			if options.Section != nil {
				where = "na seleção"
			}
			message := fmt.Sprintf("Faltam traduzir %d segmentos %s.", missing, where)
			if missing == 1 {
				message = "Falta traduzir 1 segmento " + where + "."
			}
			writeError(w, 409, message)
			return
		}
		if input.Kind == "review" {
			total = progress.Total - progress.Approved
		} else if input.Kind == "translate" {
			for _, b := range blocks {
				if editableBlock(b) && (strings.TrimSpace(plainTarget(b.Target, format)) == "" || (!options.MissingOnly && !inSet(b.Status, "approved", "edited"))) {
					total++
				}
			}
		}
		if input.Kind != "export" && total == 0 {
			writeError(w, 409, "Não há trabalho nesta seleção. Os segmentos elegíveis já estão preenchidos ou aprovados.")
			return
		}
	}
	if input.Kind == "export" && !inSet(input.Format, "txt", "md", "docx") {
		writeError(w, 400, "invalid export format")
		return
	}
	if input.Kind != "export" && input.Model == "" {
		input.Model, err = s.modelFor(projectID, input.Kind == "review")
		if err != nil {
			dbError(w, err)
			return
		}
	}
	if input.Kind != "export" && input.Model == "" {
		writeError(w, 400, "Escolhe um modelo nas opções da tarefa ou nas definições do projeto.")
		return
	}
	rawOptions, _ := json.Marshal(options)
	jobID := randomHex(16)
	now := time.Now().Unix()
	// Do not queue the same operation twice from different sessions.
	result, err := s.db.Exec(`INSERT INTO jobs(id,project_id,document_id,kind,model,options,total,created,updated)
	  SELECT ?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM live_documents WHERE id=? AND revision=?) AND NOT EXISTS (SELECT 1 FROM jobs WHERE document_id=? AND status IN ('queued','running','waiting_import','paused') AND (kind=? OR (? AND kind IN ('translate','review')) OR (? AND (json_extract(options,'$.pipeline')=1 OR json_extract(options,'$.parent_job') IS NOT NULL))))`,
		jobID, projectID, id, input.Kind, input.Model, string(rawOptions), total, now, now, id, revision, id, input.Kind, pipeline, input.Kind != "export")
	if err != nil {
		dbError(w, err)
		return
	}
	if n, _ := result.RowsAffected(); n == 0 {
		writeError(w, 409, "O documento mudou ou a tarefa já está em curso. Atualiza o documento e confirma novamente.")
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
	rows, err := s.db.Query(`SELECT j.id,j.document_id,j.kind,j.status,j.progress,j.total,j.error,j.model,
		COALESCE(a.section_title,CASE WHEN j.status='queued' THEN json_extract(j.options,'$.section.title') END,''),
		COALESCE(a.started,0),COALESCE(a.segment,0),COALESCE(a.segment_started,0),COALESCE(a.phase,''),COALESCE(a.preview,''),COALESCE(a.completed_seconds,0),
		COALESCE(a.thinking,json_extract(j.options,'$.enable_thinking')),
		COALESCE(json_extract(j.options,'$.section.id'),''),
		j.status IN ('failed','paused') AND j.kind IN ('translate','review') AND (j.progress=0 OR COALESCE(json_type(j.options,'$.blocks')='array',0))
        ,coalesce(a.diagnostics,'{}'),coalesce(json_extract(j.options,'$.parent_job'),''),
        (SELECT json_group_object(outcome,n) FROM (SELECT outcome,count(*) n FROM job_results WHERE job_id=j.id GROUP BY outcome))
        FROM jobs j LEFT JOIN job_activity a ON a.job_id=j.id WHERE j.document_id=? ORDER BY j.created DESC,j.rowid DESC LIMIT 30`, id)
	if err != nil {
		dbError(w, err)
		return
	}
	defer rows.Close()
	out := []job{}
	for rows.Next() {
		var x job
		var results, diagnostics string
		if err := rows.Scan(&x.ID, &x.DocumentID, &x.Kind, &x.Status, &x.Progress, &x.Total, &x.Error, &x.Model, &x.Section, &x.Started, &x.Segment, &x.SegmentStarted, &x.Phase, &x.Preview, &x.CompletedSeconds, &x.Thinking, &x.ScopeFirst, &x.ResumeAvailable, &diagnostics, &x.Parent, &results); err != nil {
			dbError(w, err)
			return
		}
		x.Diagnostics = json.RawMessage(diagnostics)
		if err = json.Unmarshal([]byte(results), &x.Results); err != nil {
			dbError(w, err)
			return
		}
		out = append(out, x)
	}
	if err := rows.Err(); err != nil {
		dbError(w, err)
		return
	}
	w.Header().Set("Cache-Control", "private, no-store")
	writeJSON(w, 200, out)
}
func (s *server) resumeJob(w http.ResponseWriter, r *http.Request, p principal) {
	id := r.PathValue("job")
	var project string
	if err := s.db.QueryRow("SELECT project_id FROM jobs WHERE id=?", id).Scan(&project); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			writeError(w, 404, "Tarefa indisponível.")
		} else {
			dbError(w, err)
		}
		return
	}
	if !s.requireProject(w, p, project, true) {
		return
	}
	// Reuse the saved work list and cursor so completed segments keep their history.
	result, err := s.db.Exec(`UPDATE jobs AS j SET status='queued',error='',updated=unixepoch()
	 WHERE j.id=? AND j.status IN ('failed','paused') AND j.kind IN ('translate','review')
	 AND (j.progress=0 OR json_type(j.options,'$.blocks')='array')
	 AND EXISTS (SELECT 1 FROM live_documents d WHERE d.id=j.document_id AND d.status='ready' AND d.pair_reason='')
	 AND NOT EXISTS (SELECT 1 FROM jobs n WHERE n.document_id=j.document_id AND
	   (n.status IN ('queued','running','waiting_import') OR (n.kind=j.kind AND (n.created,n.rowid)>(j.created,j.rowid))))`, id)
	if err != nil {
		dbError(w, err)
		return
	}
	if n, _ := result.RowsAffected(); n == 0 {
		writeError(w, 409, "Esta tarefa já não pode ser retomada. Escolhe um intervalo no documento.")
		return
	}
	w.WriteHeader(204)
}
func (s *server) cancelJob(w http.ResponseWriter, r *http.Request, p principal) {
	id := r.PathValue("job")
	var projectID, docID, kind string
	if s.db.QueryRow("SELECT project_id,document_id,kind FROM jobs WHERE id=?", id).Scan(&projectID, &docID, &kind) != nil {
		writeError(w, 404, "job unavailable")
		return
	}
	if !s.requireProject(w, p, projectID, true) {
		return
	}
	tx, err := s.db.Begin()
	if err != nil {
		dbError(w, err)
		return
	}
	defer tx.Rollback()
	result, err := tx.Exec("UPDATE jobs SET status='cancelled',updated=? WHERE id=? AND status IN ('queued','running','paused')", time.Now().Unix(), id)
	if err != nil {
		dbError(w, err)
		return
	}
	if n, _ := result.RowsAffected(); n > 0 && kind == "import" {
		if _, err = tx.Exec("UPDATE jobs SET status='cancelled' WHERE document_id=? AND status='waiting_import'", docID); err != nil {
			dbError(w, err)
			return
		}
		if _, err = tx.Exec("UPDATE documents SET status='import_error' WHERE id=? AND status='importing'", docID); err != nil {
			dbError(w, err)
			return
		}
	}
	if err = tx.Commit(); err != nil {
		dbError(w, err)
		return
	}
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
	rows, err := s.db.Query("SELECT e.id,e.format,e.created,e.summary,e.path,d.name,coalesce(nullif(e.target_lang,''),d.target_lang) FROM live_exports e JOIN documents d ON d.id=e.document_id JOIN projects p ON p.id=d.project_id WHERE e.document_id=? ORDER BY e.created DESC,e.seq DESC", id)
	if err != nil {
		dbError(w, err)
		return
	}
	defer rows.Close()
	out := []map[string]any{}
	for rows.Next() {
		var eid, fmt, path, title, lang, summary string
		var created int64
		if rows.Scan(&eid, &fmt, &created, &summary, &path, &title, &lang) == nil {
			out = append(out, map[string]any{"id": eid, "summary": json.RawMessage(summary), "format": fmt, "created": created, "filename": exportFilename(path, title, lang, fmt)})
		}
	}
	writeJSON(w, 200, out)
}
func (s *server) downloadExport(w http.ResponseWriter, r *http.Request, p principal) {
	var docID, format, path, title, lang string
	if s.db.QueryRow("SELECT e.document_id,e.format,e.path,d.name,coalesce(nullif(e.target_lang,''),d.target_lang) FROM live_exports e JOIN documents d ON d.id=e.document_id JOIN projects p ON p.id=d.project_id WHERE e.id=?", r.PathValue("export")).Scan(&docID, &format, &path, &title, &lang) != nil {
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
	w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": exportFilename(path, title, lang, format)}))
	http.ServeFile(w, r, path)
}

var _ = sql.ErrNoRows
