package app

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
)

func TestProjectRolesAndQADecisions(t *testing.T) {
	db, err := openDB(filepath.Join(t.TempDir(), "data"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	s := &server{db: db, ownerEmail: "owner@example.test"}
	owner := principal{Subject: "auth-owner", Email: "owner@example.test", Owner: true}
	create := httptest.NewRecorder()
	s.createProject(create, httptest.NewRequest(http.MethodPost, "/api/projects", bytes.NewBufferString(`{"name":"Paper","kind":"scientific","source_lang":"en","target_lang":"pt-PT"}`)), owner)
	if create.Code != 201 {
		t.Fatalf("create project: %d %s", create.Code, create.Body.String())
	}
	var project project
	if err = json.Unmarshal(create.Body.Bytes(), &project); err != nil {
		t.Fatal(err)
	}
	var defaultGlossary string
	if err = db.QueryRow("SELECT glossary_id FROM project_glossaries WHERE project_id=?", project.ID).Scan(&defaultGlossary); err != nil || defaultGlossary != "project-"+project.ID {
		t.Fatalf("missing project glossary: %q %v", defaultGlossary, err)
	}
	memberReq := httptest.NewRequest(http.MethodPut, "/api/projects/"+project.ID+"/members/collab@example.test", bytes.NewBufferString(`{"role":"reader"}`))
	memberReq.SetPathValue("project", project.ID)
	memberReq.SetPathValue("email", "collab@example.test")
	memberResult := httptest.NewRecorder()
	s.setMember(memberResult, memberReq, owner)
	if memberResult.Code != 200 {
		t.Fatalf("add member: %d %s", memberResult.Code, memberResult.Body.String())
	}
	reader := principal{Subject: "auth-reader", Email: "collab@example.test"}
	if role, err := s.role(reader, project.ID); err != nil || role != "reader" {
		t.Fatalf("role=%q err=%v", role, err)
	}
	if s.requireProject(httptest.NewRecorder(), reader, project.ID, true) {
		t.Fatal("reader could edit")
	}
	if !s.requireProject(httptest.NewRecorder(), reader, project.ID, false) {
		t.Fatal("reader could not read")
	}
	if _, err := db.Exec("INSERT INTO glossaries(id,name,owner_subject,created) VALUES('g','Terms',?,1)", owner.Subject); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec("INSERT INTO project_glossaries(project_id,glossary_id) VALUES(?, 'g')", project.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec("INSERT INTO glossary_terms(id,glossary_id,source,target,alternatives,mode) VALUES('term','g','network','rede','[]','translate')"); err != nil {
		t.Fatal(err)
	}
	issues := makeQA("network {name} 42", "net {nome} 43", "txt", project.ID, s)
	if len(issues) != 3 {
		t.Fatalf("expected 3 QA issues, got %v", issues)
	}
}

func TestDOCXNumberWarningsUseVisibleText(t *testing.T) {
	db, err := openDB(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	s := &server{db: db}
	_, err = db.Exec(`INSERT INTO projects(id,name,kind,source_lang,target_lang,created) VALUES('p','Livro','general','en','pt',1);
	INSERT INTO documents(id,project_id,name,mode,format,status,source_file,created,blocks)
	VALUES('d','p','Livro','review','docx','ready','',1,'[
	 {"id":"a","source":"Rule 23, draft café2 {name}","target":"Regra 2<b>3</b>, rascunho café<i>3</i> {nome}","status":"edited",
	  "qa":[{"type":"number","message":"old numeric warning"},{"type":"placeholder","message":"Verify placeholder"}]}]');`)
	if err != nil {
		t.Fatal(err)
	}
	owner := principal{Subject: "owner", Owner: true}
	call := func(method, body string) *httptest.ResponseRecorder {
		t.Helper()
		r := httptest.NewRequest(method, "/", strings.NewReader(body))
		r.SetPathValue("document", "d")
		r.SetPathValue("block", "a")
		w := httptest.NewRecorder()
		if method == http.MethodGet {
			s.getDocument(w, r, owner)
		} else {
			s.updateBlock(w, r, owner)
		}
		if w.Code != http.StatusOK {
			t.Fatalf("%s: %d %s", method, w.Code, w.Body.String())
		}
		return w
	}
	body := call(http.MethodGet, "").Body.String()
	if strings.Contains(body, "old numeric warning") || !strings.Contains(body, `"type":"placeholder"`) {
		t.Fatalf("unexpected warnings: %s", body)
	}
	dismiss := httptest.NewRequest(http.MethodPatch, "/", strings.NewReader(`{"action":"dismiss_qa","qa_index":0,"qa_message":"Verify placeholder","reason":"Intentional"}`))
	dismiss.SetPathValue("document", "d")
	dismiss.SetPathValue("block", "a")
	result := httptest.NewRecorder()
	s.updateBlock(result, dismiss, owner)
	if result.Code != 409 {
		t.Fatalf("protected placeholder dismissed: %s", result.Body.String())
	}
	body = call(http.MethodPatch, `{"action":"edit","target":"Regra 2<b>4</b>, rascunho café<i>3</i> {name}"}`).Body.String()
	if !strings.Contains(body, "Número · original [23], tradução [24].") {
		t.Fatalf("real numeric change was missed: %s", body)
	}
	body = call(http.MethodPatch, `{"action":"approve","target":"Regra 2<b>3</b>, rascunho café<i>3</i> {name}"}`).Body.String()
	if strings.Contains(body, `"type":"number"`) || !strings.Contains(body, `"status":"approved"`) {
		t.Fatalf("unexpected approved block: %s", body)
	}
}
