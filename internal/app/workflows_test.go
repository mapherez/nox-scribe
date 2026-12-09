package app

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestRecoverableTermAndPagedMemory(t *testing.T) {
	db, err := openDB(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	s := &server{db: db}
	owner := principal{Subject: "owner"}
	_, err = db.Exec(`INSERT INTO glossaries VALUES('g','Terms','owner',1);
	INSERT INTO glossary_terms(id,glossary_id,source,target) VALUES('t','g','Power supply','Fonte de alimentação');
	INSERT INTO memories VALUES('m','General','owner',1);
	WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n<105)
	INSERT INTO memory_entries SELECT 'entry-'||n,'m','en','pt','hash','Manual '||n,'Manual '||n,'d',n FROM seq;`)
	if err != nil {
		t.Fatal(err)
	}
	trash := func(method string, restore bool, p principal, status int) {
		t.Helper()
		r := httptest.NewRequest(method, "/", nil)
		r.SetPathValue("kind", "term")
		r.SetPathValue("item", "t")
		if restore {
			r.Pattern = "POST /api/trash/{kind}/{item}/restore"
		}
		w := httptest.NewRecorder()
		s.changeTrash(w, r, p)
		if w.Code != status {
			t.Fatalf("trash: %d %s", w.Code, w.Body.String())
		}
	}
	checkCount := func(table string, want int) {
		t.Helper()
		var count int
		if err := db.QueryRow("SELECT count(*) FROM " + table).Scan(&count); err != nil || count != want {
			t.Fatalf("%s: count %d want %d, %v", table, count, want, err)
		}
	}
	trash(http.MethodPost, false, principal{Subject: "other"}, 404)
	trash(http.MethodPost, false, owner, 204)
	checkCount("live_glossary_terms", 0)
	checkCount("glossary_terms", 1)
	trash(http.MethodPost, true, owner, 204)
	checkCount("live_glossary_terms", 1)
	trash(http.MethodPost, false, owner, 204)
	trash(http.MethodDelete, false, owner, 204)
	checkCount("glossary_terms", 0)

	r := httptest.NewRequest("GET", "/api/memories/m/entries?page=6&q=Manual", nil)
	r.SetPathValue("memory", "m")
	w := httptest.NewRecorder()
	s.listMemoryEntries(w, r, owner)
	var page struct {
		Entries []map[string]string `json:"entries"`
		Total   int                 `json:"total"`
		Page    int                 `json:"page"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &page); w.Code != 200 || err != nil ||
		page.Total != 105 || page.Page != 6 || len(page.Entries) != 5 || page.Entries[4]["id"] != "entry-1" {
		t.Fatalf("unexpected page: %d %s", w.Code, w.Body.String())
	}
}

func TestResumeKeepsJobCursorAndRejectsLegacyPartialProgress(t *testing.T) {
	db, err := openDB(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	s := &server{db: db}
	_, err = db.Exec(`INSERT INTO projects(id,name,kind,source_lang,target_lang,created) VALUES('p','Livro','general','en','pt',1);
	INSERT INTO documents(id,project_id,name,mode,format,status,source_file,created) VALUES('d','p','Livro','review','txt','ready','',1);
	INSERT INTO jobs(id,project_id,document_id,kind,status,progress,total,error,options,created,updated)
	VALUES('legacy','p','d','review','failed',1,5,'failure','{}',1,1),
	      ('current','p','d','review','failed',2,5,'failure','{"blocks":[],"enable_thinking":false}',2,2);`)
	if err != nil {
		t.Fatal(err)
	}
	owner := principal{Subject: "owner", Owner: true}
	resume := func(id string, status int) {
		t.Helper()
		r := httptest.NewRequest("POST", "/", nil)
		r.SetPathValue("job", id)
		w := httptest.NewRecorder()
		s.resumeJob(w, r, owner)
		if w.Code != status {
			t.Fatalf("resume: %d %s", w.Code, w.Body.String())
		}
	}
	resume("legacy", 409)
	resume("current", 204)
	resume("current", 409)
	var status, message, options string
	var completed int
	err = db.QueryRow("SELECT status,progress,error,options FROM jobs WHERE id='current'").Scan(&status, &completed, &message, &options)
	if err != nil || status != "queued" || completed != 2 || message != "" || options != `{"blocks":[],"enable_thinking":false}` {
		t.Fatalf("resume state: %s %d %q %s %v", status, completed, message, options, err)
	}
}
