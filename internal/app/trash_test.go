package app

import (
	"bytes"
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func TestTrashLifecycle(t *testing.T) {
	dir := t.TempDir()
	db, err := openDB(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	s := &server{db: db, dataDir: dir}
	exec := func(q string, args ...any) {
		t.Helper()
		if _, e := db.Exec(q, args...); e != nil {
			t.Fatal(e)
		}
	}
	count := func(q string, want int) {
		t.Helper()
		var n int
		if e := db.QueryRow(q).Scan(&n); e != nil || n != want {
			t.Fatalf("%s: %d != %d (%v)", q, n, want, e)
		}
	}
	f := filepath.Join(dir, "files", "original.txt")
	out := filepath.Join(dir, "files", "v1", "translated.txt")
	if err = os.Mkdir(filepath.Dir(out), 0700); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{f, out} {
		if err = os.WriteFile(path, []byte("fixture"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	exec("INSERT INTO projects(id,name,kind,source_lang,target_lang,created) VALUES('p','Livro','general','en','pt',1),('p2','Outro','general','en','pt',1)")
	exec("INSERT INTO documents(id,project_id,name,format,mode,source_file,status,created) VALUES('d','p','Livro.txt','txt','translation',?,'ready',1)", f)
	exec("INSERT INTO exports(id,document_id,format,path,created) VALUES('v','d','txt',?,1)", out)
	exec("INSERT INTO members VALUES('p','reader@test','r','reader'),('p','editor@test','e','editor')")
	exec("INSERT INTO jobs(id,document_id,project_id,kind,status,created,updated) VALUES('j','d','p','translate','running',1,1)")
	exec("INSERT INTO changes(document_id,block_id,actor,action,before_text,after_text,created) VALUES('d','b','e','edit','','t',1)")
	exec("INSERT INTO memories VALUES('project-p','Local','owner',1),('shared','Geral','owner',1)")
	exec("INSERT INTO project_memories VALUES('p','project-p'),('p','shared'),('p2','shared')")
	exec("INSERT INTO memory_entries VALUES('local','project-p','en','pt','a','word','palavra','d',1),('promoted','shared','en','pt','a','word','palavra','d',1)")
	exec("INSERT INTO glossaries VALUES('g','Glossário','owner',1)")
	exec("INSERT INTO project_glossaries VALUES('p','g'),('p2','g')")
	owner := principal{Owner: true, Subject: "owner"}
	reader := principal{Subject: "r"}
	editor := principal{Subject: "e"}
	call := func(method, k, id string, p principal, want int) []byte {
		t.Helper()
		r := httptest.NewRequest(method, "/", nil)
		r.SetPathValue("kind", k)
		r.SetPathValue("item", id)
		if method == "RESTORE" {
			r.Method = "POST"
			r.Pattern = "POST /api/trash/{kind}/{item}/restore"
		}
		w := httptest.NewRecorder()
		s.changeTrash(w, r, p)
		if w.Code != want {
			t.Fatalf("%s %s/%s: %d %s", method, k, id, w.Code, w.Body.String())
		}
		return w.Body.Bytes()
	}
	call("HEAD", "document", "d", owner, 200)
	count("SELECT count(*) FROM trash", 0)
	call("POST", "document", "d", reader, 404)
	call("POST", "project", "p", editor, 404)
	call("DELETE", "document", "d", owner, 409)
	for _, x := range [][2]string{{"glossary", "g"}, {"entry", "promoted"}, {"export", "v"}, {"memory", "shared"}} {
		call("POST", x[0], x[1], owner, 204)
		call("RESTORE", x[0], x[1], owner, 204)
	}
	call("POST", "document", "d", editor, 204)
	count("SELECT count(*) FROM live_documents", 0)
	count("SELECT count(*) FROM live_entries", 1)
	count("SELECT count(*) FROM live_exports", 0)
	count("SELECT count(*) FROM jobs WHERE status='cancelled'", 1)
	var impact trashItem
	if err = json.Unmarshal(call("GET", "project", "p", owner, 200), &impact); err != nil || impact.Files == nil || *impact.Files != 2 || impact.Counts["document"] != 1 || len(impact.Shared) != 2 {
		t.Fatalf("impact: %+v %v", impact, err)
	}
	call("POST", "project", "p", owner, 204)
	call("RESTORE", "document", "d", owner, 404)
	call("RESTORE", "project", "p", owner, 204)
	count("SELECT count(*) FROM live_documents", 0)
	call("RESTORE", "document", "d", editor, 204)
	count("SELECT count(*) FROM live_entries", 2)
	count("SELECT count(*) FROM live_exports", 1)
	call("POST", "export", "v", editor, 204)
	call("POST", "project", "p", owner, 204)
	call("DELETE", "project", "p", owner, 204)
	for _, q := range []string{"documents", "jobs", "changes", "exports", "trash", "trash_contents", "pending_file_removals"} {
		count("SELECT count(*) FROM "+q, 0)
	}
	for _, q := range []string{"projects", "live_glossaries", "live_memories", "live_entries", "project_memories", "project_glossaries"} {
		count("SELECT count(*) FROM "+q, 1)
	}
	for _, p := range []string{f, out, filepath.Dir(out)} {
		if _, e := os.Stat(p); !os.IsNotExist(e) {
			t.Fatal(p, e)
		}
	}
}

func TestPurgeRetriesFileCleanupAfterRestart(t *testing.T) {
	dir := t.TempDir()
	db, err := openDB(dir)
	if err != nil {
		t.Fatal(err)
	}
	s := &server{db: db, dataDir: dir}
	path := filepath.Join(dir, "files", "example.txt")
	// A nonempty directory at the tracked path simulates an unlink failure without
	// depending on OS-specific permissions or deleting anything outside the fixture.
	if err = os.Mkdir(path, 0700); err != nil {
		t.Fatal(err)
	}
	marker := filepath.Join(path, "marker")
	if err = os.WriteFile(marker, []byte("fixture"), 0600); err != nil {
		t.Fatal(err)
	}
	_, err = db.Exec("INSERT INTO projects(id,name,kind,source_lang,target_lang,created) VALUES('p','P','general','en','pt',1)")
	if err != nil {
		t.Fatal(err)
	}
	_, err = db.Exec("INSERT INTO documents(id,project_id,name,format,mode,source_file,created) VALUES('d','p','D','txt','translation',?,1)", path)
	if err != nil {
		t.Fatal(err)
	}
	for _, step := range []struct {
		method string
		status int
	}{{"POST", 204}, {"DELETE", 202}} {
		r := httptest.NewRequest(step.method, "/", nil)
		r.SetPathValue("kind", "document")
		r.SetPathValue("item", "d")
		w := httptest.NewRecorder()
		s.changeTrash(w, r, principal{Owner: true})
		if w.Code != step.status {
			t.Fatalf("%d: %s", w.Code, w.Body.String())
		}
	}
	if err = db.Close(); err != nil {
		t.Fatal(err)
	}
	if err = os.Remove(marker); err != nil {
		t.Fatal(err)
	}
	db, err = openDB(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	s.db = db
	if err = s.cleanRemovedFiles(); err != nil {
		t.Fatal(err)
	}
	if _, err = os.Stat(path); !os.IsNotExist(err) {
		t.Fatal(err)
	}
	var n int
	if err = db.QueryRow("SELECT count(*) FROM pending_file_removals").Scan(&n); err != nil || n != 0 {
		t.Fatal(n, err)
	}
}

func TestEmptyTrashSnapshotAndPermissions(t *testing.T) {
	dir := t.TempDir()
	db, err := openDB(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	s := &server{db: db, dataDir: dir}
	owner := principal{Owner: true, Subject: "owner"}
	editor := principal{Subject: "editor"}
	exec := func(q string, args ...any) {
		t.Helper()
		if _, err := db.Exec(q, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec(`INSERT INTO projects(id,name,kind,source_lang,target_lang,created) VALUES('p','Livro','general','en','pt',1),('private','Outro','general','en','pt',1);
 INSERT INTO members VALUES('p','editor@test','editor','editor');
 WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n<300)
 INSERT INTO documents(id,project_id,name,format,mode,source_file,status,created)
 SELECT 'd'||n,'p','Livro '||n,'txt','translation','','ready',1 FROM seq;
 INSERT INTO documents(id,project_id,name,format,mode,source_file,status,created) VALUES('hidden','private','Outro','txt','translation','','ready',1);
 INSERT INTO trash SELECT 'document',id,name,project_id,'',1 FROM documents;
 INSERT INTO trash_contents SELECT kind,id,kind,id FROM trash;
 INSERT INTO documents(id,project_id,name,format,mode,source_file,status,created) VALUES('live','p','Ativo','txt','translation','','ready',1);`)
	file := filepath.Join(dir, "files", "original.txt")
	if err := os.WriteFile(file, []byte("sample"), 0600); err != nil {
		t.Fatal(err)
	}
	exec("UPDATE documents SET source_file=? WHERE id='d1'", file)
	snapshot := func(p principal, n int) string {
		t.Helper()
		w := httptest.NewRecorder()
		s.listTrash(w, httptest.NewRequest("GET", "/api/trash?snapshot=1", nil), p)
		var list struct {
			Items    []trashItem `json:"items"`
			Snapshot string      `json:"snapshot"`
		}
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &list) != nil || list.Items == nil || len(list.Items) != n || list.Snapshot == "" {
			t.Fatalf("expected %d items with snapshot, got %d (%d)", n, len(list.Items), w.Code)
		}
		return list.Snapshot
	}
	legacyETag := func(p principal, n int) string {
		t.Helper()
		w := httptest.NewRecorder()
		s.listTrash(w, httptest.NewRequest("GET", "/api/trash", nil), p)
		var entries []trashItem
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &entries) != nil || len(entries) != n || w.Header().Get("ETag") == "" {
			t.Fatalf("expected %d, got %d (%d)", n, len(entries), w.Code)
		}
		return w.Header().Get("ETag")
	}
	empty := func(p principal, token string, want int) {
		t.Helper()
		raw, _ := json.Marshal(map[string]string{"snapshot": token})
		w := httptest.NewRecorder()
		s.emptyTrash(w, httptest.NewRequest("DELETE", "/api/trash", bytes.NewReader(raw)), p)
		if w.Code != want {
			t.Fatal(w.Code, w.Body.String())
		}
	}
	empty(editor, "", 400)
	empty(editor, snapshot(owner, 301), 409)
	stale := snapshot(editor, 300)
	legacy := legacyETag(editor, 300)
	// A new item after confirmation must never be purged by the old request.
	exec("INSERT INTO trash SELECT 'document',id,name,project_id,'',2 FROM documents WHERE id='live'; INSERT INTO trash_contents VALUES('document','live','document','live')")
	empty(editor, stale, 409)
	snapshot(editor, 301)
	exec("DELETE FROM trash WHERE id='live'")
	exec(bumpTrashVersion)
	empty(editor, stale, 409)
	empty(editor, "W/"+legacy, 409)
	token := snapshot(editor, 300)
	exec("CREATE TRIGGER reject_batch BEFORE DELETE ON documents WHEN OLD.id='d50' BEGIN SELECT RAISE(ABORT,'rollback'); END")
	empty(editor, token, 500)
	if _, err = os.Stat(file); err != nil {
		t.Fatal(err)
	}
	snapshot(editor, 300)
	exec("DROP TRIGGER reject_batch")
	empty(editor, token, 204)
	snapshot(editor, 0)
	if _, err = os.Stat(file); !os.IsNotExist(err) {
		t.Fatal(err)
	}
	// A proxy may weaken the ETag when compressing an unchanged response.
	empty(owner, "W/"+legacyETag(owner, 1), 204)
	snapshot(owner, 0)
	var id string
	if err = db.QueryRow("SELECT group_concat(id) FROM documents").Scan(&id); err != nil || id != "live" {
		t.Fatal(id, err)
	}
}
