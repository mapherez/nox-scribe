package app

import (
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestPromotionMembership(t *testing.T) {
	db, err := openDB(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	s := &server{db: db}
	_, err = db.Exec(`
 INSERT INTO projects(id,name,kind,source_lang,target_lang,created) VALUES('p','Livro','general','en','pt',1);
 INSERT INTO documents(id,project_id,name,format,mode,source_file,status,created) VALUES('d','p','Livro.txt','txt','translation','','ready',1);
 INSERT INTO memories VALUES('project-p','Local','owner',1),('a','Geral','owner',1),('b','Técnica','owner',1);
 INSERT INTO memory_entries VALUES
 ('original','project-p','en','pt','h','book','livro','d',1),
 ('legacy1','a','en','pt','h','book','livro','d',1),
 ('legacy2','a','en','pt','h','book','livro','d',1),
 ('variant','a','en','pt','h','book','reservar','d',1),
 ('elsewhere','a','en','pt','h','book','livro','another-document',1);
 `)
	if err != nil {
		t.Fatal(err)
	}
	owner := principal{Owner: true, Subject: "owner"}
	call := func(method, dest, entry string, p principal, want int) []byte {
		t.Helper()
		r := httptest.NewRequest(method, "/?destination="+dest, strings.NewReader(`{"entry_id":"original"}`))
		r.SetPathValue("memory", dest)
		r.SetPathValue("entry", entry)
		w := httptest.NewRecorder()
		switch method {
		case "GET":
			r.SetPathValue("memory", "project-p")
			s.listMemoryEntries(w, r, p)
		case "POST":
			s.addMemoryEntry(w, r, p)
		default:
			s.changePromotion(w, r, p)
		}
		if w.Code != want {
			t.Fatalf("%s %s: %d != %d %s", method, dest, w.Code, want, w.Body.String())
		}
		return w.Body.Bytes()
	}
	check := func(dest string, want bool) {
		t.Helper()
		var rows []struct {
			ID       string
			Promoted *bool
		}
		if err := json.Unmarshal(call("GET", dest, "", owner, 200), &rows); err != nil || len(rows) != 1 || rows[0].ID != "original" || rows[0].Promoted == nil || *rows[0].Promoted != want {
			t.Fatalf("membership %s: %+v %v", dest, rows, err)
		}
	}
	count := func(want int) {
		t.Helper()
		var n int
		if err := db.QueryRow("SELECT count(*) FROM live_entries WHERE memory_id='a'").Scan(&n); err != nil || n != want {
			t.Fatalf("visible in a: %d, want %d (%v)", n, want, err)
		}
	}
	check("a", true)
	check("b", false)
	call("POST", "a", "", owner, 200)
	count(4)
	call("PUT", "b", "original", owner, 201)
	call("PUT", "b", "original", owner, 200)
	call("DELETE", "a", "original", principal{Subject: "outsider"}, 403)
	call("DELETE", "project-p", "original", owner, 403)
	call("DELETE", "a", "unknown", owner, 404)
	call("DELETE", "a", "original", owner, 200)
	call("DELETE", "a", "original", owner, 200)
	check("a", false)
	check("b", true)
	count(2)
	call("POST", "a", "", owner, 201)
	call("PUT", "a", "original", owner, 200)
	check("a", true)
	count(3)
	var total int
	if err := db.QueryRow("SELECT count(*) FROM memory_entries WHERE memory_id='a'").Scan(&total); err != nil || total != 4 {
		t.Fatalf("recheck duplicated old copies: %d (%v)", total, err)
	}
}
