package app

import (
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestCuratedMemory(t *testing.T) {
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
 INSERT INTO members VALUES('p','e@test','e','editor'),('p','r@test','r','reader');
 INSERT INTO memories VALUES('project-p','Livro','owner',1),('shared','Geral','owner',1);
 INSERT INTO project_memories VALUES('p','project-p');
 INSERT INTO documents(id,project_id,name,mode,format,status,source_file,created,blocks) VALUES('d','p','Livro','review','docx','ready','',1,'[{"id":"a","source":"The supply chain is ready.","target":"A <b>cadeia</b> de abastecimento está pronta.","status":"draft"},{"id":"b","source":"supply chain","target":"cadeia","status":"suggested","suggestion":{"proposed":"rede"}}]');`)
	editor := principal{Subject: "e"}
	reader := principal{Subject: "r"}
	base := "A <b>cadeia</b> de abastecimento está pronta."
	call := func(method, id, body string, p principal, status int) []byte {
		t.Helper()
		r := httptest.NewRequest(method, "/", strings.NewReader(body))
		r.SetPathValue("document", "d")
		r.SetPathValue("block", id)
		w := httptest.NewRecorder()
		switch method {
		case "POST":
			s.saveMemoryExcerpt(w, r, p)
		case "PATCH":
			s.updateBlock(w, r, p)
		default:
			s.blockMemoryMatches(w, r, p)
		}
		if w.Code != status {
			t.Fatalf("%s %s: %d %s", method, id, w.Code, w.Body.String())
		}
		return w.Body.Bytes()
	}
	save := func(source, target, version string, p principal, status int) map[string]string {
		t.Helper()
		body, _ := json.Marshal(map[string]string{"source": source, "target": target, "base_target": version})
		raw := call("POST", "a", string(body), p, status)
		var reply map[string]string
		if err := json.Unmarshal(raw, &reply); err != nil {
			t.Fatal(err)
		}
		return reply
	}
	verifyCount := func(n int) {
		t.Helper()
		var v int
		if err := db.QueryRow("SELECT count(*) FROM memory_entries").Scan(&v); err != nil || n != v {
			t.Fatalf("entries %d, want %d (%v)", v, n, err)
		}
	}
	call("PATCH", "b", `{"action":"accept_suggestion","proposal":"rede","base_target":"cadeia"}`, editor, 200)
	verifyCount(0)
	save("supply chain", "cadeia de abastecimento", base, reader, 403)
	save("foreign", "cadeia", base, editor, 400)
	save("supply chain", "foreign", base, editor, 400)
	save("supply chain", "cadeia", "stale", editor, 409)
	verifyCount(0)
	entry := save("supply chain", "cadeia de abastecimento", base, editor, 200)
	again := save("supply chain", "cadeia de abastecimento", base, editor, 200)
	if entry["state"] != "created" || again["state"] != "existing" || again["id"] != entry["id"] {
		t.Fatalf("save/retry: %v %v", entry, again)
	}
	verifyCount(1)
	var count int
	if err = db.QueryRow("SELECT count(*) FROM memory_validations").Scan(&count); err != nil || count != 0 {
		t.Fatal(count, err)
	}
	validate := `{"source":"supply chain","target":"cadeia de abastecimento","base_target":"` + base + `","validate":true}`
	call("POST", "a", validate, reader, 403)
	call("POST", "a", validate, editor, 200)
	if err = db.QueryRow("SELECT count(*) FROM memory_validations WHERE entry_id=? AND actor='e' AND created>0", entry["id"]).Scan(&count); err != nil || count != 1 {
		t.Fatal(count, err)
	}
	var storedSource, storedTarget, blockStatus string
	if err = db.QueryRow("SELECT source,target,(SELECT json_extract(blocks,'$[0].status') FROM documents) FROM memory_entries").Scan(&storedSource, &storedTarget, &blockStatus); err != nil || storedSource != "supply chain" || storedTarget != "cadeia de abastecimento" || blockStatus != "draft" {
		t.Fatalf("saved %q %q, status %q (%v)", storedSource, storedTarget, blockStatus, err)
	}
	matches := func(id string, expected bool) {
		t.Helper()
		var m []struct {
			ID    string
			Exact bool
		}
		if err := json.Unmarshal(call("GET", id, "", reader, 200), &m); err != nil || len(m) != 1 || m[0].Exact != expected || m[0].ID != entry["id"] {
			t.Fatalf("matches for %s: %v (%v)", id, m, err)
		}
	}
	matches("a", false)
	matches("b", true)
	exec("INSERT INTO trash VALUES('entry',?,'Entrada','','owner',1)", entry["id"])
	exec("INSERT INTO trash_contents VALUES('entry',?,'entry',?)", entry["id"], entry["id"])
	if raw := string(call("GET", "b", "", reader, 200)); strings.TrimSpace(raw) != "[]" {
		t.Fatal(raw)
	}
	restored := save("supply chain", "cadeia de abastecimento", base, editor, 200)
	if restored["state"] != "restored" || restored["id"] != entry["id"] {
		t.Fatal(restored)
	}
	verifyCount(1)
	exec("INSERT INTO trash VALUES('memory','project-p','Livro','','owner',1)")
	exec("INSERT INTO trash_contents VALUES('memory','project-p','memory','project-p')")
	save("supply chain", "cadeia", base, editor, 409)
	verifyCount(1)
	if containsExcerpt("scatter", "cat") || !containsExcerpt("scatter cat!", "cat") {
		t.Fatal("incorrect excerpt boundary")
	}
}
