package app

import (
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"
)

func (s *server) listGlossaries(w http.ResponseWriter, r *http.Request, p principal) {
	query, args := "SELECT id,name FROM live_glossaries WHERE owner_subject=? ORDER BY name", []any{p.Subject}
	if p.Owner {
		query, args = "SELECT id,name FROM live_glossaries ORDER BY name", nil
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
	return s.db.QueryRow("SELECT owner_subject FROM live_glossaries WHERE id=?", id).Scan(&owner) == nil && (p.Owner || owner == p.Subject)
}
func (s *server) listTerms(w http.ResponseWriter, r *http.Request, p principal) {
	id := r.PathValue("glossary")
	if !s.ownsGlossary(p, id) {
		writeError(w, 404, "glossary unavailable")
		return
	}
	rows, err := s.db.Query("SELECT id,source,target,alternatives,mode,source_lang,target_lang,version FROM live_glossary_terms WHERE glossary_id=? ORDER BY source", id)
	if err != nil {
		dbError(w, err)
		return
	}
	defer rows.Close()
	out := []map[string]any{}
	for rows.Next() {
		var term, src, dst, alt, mode, sl, tl string
		var version int
		if rows.Scan(&term, &src, &dst, &alt, &mode, &sl, &tl, &version) == nil {
			var alternatives []string
			json.Unmarshal([]byte(alt), &alternatives)
			out = append(out, map[string]any{"id": term, "source": src, "target": dst, "alternatives": alternatives, "mode": mode, "source_lang": sl, "target_lang": tl, "version": version})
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
		SourceLang   string   `json:"source_lang"`
		TargetLang   string   `json:"target_lang"`
		Version      int      `json:"version"`
		Source       string   `json:"source"`
		Target       string   `json:"target"`
		Alternatives []string `json:"alternatives"`
		Mode         string   `json:"mode"`
	}
	if decode(r, &v) != nil || strings.TrimSpace(v.Source) == "" || !inSet(v.Mode, "translate", "preserve", "mandatory", "forbidden") || v.Mode != "preserve" && strings.TrimSpace(v.Target) == "" {
		writeError(w, 400, "invalid glossary term")
		return
	}
	v.Source, v.Target = strings.TrimSpace(v.Source), strings.TrimSpace(v.Target)
	if v.Mode == "preserve" {
		v.Target = v.Source
		v.Alternatives = nil
	}
	alternatives := []string{}
	for _, a := range v.Alternatives {
		if a = strings.TrimSpace(a); a != "" {
			alternatives = append(alternatives, a)
		}
	}
	alt, _ := json.Marshal(alternatives)
	tx, err := s.db.BeginTx(r.Context(), nil)
	if err != nil {
		dbError(w, err)
		return
	}
	defer tx.Rollback()
	if v.SourceLang == "" && v.TargetLang == "" {
		err = tx.QueryRow("SELECT source_lang,target_lang FROM glossary_pairs WHERE glossary_id=? GROUP BY glossary_id HAVING count(*)=1", id).Scan(&v.SourceLang, &v.TargetLang)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			dbError(w, err)
			return
		}
	}
	if !languageCode.MatchString(v.SourceLang) || !languageCode.MatchString(v.TargetLang) {
		writeError(w, 400, "Escolhe as línguas deste termo.")
		return
	}
	term := r.PathValue("term")
	var other string
	err = tx.QueryRow(`SELECT t.target FROM live_glossary_terms t WHERE t.id<>? AND (t.glossary_id=? OR t.glossary_id IN
    (SELECT b.glossary_id FROM project_glossaries a JOIN project_glossaries b ON a.project_id=b.project_id WHERE a.glossary_id=?))
    AND t.source=? COLLATE NOCASE AND (t.source_lang='' OR (t.source_lang=? AND t.target_lang=?))
    AND (t.mode='forbidden')=(?='forbidden') LIMIT 1`, term, id, id, v.Source, v.SourceLang, v.TargetLang, v.Mode).Scan(&other)
	if err == nil {
		writeError(w, 409, "Já existe uma regra para esta expressão com «"+other+"». Edita a regra ou acrescenta uma alternativa.")
		return
	}
	if !errors.Is(err, sql.ErrNoRows) {
		dbError(w, err)
		return
	}
	status := http.StatusCreated
	if r.Method == http.MethodPatch {
		result, err := tx.Exec(`UPDATE glossary_terms SET source=?,target=?,alternatives=?,mode=?,source_lang=?,target_lang=?,version=version+1
        WHERE id=? AND glossary_id=? AND version=? AND id IN (SELECT id FROM live_glossary_terms)`, v.Source, v.Target, string(alt), v.Mode, v.SourceLang, v.TargetLang, term, id, v.Version)
		if err != nil {
			dbError(w, err)
			return
		}
		if n, _ := result.RowsAffected(); n != 1 {
			writeError(w, 409, "O termo mudou. Volta a abrir o glossário.")
			return
		}
		status = http.StatusOK
	} else {
		term = randomHex(16)
		_, err = tx.Exec("INSERT INTO glossary_terms(id,glossary_id,source,target,alternatives,mode,source_lang,target_lang) VALUES(?,?,?,?,?,?,?,?)", term, id, v.Source, v.Target, string(alt), v.Mode, v.SourceLang, v.TargetLang)
		if err != nil {
			dbError(w, err)
			return
		}
	}
	if err = tx.Commit(); err != nil {
		dbError(w, err)
		return
	}
	writeJSON(w, status, map[string]string{"id": term})
}
func (s *server) deleteTerm(w http.ResponseWriter, r *http.Request, p principal) {
	id := r.PathValue("glossary")
	if !s.ownsGlossary(p, id) {
		writeError(w, 404, "glossary unavailable")
		return
	}
	var term string
	if err := s.db.QueryRow("SELECT id FROM live_glossary_terms WHERE id=? AND glossary_id=?", r.PathValue("term"), id).Scan(&term); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			writeError(w, 404, "Termo indisponível.")
		} else {
			dbError(w, err)
		}
		return
	}
	move := r.Clone(r.Context())
	move.Method = http.MethodPost
	move.SetPathValue("kind", "term")
	move.SetPathValue("item", term)
	s.changeTrash(w, move, p)
}

func (s *server) listMemories(w http.ResponseWriter, r *http.Request, p principal) {
	query, args := "SELECT id,name FROM live_memories WHERE owner_subject=? AND id NOT LIKE 'project-%' ORDER BY name", []any{p.Subject}
	if p.Owner {
		query, args = "SELECT id,name FROM live_memories WHERE id NOT LIKE 'project-%' ORDER BY name", nil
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
	return s.db.QueryRow("SELECT owner_subject FROM live_memories WHERE id=?", id).Scan(&owner) == nil && (p.Owner || owner == p.Subject)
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
	destination := r.URL.Query().Get("destination")
	promoted := "0"
	var args []any
	if destination != "" {
		if !strings.HasPrefix(id, "project-") || strings.HasPrefix(destination, "project-") || !s.ownsMemory(p, destination) {
			writeError(w, 404, "shared memory unavailable")
			return
		}
		promoted = "EXISTS (SELECT 1 FROM live_entries dst WHERE dst.memory_id=? AND " + samePromotion + ")"
		args = append(args, destination)
	}
	from := " FROM live_entries src WHERE src.memory_id=?"
	args = append(args, id)
	if needle != "" {
		from += " AND (src.source LIKE ? OR src.target LIKE ?)"
		args = append(args, "%"+needle+"%", "%"+needle+"%")
	}
	page, total, size := 0, 0, 100
	if rawPage := r.URL.Query().Get("page"); rawPage != "" {
		var err error
		page, err = strconv.Atoi(rawPage)
		if err != nil || page < 1 || page > 100_000_000 {
			writeError(w, 400, "Página inválida.")
			return
		}
		size = 20
	}
	tx, err := s.db.BeginTx(r.Context(), nil)
	if err != nil {
		dbError(w, err)
		return
	}
	defer tx.Rollback()
	if page > 0 {
		filterArgs := args
		if destination != "" {
			filterArgs = args[1:]
		}
		if err = tx.QueryRow("SELECT count(*)"+from, filterArgs...).Scan(&total); err != nil {
			dbError(w, err)
			return
		}
		page = min(page, max(1, (total+size-1)/size))
	}
	query := "SELECT src.id,src.source_lang,src.target_lang,src.source,src.target,src.origin_document," + promoted + from + " ORDER BY src.created DESC,src.id LIMIT ? OFFSET ?"
	rows, err := tx.Query(query, append(args, size, max(0, page-1)*size)...)
	if err != nil {
		dbError(w, err)
		return
	}
	defer rows.Close()
	out := []map[string]any{}
	for rows.Next() {
		var eid, srcLang, dstLang, src, dst, origin string
		var included bool
		if err := rows.Scan(&eid, &srcLang, &dstLang, &src, &dst, &origin, &included); err != nil {
			dbError(w, err)
			return
		}
		entry := map[string]any{"id": eid, "source_lang": srcLang, "target_lang": dstLang, "source": src, "target": dst, "origin_document": origin}
		if destination != "" {
			entry["promoted"] = included
		}
		out = append(out, entry)
	}
	if err := rows.Err(); err != nil {
		dbError(w, err)
		return
	}
	if page > 0 {
		writeJSON(w, 200, map[string]any{"entries": out, "total": total, "page": page, "page_size": size})
		return
	}
	writeJSON(w, 200, out)
}

// Older releases copied the bilingual pair and its provenance, without recording a source entry ID.
const samePromotion = `dst.source_lang=src.source_lang AND dst.target_lang=src.target_lang AND dst.source_hash=src.source_hash
  AND dst.origin_document=src.origin_document AND dst.source=src.source AND dst.target=src.target`

func (s *server) addMemoryEntry(w http.ResponseWriter, r *http.Request, p principal) {
	var v struct {
		EntryID string `json:"entry_id"`
	}
	if decode(r, &v) != nil || v.EntryID == "" {
		writeError(w, 400, "entry_id required")
		return
	}
	r.SetPathValue("entry", v.EntryID)
	s.changePromotion(w, r, p)
}
func (s *server) changePromotion(w http.ResponseWriter, r *http.Request, p principal) {
	dest, entry := r.PathValue("memory"), r.PathValue("entry")
	if strings.HasPrefix(dest, "project-") || !s.ownsMemory(p, dest) {
		writeError(w, 403, "shared memory required")
		return
	}
	const source = ` FROM live_entries src JOIN live_documents d ON d.id=src.origin_document AND src.memory_id='project-'||d.project_id WHERE d.pair_reason='' AND src.source_lang=d.source_lang AND src.target_lang=d.target_lang AND src.id=?`
	var project string
	err := s.db.QueryRow("SELECT d.project_id"+source, entry).Scan(&project)
	if errors.Is(err, sql.ErrNoRows) {
		writeError(w, 404, "project entry unavailable")
		return
	}
	if err != nil {
		dbError(w, err)
		return
	}
	if !s.requireProject(w, p, project, true) {
		return
	}
	tx, err := s.db.Begin()
	if err != nil {
		dbError(w, err)
		return
	}
	defer tx.Rollback()
	// Resolve both ends again inside the transaction, including concurrent moves to the trash.
	var owner string
	err = tx.QueryRow("SELECT owner_subject FROM live_memories WHERE id=? AND EXISTS(SELECT 1"+source+")", dest, entry).Scan(&owner)
	if errors.Is(err, sql.ErrNoRows) {
		writeError(w, 404, "memory or entry unavailable")
		return
	}
	if err != nil {
		dbError(w, err)
		return
	}
	if !p.Owner && owner != p.Subject {
		writeError(w, 403, "shared memory required")
		return
	}
	const match = " FROM live_entries src JOIN live_entries dst ON " + samePromotion + " WHERE src.id=? AND dst.memory_id=?"
	var id string
	err = tx.QueryRow("SELECT dst.id"+match+" ORDER BY dst.created,dst.id LIMIT 1", entry, dest).Scan(&id)
	exists := err == nil
	if !exists && !errors.Is(err, sql.ErrNoRows) {
		dbError(w, err)
		return
	}
	include := r.Method != http.MethodDelete
	code := http.StatusOK
	if include && !exists {
		// Reuse a previously removed copy so repeated toggles preserve its ID.
		err = tx.QueryRow(`SELECT dst.id FROM live_entries src JOIN memory_entries dst ON `+samePromotion+`
      JOIN trash t ON t.kind='entry' AND t.id=dst.id WHERE src.id=? AND dst.memory_id=?
      AND NOT EXISTS(SELECT 1 FROM trash_contents c WHERE c.kind='entry' AND c.id=dst.id AND (c.root_kind<>'entry' OR c.root_id<>dst.id))
      ORDER BY dst.created,dst.id LIMIT 1`, entry, dest).Scan(&id)
		if errors.Is(err, sql.ErrNoRows) {
			id = randomHex(16)
			_, err = tx.Exec(`INSERT INTO memory_entries(id,memory_id,source_lang,target_lang,source_hash,source,target,origin_document,created)
        SELECT ?,?,source_lang,target_lang,source_hash,source,target,origin_document,unixepoch() FROM live_entries WHERE id=?`, id, dest, entry)
		} else if err == nil {
			_, err = tx.Exec("DELETE FROM trash WHERE kind='entry' AND id=?", id)
		}
		code = http.StatusCreated
	} else if !include && exists {
		// An older client could have promoted this exact pair more than once.
		_, err = tx.Exec("INSERT INTO trash(kind,id,name,project_id,owner,created) SELECT 'entry',dst.id,substr(dst.source,1,160),'',?,unixepoch()"+match, owner, entry, dest)
		if err == nil {
			_, err = tx.Exec("INSERT INTO trash_contents SELECT 'entry',dst.id,'entry',dst.id"+match, entry, dest)
		}
	} else {
		err = nil
	}
	if err == nil && include {
		_, err = tx.Exec("INSERT OR IGNORE INTO memory_validations SELECT ?,actor,created FROM memory_validations WHERE entry_id=?", id, entry)
	}
	if err == nil && include != exists {
		_, err = tx.Exec(bumpTrashVersion)
	}
	if err == nil {
		err = tx.Commit()
	}
	if err != nil {
		dbError(w, err)
		return
	}
	writeJSON(w, code, map[string]any{"id": id, "promoted": include})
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
	rows, err := s.db.Query(`SELECT 'glossaries',g.id,g.name FROM live_glossaries g JOIN project_glossaries a ON a.glossary_id=g.id WHERE a.project_id=?
	 UNION ALL SELECT 'memories',m.id,m.name FROM live_memories m JOIN project_memories a ON a.memory_id=m.id WHERE a.project_id=? ORDER BY 3`, id, id)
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
