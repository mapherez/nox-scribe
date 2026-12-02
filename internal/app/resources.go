package app

import (
	"encoding/json"
	"net/http"
	"strings"
	"time"
)

func (s *server) listGlossaries(w http.ResponseWriter, r *http.Request, p principal) {
	query, args := "SELECT id,name FROM glossaries WHERE owner_subject=? ORDER BY name", []any{p.Subject}
	if p.Owner {
		query, args = "SELECT id,name FROM glossaries ORDER BY name", nil
	}
	rows, err := s.db.Query(query, args...)
	if err != nil {
		dbError(w, err)
		return
	}
	defer rows.Close()
	out := []map[string]string{}
	for rows.Next() {
		var id, name string
		if rows.Scan(&id, &name) == nil {
			out = append(out, map[string]string{"id": id, "name": name})
		}
	}
	writeJSON(w, 200, out)
}
func (s *server) createGlossary(w http.ResponseWriter, r *http.Request, p principal) {
	var v struct {
		Name string `json:"name"`
	}
	if decode(r, &v) != nil || strings.TrimSpace(v.Name) == "" {
		writeError(w, 400, "name required")
		return
	}
	id := randomHex(16)
	_, err := s.db.Exec("INSERT INTO glossaries(id,name,owner_subject,created) VALUES(?,?,?,?)", id, v.Name, p.Subject, time.Now().Unix())
	if err != nil {
		dbError(w, err)
		return
	}
	writeJSON(w, 201, map[string]string{"id": id, "name": v.Name})
}
func (s *server) ownsGlossary(p principal, id string) bool {
	var owner string
	return s.db.QueryRow("SELECT owner_subject FROM glossaries WHERE id=?", id).Scan(&owner) == nil && (p.Owner || owner == p.Subject)
}
func (s *server) listTerms(w http.ResponseWriter, r *http.Request, p principal) {
	id := r.PathValue("glossary")
	if !s.ownsGlossary(p, id) {
		writeError(w, 404, "glossary unavailable")
		return
	}
	rows, err := s.db.Query("SELECT id,source,target,alternatives,mode FROM glossary_terms WHERE glossary_id=? ORDER BY source", id)
	if err != nil {
		dbError(w, err)
		return
	}
	defer rows.Close()
	out := []map[string]any{}
	for rows.Next() {
		var term, src, dst, alt, mode string
		if rows.Scan(&term, &src, &dst, &alt, &mode) == nil {
			var alternatives []string
			json.Unmarshal([]byte(alt), &alternatives)
			out = append(out, map[string]any{"id": term, "source": src, "target": dst, "alternatives": alternatives, "mode": mode})
		}
	}
	writeJSON(w, 200, out)
}
func (s *server) addTerm(w http.ResponseWriter, r *http.Request, p principal) {
	id := r.PathValue("glossary")
	if !s.ownsGlossary(p, id) {
		writeError(w, 404, "glossary unavailable")
		return
	}
	var v struct {
		Source       string   `json:"source"`
		Target       string   `json:"target"`
		Alternatives []string `json:"alternatives"`
		Mode         string   `json:"mode"`
	}
	if decode(r, &v) != nil || strings.TrimSpace(v.Source) == "" || !inSet(v.Mode, "translate", "preserve") || v.Mode == "translate" && strings.TrimSpace(v.Target) == "" {
		writeError(w, 400, "invalid glossary term")
		return
	}
	if v.Mode == "preserve" {
		v.Target = v.Source
	}
	alt, _ := json.Marshal(v.Alternatives)
	term := randomHex(16)
	_, err := s.db.Exec("INSERT INTO glossary_terms(id,glossary_id,source,target,alternatives,mode) VALUES(?,?,?,?,?,?)", term, id, v.Source, v.Target, string(alt), v.Mode)
	if err != nil {
		dbError(w, err)
		return
	}
	writeJSON(w, 201, map[string]string{"id": term})
}
func (s *server) deleteTerm(w http.ResponseWriter, r *http.Request, p principal) {
	id := r.PathValue("glossary")
	if !s.ownsGlossary(p, id) {
		writeError(w, 404, "glossary unavailable")
		return
	}
	s.db.Exec("DELETE FROM glossary_terms WHERE id=? AND glossary_id=?", r.PathValue("term"), id)
	w.WriteHeader(204)
}

func (s *server) listMemories(w http.ResponseWriter, r *http.Request, p principal) {
	query, args := "SELECT id,name FROM memories WHERE owner_subject=? AND id NOT LIKE 'project-%' ORDER BY name", []any{p.Subject}
	if p.Owner {
		query, args = "SELECT id,name FROM memories WHERE id NOT LIKE 'project-%' ORDER BY name", nil
	}
	rows, err := s.db.Query(query, args...)
	if err != nil {
		dbError(w, err)
		return
	}
	defer rows.Close()
	out := []map[string]string{}
	for rows.Next() {
		var id, name string
		if rows.Scan(&id, &name) == nil {
			out = append(out, map[string]string{"id": id, "name": name})
		}
	}
	writeJSON(w, 200, out)
}
func (s *server) createMemory(w http.ResponseWriter, r *http.Request, p principal) {
	var v struct {
		Name string `json:"name"`
	}
	if decode(r, &v) != nil || strings.TrimSpace(v.Name) == "" {
		writeError(w, 400, "name required")
		return
	}
	id := randomHex(16)
	_, err := s.db.Exec("INSERT INTO memories(id,name,owner_subject,created) VALUES(?,?,?,?)", id, v.Name, p.Subject, time.Now().Unix())
	if err != nil {
		dbError(w, err)
		return
	}
	writeJSON(w, 201, map[string]string{"id": id, "name": v.Name})
}
func (s *server) ownsMemory(p principal, id string) bool {
	var owner string
	return s.db.QueryRow("SELECT owner_subject FROM memories WHERE id=?", id).Scan(&owner) == nil && (p.Owner || owner == p.Subject)
}
func (s *server) listMemoryEntries(w http.ResponseWriter, r *http.Request, p principal) {
	id := r.PathValue("memory")
	if !s.ownsMemory(p, id) {
		writeError(w, 404, "memory unavailable")
		return
	}
	needle := strings.TrimSpace(r.URL.Query().Get("q"))
	if len(needle) > 200 {
		writeError(w, 400, "search too long")
		return
	}
	query, args := "SELECT id,source_lang,target_lang,source,target,origin_document FROM memory_entries WHERE memory_id=? ORDER BY created DESC LIMIT 100", []any{id}
	if needle != "" {
		query = "SELECT id,source_lang,target_lang,source,target,origin_document FROM memory_entries WHERE memory_id=? AND (source LIKE ? OR target LIKE ?) ORDER BY created DESC LIMIT 100"
		args = []any{id, "%" + needle + "%", "%" + needle + "%"}
	}
	rows, err := s.db.Query(query, args...)
	if err != nil {
		dbError(w, err)
		return
	}
	defer rows.Close()
	out := []map[string]string{}
	for rows.Next() {
		var eid, srcLang, dstLang, src, dst, origin string
		if rows.Scan(&eid, &srcLang, &dstLang, &src, &dst, &origin) == nil {
			out = append(out, map[string]string{"id": eid, "source_lang": srcLang, "target_lang": dstLang, "source": src, "target": dst, "origin_document": origin})
		}
	}
	writeJSON(w, 200, out)
}
func (s *server) addMemoryEntry(w http.ResponseWriter, r *http.Request, p principal) {
	id := r.PathValue("memory")
	if strings.HasPrefix(id, "project-") || !s.ownsMemory(p, id) {
		writeError(w, 403, "shared memory required")
		return
	}
	var v struct {
		EntryID string `json:"entry_id"`
	}
	if decode(r, &v) != nil || v.EntryID == "" {
		writeError(w, 400, "entry_id required")
		return
	}
	var srcLang, dstLang, hash, src, dst, origin string
	err := s.db.QueryRow("SELECT source_lang,target_lang,source_hash,source,target,origin_document FROM memory_entries WHERE id=? AND memory_id LIKE 'project-%'", v.EntryID).Scan(&srcLang, &dstLang, &hash, &src, &dst, &origin)
	if err != nil {
		writeError(w, 404, "project entry unavailable")
		return
	}
	projectID, err := s.projectForDocument(origin)
	if err != nil || !s.requireProject(w, p, projectID, true) {
		return
	}
	newID := randomHex(16)
	_, err = s.db.Exec("INSERT INTO memory_entries(id,memory_id,source_lang,target_lang,source_hash,source,target,origin_document,created) VALUES(?,?,?,?,?,?,?,?,?)", newID, id, srcLang, dstLang, hash, src, dst, origin, time.Now().Unix())
	if err != nil {
		dbError(w, err)
		return
	}
	writeJSON(w, 201, map[string]string{"id": newID})
}
func (s *server) attachGlossary(w http.ResponseWriter, r *http.Request, p principal) {
	projectID, id := r.PathValue("project"), r.PathValue("glossary")
	if !p.Owner || !s.requireProject(w, p, projectID, true) {
		return
	}
	if !s.ownsGlossary(p, id) {
		writeError(w, 404, "glossary unavailable")
		return
	}
	if _, err := s.db.Exec("INSERT OR IGNORE INTO project_glossaries(project_id,glossary_id) VALUES(?,?)", projectID, id); err != nil {
		dbError(w, err)
		return
	}
	w.WriteHeader(204)
}
func (s *server) detachGlossary(w http.ResponseWriter, r *http.Request, p principal) {
	projectID := r.PathValue("project")
	if !p.Owner || !s.requireProject(w, p, projectID, true) {
		return
	}
	if r.PathValue("glossary") == "project-"+projectID {
		writeError(w, 400, "project glossary is required")
		return
	}
	s.db.Exec("DELETE FROM project_glossaries WHERE project_id=? AND glossary_id=?", projectID, r.PathValue("glossary"))
	w.WriteHeader(204)
}
func (s *server) attachMemory(w http.ResponseWriter, r *http.Request, p principal) {
	projectID, id := r.PathValue("project"), r.PathValue("memory")
	if !p.Owner || !s.requireProject(w, p, projectID, true) {
		return
	}
	if !s.ownsMemory(p, id) {
		writeError(w, 404, "memory unavailable")
		return
	}
	if _, err := s.db.Exec("INSERT OR IGNORE INTO project_memories(project_id,memory_id) VALUES(?,?)", projectID, id); err != nil {
		dbError(w, err)
		return
	}
	w.WriteHeader(204)
}
func (s *server) detachMemory(w http.ResponseWriter, r *http.Request, p principal) {
	projectID, id := r.PathValue("project"), r.PathValue("memory")
	if !p.Owner || !s.requireProject(w, p, projectID, true) {
		return
	}
	if id == "project-"+projectID {
		writeError(w, 400, "project memory is required")
		return
	}
	s.db.Exec("DELETE FROM project_memories WHERE project_id=? AND memory_id=?", projectID, id)
	w.WriteHeader(204)
}
func (s *server) projectResources(w http.ResponseWriter, r *http.Request, p principal) {
	id := r.PathValue("project")
	if !s.requireProject(w, p, id, false) {
		return
	}
	rows, err := s.db.Query(`SELECT 'glossaries',g.id,g.name FROM glossaries g JOIN project_glossaries a ON a.glossary_id=g.id WHERE a.project_id=?
	 UNION ALL SELECT 'memories',m.id,m.name FROM memories m JOIN project_memories a ON a.memory_id=m.id WHERE a.project_id=? ORDER BY 3`, id, id)
	if err != nil {
		dbError(w, err)
		return
	}
	defer rows.Close()
	ids := map[string][]string{"glossaries": {}, "memories": {}}
	names := map[string][]map[string]string{"glossaries": {}, "memories": {}}
	for rows.Next() {
		var kind, resource, name string
		if err = rows.Scan(&kind, &resource, &name); err != nil {
			dbError(w, err)
			return
		}
		ids[kind] = append(ids[kind], resource)
		names[kind] = append(names[kind], map[string]string{"id": resource, "name": name})
	}
	if err = rows.Err(); err != nil {
		dbError(w, err)
		return
	}
	writeJSON(w, 200, map[string]any{"glossaries": ids["glossaries"], "memories": ids["memories"], "names": names})
}
