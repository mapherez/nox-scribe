package app

import (
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestUndoTask(t *testing.T) {
	db, err := openDB(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	s := &server{db: db}
	exec := func(q string, args ...any) {
		t.Helper()
		if _, err := db.Exec(q, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec(`INSERT INTO projects(id,name,kind,source_lang,target_lang,created) VALUES('p','Livro','general','en','pt',1);
 INSERT INTO members VALUES('p','r@test','r','reader');
 INSERT INTO documents(id,project_id,name,mode,format,status,source_file,created,blocks) VALUES('d','p','Livro','translation','txt','ready','',1,'[{"id":"a","source":"One","target":"Um","status":"suggested","suggestion":{"proposed":"Uma"},"custom":"keep"},{"id":"b","source":"Two","target":"Dois","status":"draft"}]');
 INSERT INTO jobs(id,document_id,project_id,kind,status,progress,options,created,updated) VALUES('t','d','p','translate','done',2,'{"undo_version":1}',2,3),('r','d','p','review','failed',1,'{"undo_version":1}',4,5);`)
	before := `{"target":"","status":"pending"}`
	a := `{"target":"Um","status":"draft"}`
	b := `{"target":"Dois","status":"draft"}`
	reviewed := `{"target":"Um","status":"suggested","suggestion":{"proposed":"Uma"}}`
	record := func(job, id, action, prior, after string) {
		exec("INSERT INTO changes(document_id,block_id,actor,action,before_text,after_text,created) VALUES('d',?,'model:m',?,'','',2)", id, action)
		exec("INSERT INTO job_effects(job_id,block_id,before_state,after_state,change_id) SELECT ?,?,?,?,max(id) FROM changes", job, id, prior, after)
	}
	record("t", "a", "ai_translate", before, a)
	record("t", "b", "ai_translate", before, b)
	record("r", "a", "ai_review", a, reviewed)
	owner := principal{Owner: true, Subject: "owner"}
	call := func(method, id, token string, p principal, status int) []byte {
		t.Helper()
		body, _ := json.Marshal(map[string]string{"token": token})
		req := httptest.NewRequest(method, "/", strings.NewReader(string(body)))
		req.SetPathValue("document", "d")
		req.SetPathValue("job", id)
		w := httptest.NewRecorder()
		s.undoTask(w, req, p)
		if w.Code != status {
			t.Fatalf("%s %s: %d: %s", method, id, w.Code, w.Body.String())
		}
		return w.Body.Bytes()
	}
	preview := func(id string, available, protected, restored int) string {
		t.Helper()
		var v undoPreview
		if err := json.Unmarshal(call("GET", id, "", owner, 200), &v); err != nil || v.Available != available || v.Protected != protected || v.Restored != restored {
			t.Fatalf("%s: %+v %v", id, v, err)
		}
		return v.Token
	}
	call("POST", "r", "arbitrary", principal{Subject: "r"}, 403)
	call("GET", "unknown", "", owner, 404)
	token := preview("t", 1, 1, 0)
	// Even when a collaborator returns to the same words, their decision is newer.
	exec("INSERT INTO changes(document_id,block_id,actor,action,before_text,after_text,created) VALUES('d','b','editor','edit','Dois','Dois',6)")
	call("POST", "t", token, owner, 409)
	preview("t", 0, 2, 0)
	token = preview("r", 1, 0, 0)
	exec("INSERT INTO jobs(id,document_id,project_id,kind,status,created,updated) VALUES('running','d','p','review','queued',7,7)")
	call("POST", "r", token, owner, 409)
	exec("UPDATE jobs SET status='cancelled' WHERE id='running'")
	call("POST", "r", token, owner, 200)
	call("POST", "r", token, owner, 200)
	preview("r", 0, 0, 1)
	token = preview("t", 1, 1, 0)
	exec("CREATE TRIGGER broken_history BEFORE INSERT ON changes BEGIN SELECT RAISE(ABORT,'history unavailable'); END")
	call("POST", "t", token, owner, 500)
	preview("t", 1, 1, 0)
	exec("DROP TRIGGER broken_history")
	call("POST", "t", token, owner, 200)
	preview("t", 0, 1, 1)
	var custom, first, second string
	var records int
	err = db.QueryRow(`SELECT json_extract(blocks,'$[0].custom'),json_extract(blocks,'$[0].target'),json_extract(blocks,'$[1].target'),(SELECT count(*) FROM changes WHERE action LIKE 'undo_%') FROM documents WHERE id='d'`).Scan(&custom, &first, &second, &records)
	if err != nil || custom != "keep" || first != "" || second != "Dois" || records != 2 {
		t.Fatalf("restored %q %q %q, history %d (%v)", custom, first, second, records, err)
	}

	// Old reviews can restore their previous suggestion from the saved job input.
	old := `{"blocks":[{"id":"a","source":"One","target":"Um","status":"suggested","suggestion":{"proposed":"Primeira"}}],"model":"m"}`
	exec("UPDATE documents SET blocks=? WHERE id='d'", `[{"id":"a","source":"One","target":"Um","status":"reviewed"}]`)
	exec("INSERT INTO jobs(id,document_id,project_id,kind,status,progress,options,created,updated) VALUES('old','d','p','review','done',1,?,unixepoch()+1,unixepoch()+1)", old)
	call("POST", "old", preview("old", 1, 0, 0), owner, 200)
	var proposal string
	if err = db.QueryRow("SELECT json_extract(blocks,'$[0].suggestion.proposed') FROM documents").Scan(&proposal); err != nil || proposal != "Primeira" {
		t.Fatalf("old suggestion %q (%v)", proposal, err)
	}
	exec("UPDATE jobs SET options='{}' WHERE id='old'")
	var detail undoPreview
	if err = json.Unmarshal(call("GET", "old", "", owner, 200), &detail); err != nil || detail.Available != 0 || detail.Reason == "" {
		t.Fatalf("missing snapshot %+v %v", detail, err)
	}
	// Historic translations have no job ID on their audit row. Require the exact pair
	// and scope before restoring a partially completed run.
	exec("UPDATE documents SET blocks=? WHERE id='d'", `[{"id":"a","source":"One","target":"Um","status":"draft"},{"id":"b","source":"Two","target":"Dois","status":"draft"}]`)
	oldTranslation := `{"model":"m","blocks":[{"id":"a","source":"One","target":"","status":"pending"},{"id":"b","source":"Two","target":"","status":"pending"}],"section":{"id":"b","last_id":"b","index":1,"end":2},"missing_only":true}`
	exec("INSERT INTO jobs(id,document_id,project_id,kind,status,progress,options,created,updated) VALUES('legacy-translation','d','p','translate','cancelled',1,?,unixepoch()+3,unixepoch()+4)", oldTranslation)
	exec("INSERT INTO changes(document_id,block_id,actor,action,before_text,after_text,created) VALUES('d','b','model:m','ai_translate','','Dois',unixepoch()+4)")
	token = preview("legacy-translation", 1, 0, 0)
	call("POST", "legacy-translation", token, owner, 200)
	if err = db.QueryRow("SELECT json_extract(blocks,'$[0].target'),json_extract(blocks,'$[1].target') FROM documents").Scan(&first, &second); err != nil || first != "Um" || second != "" {
		t.Fatalf("legacy scope: %q %q %v", first, second, err)
	}

}
