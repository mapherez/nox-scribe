package app

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"
)

type trashItem struct {
	Kind          string         `json:"kind"`
	ID            string         `json:"id"`
	Name          string         `json:"name"`
	Created       int64          `json:"created,omitempty"`
	Files         *int           `json:"files,omitempty"`
	Uses          *int           `json:"uses,omitempty"`
	Terms         *int           `json:"terms,omitempty"`
	Counts        map[string]int `json:"counts,omitempty"`
	SharedEntries int            `json:"shared_entries,omitempty"`
	Shared        []string       `json:"shared,omitempty"`
}

const descendants = `WITH RECURSIVE items(kind,id) AS (SELECT ?,? UNION SELECT e.kind,e.id FROM trash_item_edges e JOIN items i ON i.kind=e.parent_kind AND i.id=e.parent_id) `
const permission = `(? OR (c.kind IN ('document','export') AND EXISTS (SELECT 1 FROM members m WHERE m.project_id=c.project_id AND m.role='editor' AND (m.subject=? OR (m.subject='' AND m.email=?)))) OR (c.kind IN ('memory','glossary','entry','term') AND c.owner=?))`
const covered = `(EXISTS(SELECT 1 FROM trash_contents x WHERE x.kind=c.kind AND x.id=c.id AND (x.root_kind<>c.kind OR x.root_id<>c.id))
 OR (c.kind='term' AND EXISTS(SELECT 1 FROM glossary_terms t JOIN trash_contents x ON x.kind='glossary' AND x.id=t.glossary_id WHERE t.id=c.id)))`

const bumpTrashVersion = "INSERT INTO config(key,value) VALUES('trash_version','1') ON CONFLICT(key) DO UPDATE SET value=CAST(value AS INTEGER)+1"

func (s *server) trashRoutes(m *http.ServeMux) {
	m.HandleFunc("GET /api/trash", s.protected(s.listTrash))
	m.HandleFunc("DELETE /api/trash", s.protected(s.emptyTrash))
	for _, method := range []string{"GET", "POST", "DELETE"} {
		m.HandleFunc(method+" /api/trash/{kind}/{item}", s.protected(s.changeTrash))
	}
	m.HandleFunc("POST /api/trash/{kind}/{item}/restore", s.protected(s.changeTrash))
}

const visibleTrash = " FROM trash c WHERE NOT " + covered + " AND " + permission

// Bind confirmation to the visible roots, including their deletion generation.
// A restore followed by another deletion must invalidate an old confirmation.
func trashSnapshot(tx *sql.Tx, p principal) ([]trashItem, string, error) {
	var version string
	if err := tx.QueryRow("SELECT COALESCE((SELECT value FROM config WHERE key='trash_version'),'0')").Scan(&version); err != nil {
		return nil, "", err
	}
	rows, err := tx.Query("SELECT c.kind,c.id,c.name,c.created"+visibleTrash+" ORDER BY c.created DESC,c.rowid DESC", p.Owner, p.Subject, p.Email, p.Subject)
	if err != nil {
		return nil, "", err
	}
	defer rows.Close()
	items := []trashItem{}
	for rows.Next() {
		var i trashItem
		if err = rows.Scan(&i.Kind, &i.ID, &i.Name, &i.Created); err != nil {
			return nil, "", err
		}
		items = append(items, i)
	}
	if err = rows.Err(); err != nil {
		return nil, "", err
	}
	raw, err := json.Marshal(items)
	return items, tokenHash(version + "|" + string(raw)), err
}

func (s *server) listTrash(w http.ResponseWriter, r *http.Request, p principal) {
	tx, err := s.db.BeginTx(r.Context(), nil)
	if err != nil {
		dbError(w, err)
		return
	}
	defer tx.Rollback()
	items, snapshot, err := trashSnapshot(tx, p)
	if err != nil {
		dbError(w, err)
		return
	}
	w.Header().Set("Cache-Control", "private, no-store")
	// Keep the confirmation in the response body. Proxies may rewrite or
	// remove ETags when compressing the list.
	if r.URL.Query().Get("snapshot") == "1" {
		writeJSON(w, 200, struct {
			Items    []trashItem `json:"items"`
			Snapshot string      `json:"snapshot"`
		}{items, snapshot})
		return
	}
	// Older tabs expect an array and send back the quoted ETag.
	w.Header().Set("ETag", `"`+snapshot+`"`)
	writeJSON(w, 200, items)
}

func (s *server) emptyTrash(w http.ResponseWriter, r *http.Request, p principal) {
	var input struct {
		Snapshot string `json:"snapshot"`
	}
	if decode(r, &input) != nil || input.Snapshot == "" {
		writeError(w, 400, "Confirma o conteúdo do Lixo antes de apagar.")
		return
	}
	tx, err := s.db.BeginTx(r.Context(), nil)
	if err != nil {
		dbError(w, err)
		return
	}
	defer tx.Rollback()
	items, snapshot, err := trashSnapshot(tx, p)
	if err != nil {
		dbError(w, err)
		return
	}
	legacy := strings.TrimPrefix(input.Snapshot, "W/") == `"`+snapshot+`"`
	if len(items) == 0 || (input.Snapshot != snapshot && !legacy) {
		writeError(w, 409, "O conteúdo do Lixo mudou. Confere a lista atualizada antes de voltar a apagar.")
		return
	}
	err = purgeItems(tx, "SELECT c.kind,c.id"+visibleTrash, p.Owner, p.Subject, p.Email, p.Subject)
	if err == nil {
		_, err = tx.Exec(bumpTrashVersion)
	}
	if err == nil {
		err = tx.Commit()
	}
	if err != nil {
		dbError(w, err)
		return
	}
	s.finishPurge(w)
}

func (s *server) finishPurge(w http.ResponseWriter) {
	if err := s.cleanRemovedFiles(); err != nil {
		log.Printf("file cleanup pending: %v", err)
		writeJSON(w, 202, map[string]string{"message": "Eliminação concluída. A limpeza dos ficheiros continua pendente."})
		return
	}
	w.WriteHeader(204)
}

func (s *server) changeTrash(w http.ResponseWriter, r *http.Request, p principal) {
	i := trashItem{Kind: r.PathValue("kind"), ID: r.PathValue("item")}
	tx, err := s.db.BeginTx(r.Context(), nil)
	if err != nil {
		dbError(w, err)
		return
	}
	defer tx.Rollback()
	var project, owner string
	var trashed bool
	err = tx.QueryRow("SELECT c.name,c.project_id,c.owner,EXISTS(SELECT 1 FROM trash t WHERE t.id=c.id AND t.kind=c.kind) FROM trash_item_catalog c WHERE c.kind=? AND c.id=? AND NOT "+covered+" AND "+permission, i.Kind, i.ID, p.Owner, p.Subject, p.Email, p.Subject).Scan(&i.Name, &project, &owner, &trashed)
	if errors.Is(err, sql.ErrNoRows) {
		writeError(w, 404, "Item indisponível.")
		return
	}
	if err != nil {
		dbError(w, err)
		return
	}
	if i.Kind == "export" {
		var path, title, lang, format string
		err = tx.QueryRow(`SELECT e.path,d.name,coalesce(nullif(e.target_lang,''),d.target_lang),e.format FROM exports e JOIN documents d ON d.id=e.document_id JOIN projects p ON p.id=d.project_id WHERE e.id=?`, i.ID).Scan(&path, &title, &lang, &format)
		if err != nil {
			dbError(w, err)
			return
		}
		i.Name = exportFilename(path, title, lang, format)
	}
	restore := r.Pattern == "POST /api/trash/{kind}/{item}/restore"
	purge := r.Method == "DELETE"
	switch {
	case r.Method == http.MethodGet || r.Method == http.MethodHead:
		if err := i.loadImpact(tx); err != nil {
			dbError(w, err)
			return
		}
		writeJSON(w, 200, i)
		return
	case trashed != (restore || purge):
		writeError(w, 409, "O estado deste item mudou. Atualiza a lista.")
		return
	case restore:
		_, err = tx.Exec("DELETE FROM trash WHERE kind=? AND id=?", i.Kind, i.ID)
	case purge:
		err = purgeItems(tx, "SELECT ?,?", i.Kind, i.ID)
	default:
		_, err = tx.Exec("INSERT INTO trash VALUES(?,?,?,?,?,?)", i.Kind, i.ID, i.Name, project, owner, time.Now().Unix())
		if err == nil {
			_, err = tx.Exec(descendants+"INSERT INTO trash_contents SELECT ?,?,kind,id FROM items", i.Kind, i.ID, i.Kind, i.ID)
		}
		if err == nil {
			_, err = tx.Exec(`UPDATE jobs SET status='cancelled',updated=unixepoch() WHERE status IN ('queued','running','waiting_import','paused') AND document_id IN (SELECT id FROM trash_contents WHERE root_kind=? AND root_id=? AND kind='document')`, i.Kind, i.ID)
		}
	}
	if err == nil && restore {
		// Restart interrupted imports with a fresh job ID. Old workers can no longer commit.
		_, err = tx.Exec(descendants+`INSERT INTO jobs(id,project_id,document_id,kind,created,updated)
 SELECT lower(hex(randomblob(16))),project_id,id,'import',unixepoch(),unixepoch() FROM live_documents d WHERE d.id IN(SELECT id FROM items WHERE kind='document') AND status='importing' AND NOT EXISTS(SELECT 1 FROM jobs WHERE document_id=d.id AND kind='import' AND status IN ('running','queued'))`, i.Kind, i.ID)
	}
	if err != nil {
		dbError(w, err)
		return
	}
	if _, err = tx.Exec(bumpTrashVersion); err != nil {
		dbError(w, err)
		return
	}
	if err = tx.Commit(); err != nil {
		dbError(w, err)
		return
	}
	if purge {
		s.finishPurge(w)
		return
	}
	w.WriteHeader(204)
}

func (i *trashItem) loadImpact(tx *sql.Tx) error {
	rows, e := tx.Query(descendants+"SELECT kind,count(*) FROM items GROUP BY kind", i.Kind, i.ID)
	if e != nil {
		return e
	}
	i.Counts = map[string]int{}
	for rows.Next() {
		var k string
		var n int
		if e = rows.Scan(&k, &n); e != nil {
			rows.Close()
			return e
		}
		i.Counts[k] = n
	}
	e = rows.Err()
	rows.Close()
	if e != nil {
		return e
	}
	if i.Kind == "project" || i.Kind == "document" {
		n := 0
		e = tx.QueryRow(descendants+`SELECT COALESCE(sum((source_file<>'')+(target_file<>'')),0)+(SELECT count(*) FROM items WHERE kind='export') FROM documents WHERE id IN (SELECT id FROM items WHERE kind='document')`, i.Kind, i.ID).Scan(&n)
		if e != nil {
			return e
		}
		i.Files = &n
		if e = tx.QueryRow(descendants+`SELECT count(*) FROM live_entries e JOIN live_memories m ON m.id=e.memory_id WHERE e.origin_document IN (SELECT id FROM items WHERE kind='document') AND e.id NOT IN (SELECT id FROM items WHERE kind='entry')`, i.Kind, i.ID).Scan(&i.SharedEntries); e != nil {
			return e
		}
	}
	if i.Kind == "memory" || i.Kind == "glossary" {
		q := "SELECT count(*) FROM project_memories WHERE memory_id=?"
		if i.Kind == "glossary" {
			q = "SELECT count(*) FROM project_glossaries WHERE glossary_id=?"
			var n int
			if e = tx.QueryRow("SELECT count(*) FROM glossary_terms WHERE glossary_id=?", i.ID).Scan(&n); e != nil {
				return e
			}
			i.Terms = &n
		}
		var n int
		if e = tx.QueryRow(q, i.ID).Scan(&n); e != nil {
			return e
		}
		i.Uses = &n
	}
	if i.Kind == "project" {
		rows, e = tx.Query(descendants+`SELECT g.name FROM project_glossaries a JOIN glossaries g ON g.id=a.glossary_id WHERE a.project_id=? AND g.id NOT IN(SELECT id FROM items WHERE kind='glossary') UNION ALL SELECT m.name FROM project_memories a JOIN memories m ON m.id=a.memory_id WHERE a.project_id=? AND m.id NOT IN(SELECT id FROM items WHERE kind='memory') ORDER BY 1`, i.Kind, i.ID, i.ID, i.ID)
		if e != nil {
			return e
		}
		for rows.Next() {
			var name string
			if e = rows.Scan(&name); e != nil {
				rows.Close()
				return e
			}
			i.Shared = append(i.Shared, name)
		}
		e = rows.Err()
		rows.Close()
		if e != nil {
			return e
		}
	}
	return nil
}

// Keep the deletion set stable while cascades remove child rows and nested trash records.
func purgeItems(tx *sql.Tx, roots string, args ...any) error {
	_, err := tx.Exec("CREATE TEMP TABLE IF NOT EXISTS purge_set(kind TEXT,id TEXT,PRIMARY KEY(kind,id))")
	if err != nil {
		return err
	}
	if _, err = tx.Exec("DELETE FROM purge_set"); err != nil {
		return err
	}
	if _, err = tx.Exec("INSERT OR IGNORE INTO purge_set SELECT kind,id FROM trash_contents WHERE (root_kind,root_id) IN ("+roots+")", args...); err != nil {
		return err
	}
	for _, q := range []string{
		`INSERT OR IGNORE INTO pending_file_removals SELECT source_file FROM documents WHERE source_file<>'' AND id IN(SELECT id FROM purge_set WHERE kind='document') UNION SELECT target_file FROM documents WHERE target_file<>'' AND id IN(SELECT id FROM purge_set WHERE kind='document') UNION SELECT path FROM exports WHERE id IN(SELECT id FROM purge_set WHERE kind='export')`,
		"DELETE FROM changes WHERE document_id IN (SELECT id FROM purge_set WHERE kind='document')",
		"DELETE FROM exports WHERE id IN (SELECT id FROM purge_set WHERE kind='export')",
		"DELETE FROM memory_entries WHERE id IN (SELECT id FROM purge_set WHERE kind='entry')",
		"DELETE FROM memories WHERE id IN (SELECT id FROM purge_set WHERE kind='memory')",
		"DELETE FROM glossary_terms WHERE id IN (SELECT id FROM purge_set WHERE kind='term')",
		"DELETE FROM glossaries WHERE id IN (SELECT id FROM purge_set WHERE kind='glossary')",
		"DELETE FROM documents WHERE id IN (SELECT id FROM purge_set WHERE kind='document')",
		"DELETE FROM projects WHERE id IN (SELECT id FROM purge_set WHERE kind='project')",
		"DELETE FROM trash WHERE (kind,id) IN (SELECT kind,id FROM purge_set)",
		"DELETE FROM trash_contents WHERE (kind,id) IN (SELECT kind,id FROM purge_set)",
		"DELETE FROM purge_set",
	} {
		if _, err = tx.Exec(q); err != nil {
			return err
		}
	}
	return nil
}
func (s *server) cleanRemovedFiles() error {
	rows, err := s.db.Query("SELECT path FROM pending_file_removals")
	if err != nil {
		return err
	}
	var paths []string
	for rows.Next() {
		var path string
		if err = rows.Scan(&path); err != nil {
			rows.Close()
			return err
		}
		paths = append(paths, path)
	}
	err = rows.Err()
	rows.Close()
	if err != nil || len(paths) == 0 {
		return err
	}
	dir := filepath.Join(s.dataDir, "files")
	root, err := os.OpenRoot(dir)
	if err != nil {
		return err
	}
	defer root.Close()
	var failures []error
	for _, path := range paths {
		rel, e := filepath.Rel(dir, path)
		if e != nil || !filepath.IsLocal(rel) || rel == "." {
			failures = append(failures, fmt.Errorf("invalid stored file path"))
			continue
		}
		if e = root.Remove(rel); e != nil && !errors.Is(e, os.ErrNotExist) {
			failures = append(failures, e)
			continue
		}
		if parent := filepath.Dir(rel); parent != "." {
			_ = root.Remove(parent)
		}
		if _, e = s.db.Exec("DELETE FROM pending_file_removals WHERE path=?", path); e != nil {
			return e
		}
	}
	return errors.Join(failures...)
}

// Retry filesystem work committed before a crash or a temporary storage failure.
func (s *server) RunFileCleanup(ctx context.Context) {
	ticker := time.NewTicker(time.Minute)
	defer ticker.Stop()
	for {
		if err := s.cleanRemovedFiles(); err != nil {
			log.Printf("file cleanup pending: %v", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

// Older documents carry cached copies of suggested memory entries. Show only
// matches that still belong to an available collection attached to this project.
func (s *server) visibleBlockMemories(blocks []block, documentID string) error {
	ids := map[string]bool{}
	for _, b := range blocks {
		matches, _ := b.Memory.([]any)
		for _, v := range matches {
			m, _ := v.(map[string]any)
			if id, ok := m["id"].(string); ok {
				ids[id] = false
			}
		}
	}
	if len(ids) == 0 {
		return nil
	}
	wanted, _ := json.Marshal(ids)
	rows, err := s.db.Query(`SELECT e.id FROM json_each(?) j JOIN live_entries e ON e.id=j.key JOIN project_memories a ON a.memory_id=e.memory_id JOIN live_documents d ON d.project_id=a.project_id WHERE d.id=? AND d.pair_reason='' AND e.source_lang=d.source_lang AND e.target_lang=d.target_lang`, string(wanted), documentID)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var id string
		if err = rows.Scan(&id); err != nil {
			return err
		}
		ids[id] = true
	}
	if err = rows.Err(); err != nil {
		return err
	}
	for i, b := range blocks {
		matches, ok := b.Memory.([]any)
		if !ok {
			continue
		}
		kept := matches[:0]
		for _, v := range matches {
			m, _ := v.(map[string]any)
			id, _ := m["id"].(string)
			if ids[id] {
				kept = append(kept, v)
			}
		}
		blocks[i].Memory = kept
	}
	return nil
}
func (s *server) writeEditedBlock(w http.ResponseWriter, b block, documentID string) {
	one := []block{b}
	if err := s.visibleBlockMemories(one, documentID); err != nil {
		dbError(w, err)
		return
	}
	writeJSON(w, 200, one[0])
}
